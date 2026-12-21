import express from 'express';
import cookieParser from 'cookie-parser';
import multer from 'multer';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  isTurso,
  FILES_ROOT,
  initSchema,
  queryAll,
  queryGet,
  runSql,
  execSql,
  withTransaction,
  getSetting,
  setSetting,
  DEFAULT_CATEGORY_BUDGETS,
} from './db.mjs';
import {
  isAuthDisabled,
  isPasscodeConfigured,
  verifyPasscode,
  savePasscode,
  createSessionToken,
  verifySessionToken,
  setSessionCookie,
  clearSessionCookie,
  requireAuth,
} from './auth.mjs';
import { computeAttendanceStats, recalcGoalProgress } from './stats.mjs';
import { isS3Configured, s3PutObject, s3GetObject, s3DeleteObject } from './s3.mjs';

await initSchema();

const app = express();
const PORT = Number(process.env.PORT || 3001);

app.use(express.json({ limit: '50mb' }));
app.use(cookieParser());

// Health check for deployment platforms & uptime pings
app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    db: isTurso ? 'turso' : 'sqlite',
    time: new Date().toISOString(),
  });
});

// ---------------- AUTH ----------------
app.get('/api/auth/status', async (req, res) => {
  if (isAuthDisabled()) {
    return res.json({ authenticated: true, setupRequired: false, authDisabled: true });
  }
  const configured = await isPasscodeConfigured();
  const token = req.cookies?.dayos_session;
  const authenticated = configured && (await verifySessionToken(token));
  res.json({
    authenticated,
    setupRequired: !configured,
    authDisabled: false,
  });
});

app.post('/api/auth/setup', async (req, res) => {
  if (await isPasscodeConfigured()) {
    return res.status(400).json({ error: 'Passcode already configured' });
  }
  const { passcode, userName } = req.body || {};
  if (!passcode || String(passcode).trim().length < 4) {
    return res.status(400).json({ error: 'Passcode must be at least 4 characters' });
  }
  await savePasscode(String(passcode).trim());
  if (userName && String(userName).trim()) {
    await setSetting('user_name', String(userName).trim());
  }
  const { token, maxAgeMs } = await createSessionToken(true);
  setSessionCookie(res, token, maxAgeMs);
  res.json({ ok: true });
});

app.post('/api/auth/login', async (req, res) => {
  if (!(await isPasscodeConfigured())) {
    return res.status(400).json({ error: 'Passcode not configured yet', setupRequired: true });
  }
  const { passcode, remember = true } = req.body || {};
  if (!passcode || !(await verifyPasscode(String(passcode).trim()))) {
    return res.status(401).json({ error: 'Incorrect PIN / Password' });
  }
  const { token, maxAgeMs } = await createSessionToken(Boolean(remember));
  setSessionCookie(res, token, maxAgeMs);
  res.json({ ok: true });
});

app.post('/api/auth/logout', (_req, res) => {
  clearSessionCookie(res);
  res.json({ ok: true });
});

app.post('/api/auth/change-passcode', requireAuth, async (req, res) => {
  if (process.env.APP_PASSCODE) {
    return res.status(400).json({ error: 'Passcode is locked via APP_PASSCODE environment variable' });
  }
  const { currentPasscode, newPasscode } = req.body || {};
  if (!(await verifyPasscode(String(currentPasscode || '').trim()))) {
    return res.status(401).json({ error: 'Current PIN / Password is incorrect' });
  }
  if (!newPasscode || String(newPasscode).trim().length < 4) {
    return res.status(400).json({ error: 'New PIN / Password must be at least 4 characters' });
  }
  await savePasscode(String(newPasscode).trim());
  res.json({ ok: true });
});

// ---------------- PHONE SLEEP WEBHOOK (Token-authenticated, no browser cookie needed) ----------------
function toLocalDateStr(dt = new Date()) {
  const tzOffsetMs = process.env.USER_TZ_OFFSET_MINS
    ? Number(process.env.USER_TZ_OFFSET_MINS) * 60000
    : null;
  const target = tzOffsetMs !== null ? new Date(dt.getTime() + tzOffsetMs) : dt;
  const y = tzOffsetMs !== null ? target.getUTCFullYear() : target.getFullYear();
  const m = tzOffsetMs !== null ? target.getUTCMonth() + 1 : target.getMonth() + 1;
  const d = tzOffsetMs !== null ? target.getUTCDate() : target.getDate();
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

async function verifySleepWebhookToken(req) {
  const expected = await getSetting('sleep_webhook_token', '');
  const provided = String(
    req.body?.token || req.query?.token || req.headers['x-sleep-token'] || ''
  ).trim();
  if (!expected || !provided) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(provided);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

app.post('/api/sleep/webhook', async (req, res) => {
  if (!(await verifySleepWebhookToken(req))) {
    return res.status(401).json({ error: 'Invalid sleep webhook token' });
  }
  const event = String(req.body?.event || 'sleep_ping').toLowerCase().trim();
  const source = String(req.body?.source || 'macrodroid').trim();
  const now = new Date();
  const nowIso = now.toISOString();
  const todayLocal = toLocalDateStr(now);

  const openSession = await queryGet(
    "SELECT * FROM sleep_logs WHERE wake_at = '' ORDER BY id DESC LIMIT 1"
  );

  if (event === 'sleep' || event === 'sleep_ping') {
    if (openSession) {
      const hoursOpen = (now.getTime() - new Date(openSession.sleep_at).getTime()) / 3600000;
      if (hoursOpen <= 12) {
        await runSql('UPDATE sleep_logs SET sleep_at = ?, source = ? WHERE id = ?', [
          nowIso,
          source,
          openSession.id,
        ]);
        return res.json({ ok: true, action: 'updated_bedtime', id: openSession.id, sleepAt: nowIso });
      }
    }
    const info = await runSql(
      "INSERT INTO sleep_logs (sleep_at, wake_at, duration_mins, wake_date, source, notes, created_at) VALUES (?, '', 0, '', ?, ?, ?)",
      [nowIso, source, String(req.body?.notes || ''), nowIso]
    );
    return res.status(201).json({
      ok: true,
      action: 'started_sleep',
      id: info.lastInsertRowid,
      sleepAt: nowIso,
    });
  }

  if (event === 'wake') {
    if (openSession) {
      const durMins = Math.max(
        0,
        Math.round((now.getTime() - new Date(openSession.sleep_at).getTime()) / 60000)
      );
      await runSql(
        'UPDATE sleep_logs SET wake_at = ?, duration_mins = ?, wake_date = ?, source = ? WHERE id = ?',
        [nowIso, durMins, todayLocal, source, openSession.id]
      );
      return res.json({
        ok: true,
        action: 'logged_wake',
        id: openSession.id,
        durationMins: durMins,
        wakeDate: todayLocal,
      });
    }

    const alreadyToday = await queryGet(
      "SELECT id FROM sleep_logs WHERE wake_date = ? AND wake_at != '' LIMIT 1",
      [todayLocal]
    );
    if (alreadyToday) {
      return res.json({ ok: true, action: 'ignored_duplicate_wake', id: alreadyToday.id });
    }

    const info = await runSql(
      'INSERT INTO sleep_logs (sleep_at, wake_at, duration_mins, wake_date, source, notes, created_at) VALUES (?, ?, 0, ?, ?, ?, ?)',
      [nowIso, nowIso, todayLocal, source, 'Wake logged (no night sleep ping)', nowIso]
    );
    return res.status(201).json({
      ok: true,
      action: 'logged_wake_only',
      id: info.lastInsertRowid,
      wakeDate: todayLocal,
    });
  }

  return res.status(400).json({ error: 'Unknown event; expected sleep_ping, sleep, or wake' });
});

// Protect all data endpoints below
app.use('/api', requireAuth);

// ---------------- SETTINGS ----------------
async function readSettingsObject() {
  let categoryBudgets = DEFAULT_CATEGORY_BUDGETS;
  try {
    categoryBudgets = JSON.parse(await getSetting('category_budgets', '{}'));
  } catch {
    categoryBudgets = DEFAULT_CATEGORY_BUDGETS;
  }
  const priorRaw = await getSetting('prior_cgpa', '7.03');
  return {
    userName: await getSetting('user_name', 'Student'),
    activeSemester: Number(await getSetting('active_semester', '6')),
    totalSemesters: Number(await getSetting('total_semesters', '8')),
    defaultAttendanceTarget: Number(await getSetting('default_attendance_target', '75')),
    monthlyBudget: Number(await getSetting('monthly_budget', '12000')),
    currencySymbol: await getSetting('currency_symbol', '₹'),
    categoryBudgets,
    showSunday: (await getSetting('show_sunday', 'false')) === 'true',
    priorCgpa: priorRaw ? Number(priorRaw) : null,
    priorCgpaSems: Number(await getSetting('prior_cgpa_sems', '4')),
  };
}

app.get('/api/settings', async (_req, res) => {
  res.json(await readSettingsObject());
});

app.patch('/api/settings', async (req, res) => {
  const body = req.body || {};
  if (body.userName !== undefined) await setSetting('user_name', String(body.userName).trim() || 'Student');
  if (body.activeSemester !== undefined) await setSetting('active_semester', Number(body.activeSemester));
  if (body.totalSemesters !== undefined) {
    const total = Math.max(1, Math.min(12, Number(body.totalSemesters) || 8));
    await setSetting('total_semesters', total);
    const existing = (await queryAll('SELECT id FROM semesters')).map((r) => r.id);
    for (let i = 1; i <= total; i++) {
      if (!existing.includes(i)) {
        await runSql(
          'INSERT INTO semesters (id, name, status, start_date, end_date, sgpa, credits, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
          [i, `Semester ${i}`, 'upcoming', '', '', null, null, '']
        );
      }
    }
  }
  if (body.defaultAttendanceTarget !== undefined) {
    await setSetting('default_attendance_target', Math.max(1, Math.min(99, Number(body.defaultAttendanceTarget) || 75)));
  }
  if (body.monthlyBudget !== undefined) {
    await setSetting('monthly_budget', Math.max(0, Number(body.monthlyBudget) || 0));
  }
  if (body.currencySymbol !== undefined) await setSetting('currency_symbol', String(body.currencySymbol) || '₹');
  if (body.categoryBudgets !== undefined) await setSetting('category_budgets', JSON.stringify(body.categoryBudgets));
  if (body.showSunday !== undefined) await setSetting('show_sunday', body.showSunday ? 'true' : 'false');
  if (body.priorCgpa !== undefined) {
    await setSetting('prior_cgpa', body.priorCgpa === null || body.priorCgpa === '' ? '' : String(Number(body.priorCgpa)));
  }
  if (body.priorCgpaSems !== undefined) {
    await setSetting('prior_cgpa_sems', String(Math.max(0, Math.min(12, Number(body.priorCgpaSems) || 0))));
  }
  res.json(await readSettingsObject());
});

// ---------------- SEMESTERS ----------------
app.get('/api/semesters', async (_req, res) => {
  const totalSemesters = Number(await getSetting('total_semesters', '8'));
  const activeSemester = Number(await getSetting('active_semester', '6'));
  const sems = await queryAll('SELECT * FROM semesters WHERE id <= ? ORDER BY id ASC', [totalSemesters]);

  const subCounts = await queryAll('SELECT semester_id, COUNT(*) as c FROM subjects GROUP BY semester_id');
  const subCountMap = Object.fromEntries(subCounts.map((r) => [r.semester_id, r.c]));

  const attCounts = await queryAll(
    `SELECT semester_id,
            SUM(CASE WHEN status = 'attended' THEN 1 ELSE 0 END) as attended,
            SUM(CASE WHEN status = 'missed' THEN 1 ELSE 0 END) as missed,
            SUM(CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END) as cancelled
     FROM attendance_logs GROUP BY semester_id`
  );
  const attMap = Object.fromEntries(attCounts.map((r) => [r.semester_id, r]));

  const enriched = sems.map((s) => {
    const a = attMap[s.id] || { attended: 0, missed: 0, cancelled: 0 };
    return {
      ...s,
      isCurrent: s.id === activeSemester,
      subjectCount: subCountMap[s.id] || 0,
      attendance: computeAttendanceStats(a.attended || 0, a.missed || 0, a.cancelled || 0, 75),
    };
  });

  const priorCgpaRaw = await getSetting('prior_cgpa', '7.03');
  const priorCgpa = priorCgpaRaw !== null && priorCgpaRaw !== '' ? Number(priorCgpaRaw) : null;
  const priorCgpaSems = Number(await getSetting('prior_cgpa_sems', '4'));

  const graded = enriched.filter((s) => s.sgpa !== null && s.sgpa !== undefined && Number(s.sgpa) > 0);
  const allPriorGraded =
    priorCgpaSems > 0 &&
    enriched.filter((s) => s.id <= priorCgpaSems).every((s) => s.sgpa !== null && Number(s.sgpa) > 0);

  let cgpa = null;
  if (allPriorGraded || !priorCgpa) {
    if (graded.length > 0) {
      const totalCreds = graded.reduce((acc, s) => acc + (Number(s.credits) || 1), 0);
      const weighted = graded.reduce((acc, s) => acc + Number(s.sgpa) * (Number(s.credits) || 1), 0);
      cgpa = Math.round((weighted / totalCreds) * 100) / 100;
    }
  } else {
    const laterGraded = graded.filter((s) => s.id > priorCgpaSems);
    const totalWeight = priorCgpaSems + laterGraded.length;
    const totalScore =
      priorCgpa * priorCgpaSems + laterGraded.reduce((acc, s) => acc + Number(s.sgpa), 0);
    cgpa = totalWeight > 0 ? Math.round((totalScore / totalWeight) * 100) / 100 : null;
  }

  res.json({
    semesters: enriched,
    activeSemester,
    totalSemesters,
    completedCount: enriched.filter((s) => s.status === 'completed').length,
    cgpa,
    priorCgpa,
    priorCgpaSems,
  });
});

app.patch('/api/semesters/:id', async (req, res) => {
  const id = Number(req.params.id);
  const existing = await queryGet('SELECT * FROM semesters WHERE id = ?', [id]);
  if (!existing) return res.status(404).json({ error: 'Semester not found' });

  const { name, status, start_date, end_date, sgpa, credits, notes } = req.body || {};
  await runSql(
    `UPDATE semesters
     SET name = ?, status = ?, start_date = ?, end_date = ?, sgpa = ?, credits = ?, notes = ?
     WHERE id = ?`,
    [
      name ?? existing.name,
      status ?? existing.status,
      start_date ?? existing.start_date,
      end_date ?? existing.end_date,
      sgpa === '' || sgpa === null ? null : sgpa !== undefined ? Number(sgpa) : existing.sgpa,
      credits === '' || credits === null ? null : credits !== undefined ? Number(credits) : existing.credits,
      notes ?? existing.notes,
      id,
    ]
  );
  res.json(await queryGet('SELECT * FROM semesters WHERE id = ?', [id]));
});

app.post('/api/semesters/:id/activate', async (req, res) => {
  const id = Number(req.params.id);
  const existing = await queryGet('SELECT * FROM semesters WHERE id = ?', [id]);
  if (!existing) return res.status(404).json({ error: 'Semester not found' });

  await setSetting('active_semester', String(id));
  await runSql("UPDATE semesters SET status = 'active' WHERE id = ?", [id]);
  res.json({ ok: true, activeSemester: id });
});

// ---------------- SUBJECTS ----------------
app.get('/api/subjects', async (req, res) => {
  const semesterId = Number(req.query.semesterId || (await getSetting('active_semester', '6')));
  const subjects = await queryAll(
    'SELECT * FROM subjects WHERE semester_id = ? ORDER BY name ASC',
    [semesterId]
  );

  const logs = await queryAll(
    `SELECT subject_id,
            SUM(CASE WHEN status = 'attended' THEN 1 ELSE 0 END) as attended,
            SUM(CASE WHEN status = 'missed' THEN 1 ELSE 0 END) as missed,
            SUM(CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END) as cancelled
     FROM attendance_logs WHERE semester_id = ? GROUP BY subject_id`,
    [semesterId]
  );
  const logMap = Object.fromEntries(logs.map((r) => [r.subject_id, r]));

  const slotCounts = await queryAll(
    'SELECT subject_id, COUNT(*) as c FROM timetable_slots WHERE semester_id = ? GROUP BY subject_id',
    [semesterId]
  );
  const slotMap = Object.fromEntries(slotCounts.map((r) => [r.subject_id, r.c]));

  const enriched = subjects.map((sub) => {
    const l = logMap[sub.id] || { attended: 0, missed: 0, cancelled: 0 };
    return {
      ...sub,
      weeklySlots: slotMap[sub.id] || 0,
      stats: computeAttendanceStats(l.attended || 0, l.missed || 0, l.cancelled || 0, sub.target_pct),
    };
  });

  res.json(enriched);
});

app.post('/api/subjects', async (req, res) => {
  const {
    semesterId,
    code = '',
    name,
    instructor = '',
    color = '#6366f1',
    targetPct,
    credits = 4,
  } = req.body || {};
  if (!name || !String(name).trim()) {
    return res.status(400).json({ error: 'Subject name is required' });
  }
  const semId = Number(semesterId || (await getSetting('active_semester', '6')));
  const target = Number(targetPct ?? (await getSetting('default_attendance_target', '75')));
  const info = await runSql(
    `INSERT INTO subjects (semester_id, code, name, instructor, color, target_pct, credits, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      semId,
      String(code).trim(),
      String(name).trim(),
      String(instructor).trim(),
      color,
      target,
      Number(credits) || 4,
      new Date().toISOString(),
    ]
  );
  const created = await queryGet('SELECT * FROM subjects WHERE id = ?', [info.lastInsertRowid]);
  res.status(201).json({
    ...created,
    weeklySlots: 0,
    stats: computeAttendanceStats(0, 0, 0, created.target_pct),
  });
});

app.patch('/api/subjects/:id', async (req, res) => {
  const id = Number(req.params.id);
  const existing = await queryGet('SELECT * FROM subjects WHERE id = ?', [id]);
  if (!existing) return res.status(404).json({ error: 'Subject not found' });
  const { code, name, instructor, color, target_pct, credits } = req.body || {};
  await runSql(
    `UPDATE subjects SET code = ?, name = ?, instructor = ?, color = ?, target_pct = ?, credits = ? WHERE id = ?`,
    [
      code ?? existing.code,
      name ?? existing.name,
      instructor ?? existing.instructor,
      color ?? existing.color,
      target_pct !== undefined ? Number(target_pct) : existing.target_pct,
      credits !== undefined ? Number(credits) : existing.credits,
      id,
    ]
  );
  res.json(await queryGet('SELECT * FROM subjects WHERE id = ?', [id]));
});

app.delete('/api/subjects/:id', async (req, res) => {
  await runSql('DELETE FROM subjects WHERE id = ?', [Number(req.params.id)]);
  res.json({ ok: true });
});

// ---------------- TIMETABLE ----------------
app.get('/api/timetable', async (req, res) => {
  const semesterId = Number(req.query.semesterId || (await getSetting('active_semester', '6')));
  const slots = await queryAll(
    `SELECT t.*, s.name as subject_name, s.code as subject_code, s.color as subject_color, s.instructor as subject_instructor
     FROM timetable_slots t
     JOIN subjects s ON s.id = t.subject_id
     WHERE t.semester_id = ?
     ORDER BY t.day_of_week ASC, t.start_time ASC`,
    [semesterId]
  );
  res.json(slots);
});

app.post('/api/timetable/slots', async (req, res) => {
  const { semesterId, subjectId, dayOfWeek, startTime, endTime, slotType = 'Lecture', room = '' } = req.body || {};
  const semId = Number(semesterId || (await getSetting('active_semester', '6')));
  if (!subjectId || dayOfWeek === undefined || !startTime || !endTime) {
    return res.status(400).json({ error: 'subjectId, dayOfWeek, startTime, and endTime are required' });
  }
  const info = await runSql(
    `INSERT INTO timetable_slots (semester_id, subject_id, day_of_week, start_time, end_time, slot_type, room)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [semId, Number(subjectId), Number(dayOfWeek), startTime, endTime, slotType, room]
  );
  const slot = await queryGet(
    `SELECT t.*, s.name as subject_name, s.code as subject_code, s.color as subject_color, s.instructor as subject_instructor
     FROM timetable_slots t JOIN subjects s ON s.id = t.subject_id WHERE t.id = ?`,
    [info.lastInsertRowid]
  );
  res.status(201).json(slot);
});

app.patch('/api/timetable/slots/:id', async (req, res) => {
  const id = Number(req.params.id);
  const existing = await queryGet('SELECT * FROM timetable_slots WHERE id = ?', [id]);
  if (!existing) return res.status(404).json({ error: 'Slot not found' });
  const { subjectId, dayOfWeek, startTime, endTime, slotType, room } = req.body || {};
  await runSql(
    `UPDATE timetable_slots SET subject_id = ?, day_of_week = ?, start_time = ?, end_time = ?, slot_type = ?, room = ? WHERE id = ?`,
    [
      subjectId !== undefined ? Number(subjectId) : existing.subject_id,
      dayOfWeek !== undefined ? Number(dayOfWeek) : existing.day_of_week,
      startTime ?? existing.start_time,
      endTime ?? existing.end_time,
      slotType ?? existing.slot_type,
      room ?? existing.room,
      id,
    ]
  );
  res.json(
    await queryGet(
      `SELECT t.*, s.name as subject_name, s.code as subject_code, s.color as subject_color, s.instructor as subject_instructor
       FROM timetable_slots t JOIN subjects s ON s.id = t.subject_id WHERE t.id = ?`,
      [id]
    )
  );
});

app.delete('/api/timetable/slots/:id', async (req, res) => {
  await runSql('DELETE FROM timetable_slots WHERE id = ?', [Number(req.params.id)]);
  res.json({ ok: true });
});

const PALETTE = [
  '#6366f1',
  '#06b6d4',
  '#10b981',
  '#f59e0b',
  '#ec4899',
  '#8b5cf6',
  '#3b82f6',
  '#14b8a6',
  '#f97316',
];

app.post('/api/timetable/import', async (req, res) => {
  const { semesterId, replaceExisting = false, items = [] } = req.body || {};
  const semId = Number(semesterId || (await getSetting('active_semester', '6')));
  if (!Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ error: 'No timetable items provided' });
  }

  const defaultTarget = Number(await getSetting('default_attendance_target', '75'));

  const result = await withTransaction(async (tx) => {
    if (replaceExisting) {
      await runSql('DELETE FROM timetable_slots WHERE semester_id = ?', [semId], tx);
    }

    const existingSubjects = await queryAll(
      'SELECT * FROM subjects WHERE semester_id = ?',
      [semId],
      tx
    );

    const existingSlots = replaceExisting
      ? []
      : await queryAll(
          'SELECT subject_id, day_of_week, start_time, end_time FROM timetable_slots WHERE semester_id = ?',
          [semId],
          tx
        );

    const slotKey = (subjectId, dow, startTime, endTime) =>
      `${subjectId}|${dow}|${String(startTime).trim()}|${String(endTime).trim()}`;
    const seenSlots = new Set(
      existingSlots.map((s) => slotKey(s.subject_id, s.day_of_week, s.start_time, s.end_time))
    );

    const findSubject = (code, name) => {
      const cleanCode = String(code || '').trim().toLowerCase();
      const cleanName = String(name || '').trim().toLowerCase();
      return existingSubjects.find(
        (s) =>
          (cleanCode && s.code.trim().toLowerCase() === cleanCode) ||
          (cleanName && s.name.trim().toLowerCase() === cleanName)
      );
    };

    let createdSubjects = 0;
    let createdSlots = 0;
    let skippedDuplicates = 0;

    for (const item of items) {
      const name = String(item.name || item.subject || '').trim();
      const code = String(item.code || '').trim();
      if (!name) continue;

      let sub = findSubject(code, name);
      if (!sub) {
        const color = item.color || PALETTE[existingSubjects.length % PALETTE.length];
        const info = await runSql(
          `INSERT INTO subjects (semester_id, code, name, instructor, color, target_pct, credits, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            semId,
            code,
            name,
            String(item.instructor || '').trim(),
            color,
            Number(item.targetPct || defaultTarget),
            Number(item.credits || 4),
            new Date().toISOString(),
          ],
          tx
        );
        sub = { id: info.lastInsertRowid, code, name };
        existingSubjects.push(sub);
        createdSubjects++;
      }

      const dow = Number(item.dayOfWeek);
      const startTime = String(item.startTime || '').trim();
      const endTime = String(item.endTime || '').trim();
      if (Number.isFinite(dow) && dow >= 0 && dow <= 6 && startTime && endTime) {
        const key = slotKey(sub.id, dow, startTime, endTime);
        if (seenSlots.has(key)) {
          skippedDuplicates++;
          continue;
        }
        seenSlots.add(key);

        await runSql(
          `INSERT INTO timetable_slots (semester_id, subject_id, day_of_week, start_time, end_time, slot_type, room)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [
            semId,
            sub.id,
            dow,
            startTime,
            endTime,
            String(item.slotType || 'Lecture').trim(),
            String(item.room || '').trim(),
          ],
          tx
        );
        createdSlots++;
      }
    }

    return { ok: true, createdSubjects, createdSlots, skippedDuplicates };
  });

  res.json(result);
});

// ---------------- ATTENDANCE ----------------
function slotReplacedByExam(slotStart, slotEnd, exam) {
  if (exam.replace_mode === 'none') return false;
  if (exam.replace_mode === 'full_day') return true;
  return slotStart < exam.end_time && slotEnd > exam.start_time;
}

function buildDayItems(daySlots, dayLogs, dayExams = []) {
  const logBySlot = Object.fromEntries(dayLogs.filter((l) => l.slot_id !== null).map((l) => [l.slot_id, l]));

  const activeSlots = daySlots.filter(
    (slot) => !dayExams.some((ex) => slotReplacedByExam(slot.start_time, slot.end_time, ex))
  );

  const scheduled = activeSlots.map((slot) => ({
    slotId: slot.id,
    subjectId: slot.subject_id,
    subjectName: slot.subject_name,
    subjectCode: slot.subject_code,
    subjectColor: slot.subject_color,
    instructor: slot.subject_instructor,
    startTime: slot.start_time,
    endTime: slot.end_time,
    slotType: slot.slot_type,
    room: slot.room,
    status: logBySlot[slot.id]?.status || 'unmarked',
    logId: logBySlot[slot.id]?.id || null,
    note: logBySlot[slot.id]?.note || '',
    isExtra: false,
    isExam: false,
  }));

  const extras = dayLogs
    .filter((l) => l.slot_id === null)
    .map((l) => ({
      slotId: null,
      subjectId: l.subject_id,
      subjectName: l.subject_name,
      subjectCode: l.subject_code,
      subjectColor: l.subject_color,
      instructor: '',
      startTime: l.start_time || 'Extra',
      endTime: l.end_time || '',
      slotType: l.slot_type,
      room: l.room || '',
      status: l.status === 'scheduled' ? 'unmarked' : l.status,
      logId: l.id,
      note: l.note || '',
      isExtra: true,
      isExam: false,
    }));

  const examItems = dayExams.map((ex) => ({
    slotId: null,
    subjectId: ex.subject_id,
    subjectName: ex.subject_name,
    subjectCode: ex.subject_code,
    subjectColor: ex.subject_color,
    instructor: '',
    startTime: ex.start_time,
    endTime: ex.end_time,
    slotType: ex.exam_type,
    room: ex.room || '',
    status: 'unmarked',
    logId: null,
    note: ex.notes || ex.title || '',
    isExtra: false,
    isExam: true,
    examId: ex.id,
    examType: ex.exam_type,
    maxMarks: ex.max_marks,
    obtainedMarks: ex.obtained_marks,
    replaceMode: ex.replace_mode,
  }));

  return [...scheduled, ...extras, ...examItems].sort((a, b) =>
    String(a.startTime).localeCompare(String(b.startTime))
  );
}

app.get('/api/attendance', async (req, res) => {
  const semesterId = Number(req.query.semesterId || (await getSetting('active_semester', '6')));
  const date = req.query.date ? String(req.query.date) : null;
  const subjectId = req.query.subjectId ? Number(req.query.subjectId) : null;

  if (date) {
    const [y, m, d] = date.split('-').map(Number);
    const dayOfWeek = new Date(y, m - 1, d).getDay();

    const [slots, logs, dayExams] = await Promise.all([
      queryAll(
        `SELECT t.*, s.name as subject_name, s.code as subject_code, s.color as subject_color, s.instructor as subject_instructor
         FROM timetable_slots t
         JOIN subjects s ON s.id = t.subject_id
         WHERE t.semester_id = ? AND t.day_of_week = ?
         ORDER BY t.start_time ASC`,
        [semesterId, dayOfWeek]
      ),
      queryAll(
        `SELECT a.*, s.name as subject_name, s.code as subject_code, s.color as subject_color
         FROM attendance_logs a
         JOIN subjects s ON s.id = a.subject_id
         WHERE a.semester_id = ? AND a.date = ?
         ORDER BY a.start_time ASC`,
        [semesterId, date]
      ),
      queryAll(
        `SELECT e.*, s.name as subject_name, s.code as subject_code, s.color as subject_color
         FROM exams e
         JOIN subjects s ON s.id = e.subject_id
         WHERE e.semester_id = ? AND e.date = ?
         ORDER BY e.start_time ASC`,
        [semesterId, date]
      ),
    ]);

    return res.json({ date, dayOfWeek, items: buildDayItems(slots, logs, dayExams) });
  }

  let query = `
    SELECT a.*, s.name as subject_name, s.code as subject_code, s.color as subject_color
    FROM attendance_logs a
    JOIN subjects s ON s.id = a.subject_id
    WHERE a.semester_id = ?
  `;
  const params = [semesterId];
  if (subjectId) {
    query += ' AND a.subject_id = ?';
    params.push(subjectId);
  }
  query += ' ORDER BY a.date DESC, a.start_time DESC LIMIT 500';
  res.json(await queryAll(query, params));
});

app.get('/api/attendance/week', async (req, res) => {
  const semesterId = Number(req.query.semesterId || (await getSetting('active_semester', '6')));
  const startDate = req.query.startDate ? String(req.query.startDate) : toLocalDateStr(new Date());
  const [sy, sm, sd] = startDate.split('-').map(Number);
  const dates = [];
  for (let i = 0; i < 7; i++) {
    const dt = new Date(sy, sm - 1, sd + i);
    const iso = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
    dates.push({ date: iso, dayOfWeek: dt.getDay() });
  }
  const endDate = dates[dates.length - 1].date;

  const [allSlots, weekLogs, weekExams] = await Promise.all([
    queryAll(
      `SELECT t.*, s.name as subject_name, s.code as subject_code, s.color as subject_color, s.instructor as subject_instructor
       FROM timetable_slots t
       JOIN subjects s ON s.id = t.subject_id
       WHERE t.semester_id = ?
       ORDER BY t.start_time ASC`,
      [semesterId]
    ),
    queryAll(
      `SELECT a.*, s.name as subject_name, s.code as subject_code, s.color as subject_color
       FROM attendance_logs a
       JOIN subjects s ON s.id = a.subject_id
       WHERE a.semester_id = ? AND a.date >= ? AND a.date <= ?
       ORDER BY a.start_time ASC`,
      [semesterId, startDate, endDate]
    ),
    queryAll(
      `SELECT e.*, s.name as subject_name, s.code as subject_code, s.color as subject_color
       FROM exams e
       JOIN subjects s ON s.id = e.subject_id
       WHERE e.semester_id = ? AND e.date >= ? AND e.date <= ?
       ORDER BY e.start_time ASC`,
      [semesterId, startDate, endDate]
    ),
  ]);

  const days = dates.map(({ date, dayOfWeek }) => ({
    date,
    dayOfWeek,
    items: buildDayItems(
      allSlots.filter((s) => s.day_of_week === dayOfWeek),
      weekLogs.filter((l) => l.date === date),
      weekExams.filter((e) => e.date === date)
    ),
  }));

  res.json({ startDate, endDate, days });
});

app.get('/api/attendance/reasons/export', async (req, res) => {
  const semParam = req.query.semesterId
    ? String(req.query.semesterId)
    : String(await getSetting('active_semester', '6'));
  const allSemesters = semParam === 'all';
  const semId = allSemesters ? null : Number(semParam);

  let query = `
    SELECT a.*, s.name as subject_name, s.code as subject_code, sem.name as semester_name
    FROM attendance_logs a
    JOIN subjects s ON s.id = a.subject_id
    JOIN semesters sem ON sem.id = a.semester_id
    WHERE a.status = 'missed'
  `;
  const params = [];
  if (!allSemesters) {
    query += ' AND a.semester_id = ?';
    params.push(semId);
  }
  query += ' ORDER BY a.date DESC, a.start_time DESC';

  const rows = await queryAll(query, params);
  const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

  const byReasonMap = new Map();
  const bySubjectMap = new Map();
  const byDayMap = new Map();

  const missedLectures = rows.map((r) => {
    const [y, m, d] = String(r.date).split('-').map(Number);
    const dayOfWeek = DAY_NAMES[new Date(y, m - 1, d).getDay()];
    const reason = (r.note || '').trim() || 'No reason added';

    byReasonMap.set(reason, (byReasonMap.get(reason) || 0) + 1);

    const subKey = `${r.subject_code ? `${r.subject_code} · ` : ''}${r.subject_name}`;
    const subEntry = bySubjectMap.get(subKey) || {
      code: r.subject_code || '',
      name: r.subject_name,
      missedCount: 0,
      reasons: {},
    };
    subEntry.missedCount++;
    subEntry.reasons[reason] = (subEntry.reasons[reason] || 0) + 1;
    bySubjectMap.set(subKey, subEntry);

    byDayMap.set(dayOfWeek, (byDayMap.get(dayOfWeek) || 0) + 1);

    return {
      id: r.id,
      semesterId: r.semester_id,
      semesterName: r.semester_name,
      date: r.date,
      dayOfWeek,
      startTime: r.start_time || '',
      endTime: r.end_time || '',
      slotType: r.slot_type,
      room: r.room || '',
      subjectCode: r.subject_code || '',
      subjectName: r.subject_name,
      reason,
      isExtra: Boolean(r.is_extra),
    };
  });

  const totalMissed = missedLectures.length;
  const summaryByReason = Array.from(byReasonMap.entries())
    .map(([reason, count]) => ({
      reason,
      count,
      percentage: totalMissed > 0 ? Math.round((count / totalMissed) * 1000) / 10 : 0,
    }))
    .sort((a, b) => b.count - a.count);

  const summaryBySubject = Array.from(bySubjectMap.values()).sort(
    (a, b) => b.missedCount - a.missedCount
  );

  const summaryByDayOfWeek = DAY_NAMES.map((day) => ({
    day,
    missedCount: byDayMap.get(day) || 0,
  })).filter((d) => d.missedCount > 0);

  res.json({
    exportedAt: new Date().toISOString(),
    scope: allSemesters ? 'all_semesters' : `semester_${semId}`,
    totalMissed,
    summaryByReason,
    summaryBySubject,
    summaryByDayOfWeek,
    missedLectures,
  });
});

app.post('/api/attendance/mark-day', async (req, res) => {
  const {
    semesterId,
    date,
    mode = 'holiday',
    half = 'afternoon',
    cutoffTime = '13:30',
    note = '',
  } = req.body || {};

  const semId = Number(semesterId || (await getSetting('active_semester', '6')));
  if (!date) return res.status(400).json({ error: 'date is required' });

  const [y, m, d] = String(date).split('-').map(Number);
  const dayOfWeek = new Date(y, m - 1, d).getDay();
  const label =
    note?.trim() ||
    (mode === 'holiday'
      ? 'Holiday'
      : half === 'morning'
      ? 'Half Day (Morning)'
      : 'Half Day (Afternoon)');

  const slots = await queryAll(
    'SELECT * FROM timetable_slots WHERE semester_id = ? AND day_of_week = ?',
    [semId, dayOfWeek]
  );

  const matchingSlots = slots.filter((s) => {
    if (mode === 'holiday') return true;
    return half === 'morning' ? s.start_time < cutoffTime : s.start_time >= cutoffTime;
  });

  const now = new Date().toISOString();
  const affected = await withTransaction(async (tx) => {
    let count = 0;
    for (const s of matchingSlots) {
      const existing = await queryGet(
        'SELECT id FROM attendance_logs WHERE slot_id = ? AND date = ?',
        [s.id, date],
        tx
      );
      if (existing) {
        await runSql(
          'UPDATE attendance_logs SET status = ?, note = ?, updated_at = ? WHERE id = ?',
          ['cancelled', label, now, existing.id],
          tx
        );
      } else {
        await runSql(
          `INSERT INTO attendance_logs
           (semester_id, subject_id, slot_id, date, start_time, end_time, slot_type, room, status, is_extra, note, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'cancelled', 0, ?, ?)`,
          [semId, s.subject_id, s.id, date, s.start_time, s.end_time, s.slot_type, s.room || '', label, now],
          tx
        );
      }
      count++;
    }

    const extras = await queryAll(
      'SELECT * FROM attendance_logs WHERE semester_id = ? AND date = ? AND slot_id IS NULL',
      [semId, date],
      tx
    );
    for (const ex of extras) {
      const matchesHalf =
        mode === 'holiday' ||
        (half === 'morning' ? (ex.start_time || '') < cutoffTime : (ex.start_time || '') >= cutoffTime);
      if (matchesHalf) {
        await runSql(
          'UPDATE attendance_logs SET status = ?, note = ?, updated_at = ? WHERE id = ?',
          ['cancelled', label, now, ex.id],
          tx
        );
        count++;
      }
    }
    return count;
  });

  res.json({ ok: true, affected, label });
});

app.post('/api/attendance/mark', async (req, res) => {
  const {
    semesterId,
    subjectId,
    slotId = null,
    logId = null,
    date,
    startTime = '',
    endTime = '',
    slotType = 'Lecture',
    room = '',
    status,
    isExtra = false,
    note = '',
  } = req.body || {};

  const semId = Number(semesterId || (await getSetting('active_semester', '6')));
  if (!subjectId || !date || !status) {
    return res.status(400).json({ error: 'subjectId, date, and status are required' });
  }

  if (status === 'unmarked') {
    if (slotId) {
      await runSql('DELETE FROM attendance_logs WHERE slot_id = ? AND date = ?', [Number(slotId), date]);
      return res.json({ ok: true, status: 'unmarked' });
    }
    if (logId) {
      await runSql('UPDATE attendance_logs SET status = ?, updated_at = ? WHERE id = ?', [
        'scheduled',
        new Date().toISOString(),
        Number(logId),
      ]);
      return res.json({ ok: true, id: Number(logId), status: 'unmarked' });
    }
  }

  if (!['scheduled', 'attended', 'missed', 'cancelled'].includes(status)) {
    return res.status(400).json({ error: 'Invalid status' });
  }

  const now = new Date().toISOString();
  if (logId && !slotId) {
    await runSql('UPDATE attendance_logs SET status = ?, note = ?, updated_at = ? WHERE id = ?', [
      status,
      note,
      now,
      Number(logId),
    ]);
    return res.json({ ok: true, id: Number(logId), status });
  }

  if (slotId) {
    const existing = await queryGet(
      'SELECT id FROM attendance_logs WHERE slot_id = ? AND date = ?',
      [Number(slotId), date]
    );
    if (existing) {
      await runSql('UPDATE attendance_logs SET status = ?, note = ?, updated_at = ? WHERE id = ?', [
        status,
        note,
        now,
        existing.id,
      ]);
      return res.json({ ok: true, id: existing.id, status });
    }
  }

  const info = await runSql(
    `INSERT INTO attendance_logs
     (semester_id, subject_id, slot_id, date, start_time, end_time, slot_type, room, status, is_extra, note, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      semId,
      Number(subjectId),
      slotId ? Number(slotId) : null,
      date,
      startTime,
      endTime,
      slotType,
      room,
      status,
      isExtra ? 1 : 0,
      note,
      now,
    ]
  );

  res.status(201).json({ ok: true, id: info.lastInsertRowid, status });
});

app.delete('/api/attendance/:id', async (req, res) => {
  await runSql('DELETE FROM attendance_logs WHERE id = ?', [Number(req.params.id)]);
  res.json({ ok: true });
});

// ---------------- TODOS ----------------
app.get('/api/todos', async (_req, res) => {
  const rows = await queryAll(
    `SELECT t.*, s.name as subject_name, s.code as subject_code, s.color as subject_color
     FROM todos t
     LEFT JOIN subjects s ON s.id = t.subject_id
     ORDER BY t.completed ASC,
       CASE t.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END ASC,
       CASE WHEN t.due_date = '' THEN '9999-99-99' ELSE t.due_date END ASC,
       t.id DESC`
  );
  res.json(rows);
});

app.post('/api/todos', async (req, res) => {
  const {
    title,
    notes = '',
    dueDate = '',
    dueTime = '',
    priority = 'medium',
    category = 'College',
    semesterId = null,
    subjectId = null,
  } = req.body || {};
  if (!title || !String(title).trim()) {
    return res.status(400).json({ error: 'Task title is required' });
  }
  const info = await runSql(
    `INSERT INTO todos (title, notes, due_date, due_time, priority, category, semester_id, subject_id, completed, completed_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, '', ?)`,
    [
      String(title).trim(),
      notes,
      dueDate,
      dueTime,
      priority,
      category,
      semesterId ? Number(semesterId) : null,
      subjectId ? Number(subjectId) : null,
      new Date().toISOString(),
    ]
  );
  res.status(201).json(await queryGet('SELECT * FROM todos WHERE id = ?', [info.lastInsertRowid]));
});

app.patch('/api/todos/:id', async (req, res) => {
  const id = Number(req.params.id);
  const existing = await queryGet('SELECT * FROM todos WHERE id = ?', [id]);
  if (!existing) return res.status(404).json({ error: 'Task not found' });
  const { title, notes, dueDate, dueTime, priority, category, semesterId, subjectId, completed } = req.body || {};
  const nextCompleted = completed !== undefined ? (completed ? 1 : 0) : existing.completed;
  const nextCompletedAt =
    completed !== undefined ? (completed ? new Date().toISOString() : '') : existing.completed_at;

  await runSql(
    `UPDATE todos
     SET title = ?, notes = ?, due_date = ?, due_time = ?, priority = ?, category = ?,
         semester_id = ?, subject_id = ?, completed = ?, completed_at = ?
     WHERE id = ?`,
    [
      title ?? existing.title,
      notes ?? existing.notes,
      dueDate ?? existing.due_date,
      dueTime ?? existing.due_time,
      priority ?? existing.priority,
      category ?? existing.category,
      semesterId !== undefined ? (semesterId ? Number(semesterId) : null) : existing.semester_id,
      subjectId !== undefined ? (subjectId ? Number(subjectId) : null) : existing.subject_id,
      nextCompleted,
      nextCompletedAt,
      id,
    ]
  );
  res.json(await queryGet('SELECT * FROM todos WHERE id = ?', [id]));
});

app.delete('/api/todos/:id', async (req, res) => {
  await runSql('DELETE FROM todos WHERE id = ?', [Number(req.params.id)]);
  res.json({ ok: true });
});

// ---------------- HABITS ----------------
function computeStreak(datesSet, todayStr) {
  let streak = 0;
  const [y, m, d] = todayStr.split('-').map(Number);
  const cursor = new Date(y, m - 1, d);
  const fmt = (dt) =>
    `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;

  if (!datesSet.has(todayStr)) {
    cursor.setDate(cursor.getDate() - 1);
  }
  while (datesSet.has(fmt(cursor))) {
    streak++;
    cursor.setDate(cursor.getDate() - 1);
  }
  return streak;
}

app.get('/api/habits', async (req, res) => {
  const today = req.query.today ? String(req.query.today) : toLocalDateStr(new Date());
  const [habits, logs] = await Promise.all([
    queryAll('SELECT * FROM habits ORDER BY id ASC'),
    queryAll('SELECT habit_id, date FROM habit_logs ORDER BY date DESC'),
  ]);
  const map = {};
  for (const l of logs) {
    if (!map[l.habit_id]) map[l.habit_id] = [];
    map[l.habit_id].push(l.date);
  }
  res.json(
    habits.map((h) => {
      const dates = map[h.id] || [];
      const set = new Set(dates);
      return {
        ...h,
        dates,
        completedToday: set.has(today),
        streak: computeStreak(set, today),
      };
    })
  );
});

app.post('/api/habits', async (req, res) => {
  const { title, color = '#6366f1', targetPerWeek = 7 } = req.body || {};
  if (!title || !String(title).trim()) return res.status(400).json({ error: 'Habit title required' });
  const info = await runSql(
    'INSERT INTO habits (title, color, target_per_week, created_at) VALUES (?, ?, ?, ?)',
    [String(title).trim(), color, Number(targetPerWeek) || 7, new Date().toISOString()]
  );
  res.status(201).json(await queryGet('SELECT * FROM habits WHERE id = ?', [info.lastInsertRowid]));
});

app.delete('/api/habits/:id', async (req, res) => {
  await runSql('DELETE FROM habits WHERE id = ?', [Number(req.params.id)]);
  res.json({ ok: true });
});

app.post('/api/habits/:id/toggle', async (req, res) => {
  const habitId = Number(req.params.id);
  const date = req.body?.date || toLocalDateStr(new Date());
  const existing = await queryGet(
    'SELECT id FROM habit_logs WHERE habit_id = ? AND date = ?',
    [habitId, date]
  );
  if (existing) {
    await runSql('DELETE FROM habit_logs WHERE id = ?', [existing.id]);
    return res.json({ completed: false, date });
  }
  await runSql('INSERT INTO habit_logs (habit_id, date) VALUES (?, ?)', [habitId, date]);
  res.json({ completed: true, date });
});

// ---------------- GOALS & MILESTONES ----------------
app.get('/api/goals', async (_req, res) => {
  const [goals, milestones] = await Promise.all([
    queryAll('SELECT * FROM goals ORDER BY pinned DESC, status ASC, id DESC'),
    queryAll('SELECT * FROM goal_milestones ORDER BY sort_order ASC, id ASC'),
  ]);
  const mMap = {};
  for (const m of milestones) {
    if (!mMap[m.goal_id]) mMap[m.goal_id] = [];
    mMap[m.goal_id].push(m);
  }
  res.json(goals.map((g) => ({ ...g, milestones: mMap[g.id] || [] })));
});

app.post('/api/goals', async (req, res) => {
  const {
    title,
    description = '',
    horizon = 'short',
    category = 'Academic',
    semesterId = null,
    targetDate = '',
    progress = 0,
    pinned = false,
    milestones = [],
  } = req.body || {};
  if (!title || !String(title).trim()) return res.status(400).json({ error: 'Goal title is required' });

  const goalId = await withTransaction(async (tx) => {
    const info = await runSql(
      `INSERT INTO goals (title, description, horizon, category, semester_id, target_date, progress, status, pinned, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`,
      [
        String(title).trim(),
        description,
        horizon,
        category,
        semesterId ? Number(semesterId) : null,
        targetDate,
        Number(progress) || 0,
        pinned ? 1 : 0,
        new Date().toISOString(),
      ],
      tx
    );
    const gid = info.lastInsertRowid;
    if (Array.isArray(milestones) && milestones.length > 0) {
      for (let idx = 0; idx < milestones.length; idx++) {
        const mTitle = String(milestones[idx] || '').trim();
        if (mTitle) {
          await runSql(
            'INSERT INTO goal_milestones (goal_id, title, completed, sort_order) VALUES (?, ?, 0, ?)',
            [gid, mTitle, idx],
            tx
          );
        }
      }
    }
    return gid;
  });

  const created = await queryGet('SELECT * FROM goals WHERE id = ?', [goalId]);
  const ms = await queryAll('SELECT * FROM goal_milestones WHERE goal_id = ?', [goalId]);
  res.status(201).json({ ...created, milestones: ms });
});

app.patch('/api/goals/:id', async (req, res) => {
  const id = Number(req.params.id);
  const existing = await queryGet('SELECT * FROM goals WHERE id = ?', [id]);
  if (!existing) return res.status(404).json({ error: 'Goal not found' });

  const { title, description, horizon, category, semesterId, targetDate, progress, status, pinned } = req.body || {};
  const nextProgress = progress !== undefined ? Math.max(0, Math.min(100, Number(progress))) : existing.progress;
  const nextStatus = status ?? (nextProgress === 100 ? 'completed' : existing.status);

  await runSql(
    `UPDATE goals
     SET title = ?, description = ?, horizon = ?, category = ?, semester_id = ?,
         target_date = ?, progress = ?, status = ?, pinned = ?
     WHERE id = ?`,
    [
      title ?? existing.title,
      description ?? existing.description,
      horizon ?? existing.horizon,
      category ?? existing.category,
      semesterId !== undefined ? (semesterId ? Number(semesterId) : null) : existing.semester_id,
      targetDate ?? existing.target_date,
      nextProgress,
      nextStatus,
      pinned !== undefined ? (pinned ? 1 : 0) : existing.pinned,
      id,
    ]
  );
  const updated = await queryGet('SELECT * FROM goals WHERE id = ?', [id]);
  const ms = await queryAll('SELECT * FROM goal_milestones WHERE goal_id = ? ORDER BY sort_order ASC, id ASC', [id]);
  res.json({ ...updated, milestones: ms });
});

app.delete('/api/goals/:id', async (req, res) => {
  await runSql('DELETE FROM goals WHERE id = ?', [Number(req.params.id)]);
  res.json({ ok: true });
});

app.post('/api/goals/:id/milestones', async (req, res) => {
  const goalId = Number(req.params.id);
  const { title } = req.body || {};
  if (!title || !String(title).trim()) return res.status(400).json({ error: 'Milestone title required' });
  const countRow = await queryGet('SELECT COUNT(*) as c FROM goal_milestones WHERE goal_id = ?', [goalId]);
  const info = await runSql(
    'INSERT INTO goal_milestones (goal_id, title, completed, sort_order) VALUES (?, ?, 0, ?)',
    [goalId, String(title).trim(), countRow?.c || 0]
  );
  await recalcGoalProgress(goalId);
  res.status(201).json(await queryGet('SELECT * FROM goal_milestones WHERE id = ?', [info.lastInsertRowid]));
});

app.patch('/api/milestones/:id', async (req, res) => {
  const id = Number(req.params.id);
  const existing = await queryGet('SELECT * FROM goal_milestones WHERE id = ?', [id]);
  if (!existing) return res.status(404).json({ error: 'Milestone not found' });
  const { title, completed } = req.body || {};
  await runSql('UPDATE goal_milestones SET title = ?, completed = ? WHERE id = ?', [
    title ?? existing.title,
    completed !== undefined ? (completed ? 1 : 0) : existing.completed,
    id,
  ]);
  await recalcGoalProgress(existing.goal_id);
  res.json(await queryGet('SELECT * FROM goal_milestones WHERE id = ?', [id]));
});

app.delete('/api/milestones/:id', async (req, res) => {
  const id = Number(req.params.id);
  const existing = await queryGet('SELECT * FROM goal_milestones WHERE id = ?', [id]);
  if (!existing) return res.status(404).json({ error: 'Milestone not found' });
  await runSql('DELETE FROM goal_milestones WHERE id = ?', [id]);
  await recalcGoalProgress(existing.goal_id);
  res.json({ ok: true });
});

// ---------------- TRANSACTIONS (EXPENSE & INCOME TRACKER) ----------------
app.get('/api/transactions', async (req, res) => {
  const month = req.query.month ? String(req.query.month) : null;
  const rows = month
    ? await queryAll('SELECT * FROM transactions WHERE date LIKE ? ORDER BY date DESC, id DESC', [`${month}-%`])
    : await queryAll('SELECT * FROM transactions ORDER BY date DESC, id DESC LIMIT 500');

  let totalExpense = 0;
  let totalIncome = 0;
  const byCategory = {};
  const byDay = {};

  for (const r of rows) {
    if (r.type === 'expense') {
      totalExpense += Number(r.amount);
      byCategory[r.category] = (byCategory[r.category] || 0) + Number(r.amount);
      byDay[r.date] = (byDay[r.date] || 0) + Number(r.amount);
    } else {
      totalIncome += Number(r.amount);
    }
  }

  res.json({
    transactions: rows,
    summary: {
      totalExpense: Math.round(totalExpense * 100) / 100,
      totalIncome: Math.round(totalIncome * 100) / 100,
      byCategory,
      byDay,
    },
  });
});

app.post('/api/transactions', async (req, res) => {
  const {
    type = 'expense',
    amount,
    category = 'Misc',
    title,
    paymentMode = 'UPI',
    date,
    notes = '',
  } = req.body || {};

  if (!title || !String(title).trim() || !amount || Number(amount) <= 0 || !date) {
    return res.status(400).json({ error: 'title, positive amount, and date are required' });
  }

  const info = await runSql(
    `INSERT INTO transactions (type, amount, category, title, payment_mode, date, notes, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      type === 'income' ? 'income' : 'expense',
      Number(amount),
      category,
      String(title).trim(),
      paymentMode,
      date,
      notes,
      new Date().toISOString(),
    ]
  );
  res.status(201).json(await queryGet('SELECT * FROM transactions WHERE id = ?', [info.lastInsertRowid]));
});

app.patch('/api/transactions/:id', async (req, res) => {
  const id = Number(req.params.id);
  const existing = await queryGet('SELECT * FROM transactions WHERE id = ?', [id]);
  if (!existing) return res.status(404).json({ error: 'Transaction not found' });
  const { type, amount, category, title, paymentMode, date, notes } = req.body || {};
  await runSql(
    `UPDATE transactions SET type = ?, amount = ?, category = ?, title = ?, payment_mode = ?, date = ?, notes = ? WHERE id = ?`,
    [
      type ?? existing.type,
      amount !== undefined ? Number(amount) : existing.amount,
      category ?? existing.category,
      title ?? existing.title,
      paymentMode ?? existing.payment_mode,
      date ?? existing.date,
      notes ?? existing.notes,
      id,
    ]
  );
  res.json(await queryGet('SELECT * FROM transactions WHERE id = ?', [id]));
});

app.delete('/api/transactions/:id', async (req, res) => {
  await runSql('DELETE FROM transactions WHERE id = ?', [Number(req.params.id)]);
  res.json({ ok: true });
});

// ---------------- EXAMS & MARKS TRACKER ----------------
app.get('/api/exams', async (req, res) => {
  const semesterId = Number(req.query.semesterId || (await getSetting('active_semester', '6')));
  const rows = await queryAll(
    `SELECT e.*, s.name as subject_name, s.code as subject_code, s.color as subject_color
     FROM exams e
     JOIN subjects s ON s.id = e.subject_id
     WHERE e.semester_id = ?
     ORDER BY e.date ASC, e.start_time ASC`,
    [semesterId]
  );
  res.json(rows);
});

app.post('/api/exams', async (req, res) => {
  const {
    semesterId,
    subjectId,
    examType = 'CCE1',
    title = '',
    date,
    startTime,
    endTime,
    room = '',
    maxMarks = 30,
    obtainedMarks = null,
    replaceMode = 'overlap',
    notes = '',
  } = req.body || {};

  const semId = Number(semesterId || (await getSetting('active_semester', '6')));
  if (!subjectId || !date || !startTime || !endTime) {
    return res.status(400).json({ error: 'subjectId, date, startTime, and endTime are required' });
  }

  const info = await runSql(
    `INSERT INTO exams
     (semester_id, subject_id, exam_type, title, date, start_time, end_time, room, max_marks, obtained_marks, replace_mode, notes, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      semId,
      Number(subjectId),
      String(examType).trim(),
      String(title).trim(),
      String(date).trim(),
      String(startTime).trim(),
      String(endTime).trim(),
      String(room).trim(),
      Number(maxMarks) || 30,
      obtainedMarks === '' || obtainedMarks === null ? null : Number(obtainedMarks),
      replaceMode,
      String(notes).trim(),
      new Date().toISOString(),
    ]
  );

  res.status(201).json(
    await queryGet(
      `SELECT e.*, s.name as subject_name, s.code as subject_code, s.color as subject_color
       FROM exams e JOIN subjects s ON s.id = e.subject_id WHERE e.id = ?`,
      [info.lastInsertRowid]
    )
  );
});

app.post('/api/exams/import', async (req, res) => {
  const { semesterId, items = [] } = req.body || {};
  const semId = Number(semesterId || (await getSetting('active_semester', '6')));
  if (!Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ error: 'No exam items provided' });
  }

  const defaultTarget = Number(await getSetting('default_attendance_target', '75'));

  const createdCount = await withTransaction(async (tx) => {
    const existingSubjects = await queryAll(
      'SELECT * FROM subjects WHERE semester_id = ?',
      [semId],
      tx
    );
    let count = 0;

    for (const item of items) {
      const code = String(item.code || '').trim();
      const name = String(item.name || item.subject || '').trim();
      if (!item.date || !item.startTime || !item.endTime || (!code && !name)) continue;

      let sub = existingSubjects.find(
        (s) =>
          (code && s.code.trim().toLowerCase() === code.toLowerCase()) ||
          (name && s.name.trim().toLowerCase() === name.toLowerCase())
      );
      if (!sub) {
        const color = PALETTE[existingSubjects.length % PALETTE.length];
        const info = await runSql(
          `INSERT INTO subjects (semester_id, code, name, instructor, color, target_pct, credits, created_at)
           VALUES (?, ?, ?, '', ?, ?, 4, ?)`,
          [semId, code, name || code, color, defaultTarget, new Date().toISOString()],
          tx
        );
        sub = { id: info.lastInsertRowid, code, name: name || code };
        existingSubjects.push(sub);
      }

      await runSql(
        `INSERT INTO exams
         (semester_id, subject_id, exam_type, title, date, start_time, end_time, room, max_marks, obtained_marks, replace_mode, notes, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          semId,
          sub.id,
          String(item.examType || 'CCE1').trim(),
          String(item.title || '').trim(),
          String(item.date).trim(),
          String(item.startTime).trim(),
          String(item.endTime).trim(),
          String(item.room || '').trim(),
          Number(item.maxMarks) || 30,
          item.obtainedMarks === '' || item.obtainedMarks === null || item.obtainedMarks === undefined
            ? null
            : Number(item.obtainedMarks),
          item.replaceMode || 'overlap',
          String(item.notes || '').trim(),
          new Date().toISOString(),
        ],
        tx
      );
      count++;
    }
    return count;
  });

  res.json({ ok: true, createdCount });
});

app.patch('/api/exams/:id', async (req, res) => {
  const id = Number(req.params.id);
  const existing = await queryGet('SELECT * FROM exams WHERE id = ?', [id]);
  if (!existing) return res.status(404).json({ error: 'Exam not found' });

  const {
    subjectId,
    examType,
    title,
    date,
    startTime,
    endTime,
    room,
    maxMarks,
    obtainedMarks,
    replaceMode,
    notes,
  } = req.body || {};

  await runSql(
    `UPDATE exams
     SET subject_id = ?, exam_type = ?, title = ?, date = ?, start_time = ?, end_time = ?,
         room = ?, max_marks = ?, obtained_marks = ?, replace_mode = ?, notes = ?
     WHERE id = ?`,
    [
      subjectId !== undefined ? Number(subjectId) : existing.subject_id,
      examType ?? existing.exam_type,
      title ?? existing.title,
      date ?? existing.date,
      startTime ?? existing.start_time,
      endTime ?? existing.end_time,
      room ?? existing.room,
      maxMarks !== undefined ? Number(maxMarks) : existing.max_marks,
      obtainedMarks === '' || obtainedMarks === null
        ? null
        : obtainedMarks !== undefined
        ? Number(obtainedMarks)
        : existing.obtained_marks,
      replaceMode ?? existing.replace_mode,
      notes ?? existing.notes,
      id,
    ]
  );

  res.json(
    await queryGet(
      `SELECT e.*, s.name as subject_name, s.code as subject_code, s.color as subject_color
       FROM exams e JOIN subjects s ON s.id = e.subject_id WHERE e.id = ?`,
      [id]
    )
  );
});

app.delete('/api/exams/:id', async (req, res) => {
  await runSql('DELETE FROM exams WHERE id = ?', [Number(req.params.id)]);
  res.json({ ok: true });
});

// ---------------- SLEEP & WAKEUP TRACKER ----------------
function computeDurationMins(sleepAt, wakeAt) {
  if (!sleepAt || !wakeAt) return 0;
  return Math.max(0, Math.round((new Date(wakeAt).getTime() - new Date(sleepAt).getTime()) / 60000));
}

app.get('/api/sleep', async (req, res) => {
  const semesterId = Number(req.query.semesterId || (await getSetting('active_semester', '6')));
  const targetHours = Number(await getSetting('sleep_target_hours', '7.5')) || 7.5;
  const webhookToken = await getSetting('sleep_webhook_token', '');

  const [activeSessionRow, logs, morningMissed] = await Promise.all([
    queryGet("SELECT * FROM sleep_logs WHERE wake_at = '' ORDER BY id DESC LIMIT 1"),
    queryAll('SELECT * FROM sleep_logs ORDER BY sleep_at DESC, id DESC LIMIT 60'),
    queryAll(
      `SELECT a.date, s.code, s.name
       FROM attendance_logs a
       JOIN subjects s ON s.id = a.subject_id
       WHERE a.semester_id = ? AND a.status = 'missed' AND a.start_time != '' AND a.start_time < '10:30'`,
      [semesterId]
    ),
  ]);

  const activeSession = activeSessionRow || null;
  const completed14 = logs.filter((l) => l.wake_at && l.duration_mins > 0).slice(0, 14);
  const avgDurationMins =
    completed14.length > 0
      ? Math.round(completed14.reduce((a, l) => a + l.duration_mins, 0) / completed14.length)
      : 0;

  let avgBedtimeMinutesFromMidnight = null;
  let avgWakeMinutesFromMidnight = null;
  if (completed14.length > 0) {
    const bedMins = completed14.map((l) => {
      const dt = new Date(l.sleep_at);
      let mins = dt.getHours() * 60 + dt.getMinutes();
      if (mins < 16 * 60) mins += 24 * 60;
      return mins;
    });
    avgBedtimeMinutesFromMidnight =
      Math.round(bedMins.reduce((a, b) => a + b, 0) / bedMins.length) % (24 * 60);

    const wakeMins = completed14.map((l) => {
      const dt = new Date(l.wake_at);
      return dt.getHours() * 60 + dt.getMinutes();
    });
    avgWakeMinutesFromMidnight = Math.round(wakeMins.reduce((a, b) => a + b, 0) / wakeMins.length);
  }

  const last7 = completed14.slice(0, 7);
  const targetMins = Math.round(targetHours * 60);
  const sleepDebtMins = last7.reduce((acc, l) => acc + (targetMins - l.duration_mins), 0);

  const missedByDate = {};
  for (const m of morningMissed) {
    if (!missedByDate[m.date]) missedByDate[m.date] = [];
    missedByDate[m.date].push(m.code || m.name);
  }

  const mainSleepByDate = {};
  for (const l of logs) {
    if (!l.wake_date || l.duration_mins <= 0) continue;
    if (!mainSleepByDate[l.wake_date] || l.duration_mins > mainSleepByDate[l.wake_date].duration_mins) {
      mainSleepByDate[l.wake_date] = l;
    }
  }

  let shortSleepDays = 0;
  let shortSleepMissedMorning = 0;
  let goodSleepDays = 0;
  let goodSleepMissedMorning = 0;
  const recentImpacted = [];

  for (const [date, sleep] of Object.entries(mainSleepByDate)) {
    const missedList = missedByDate[date] || [];
    if (sleep.duration_mins < 390) {
      shortSleepDays++;
      if (missedList.length > 0) {
        shortSleepMissedMorning++;
        recentImpacted.push({
          date,
          sleepHours: Math.round((sleep.duration_mins / 60) * 10) / 10,
          missedMorningClasses: missedList,
        });
      }
    } else {
      goodSleepDays++;
      if (missedList.length > 0) goodSleepMissedMorning++;
    }
  }

  res.json({
    activeSession,
    logs,
    targetHours,
    webhookToken,
    stats: {
      avgDurationMins,
      avgBedtimeMinutesFromMidnight,
      avgWakeMinutesFromMidnight,
      sleepDebtMins,
      totalNights: completed14.length,
    },
    morningCorrelation: {
      shortSleepDays,
      shortSleepMissedMorning,
      goodSleepDays,
      goodSleepMissedMorning,
      recentImpacted: recentImpacted.slice(0, 5),
    },
  });
});

app.post('/api/sleep/toggle', async (_req, res) => {
  const now = new Date();
  const nowIso = now.toISOString();
  const todayLocal = toLocalDateStr(now);

  const openSession = await queryGet(
    "SELECT * FROM sleep_logs WHERE wake_at = '' ORDER BY id DESC LIMIT 1"
  );

  if (openSession) {
    const durMins = computeDurationMins(openSession.sleep_at, nowIso);
    await runSql(
      'UPDATE sleep_logs SET wake_at = ?, duration_mins = ?, wake_date = ? WHERE id = ?',
      [nowIso, durMins, todayLocal, openSession.id]
    );
    return res.json({ action: 'woke_up', id: openSession.id, durationMins: durMins });
  }

  const info = await runSql(
    "INSERT INTO sleep_logs (sleep_at, wake_at, duration_mins, wake_date, source, notes, created_at) VALUES (?, '', 0, '', 'manual', '', ?)",
    [nowIso, nowIso]
  );
  res.status(201).json({ action: 'started_sleep', id: info.lastInsertRowid });
});

app.post('/api/sleep', async (req, res) => {
  const { sleepAt, wakeAt = '', quality = null, notes = '' } = req.body || {};
  if (!sleepAt) return res.status(400).json({ error: 'sleepAt is required' });
  const durMins = wakeAt ? computeDurationMins(sleepAt, wakeAt) : 0;
  const wakeDate = wakeAt ? toLocalDateStr(new Date(wakeAt)) : '';
  const info = await runSql(
    'INSERT INTO sleep_logs (sleep_at, wake_at, duration_mins, wake_date, source, quality, notes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [
      sleepAt,
      wakeAt,
      durMins,
      wakeDate,
      'manual',
      quality ? Number(quality) : null,
      notes,
      new Date().toISOString(),
    ]
  );
  res.status(201).json(await queryGet('SELECT * FROM sleep_logs WHERE id = ?', [info.lastInsertRowid]));
});

app.patch('/api/sleep/:id', async (req, res) => {
  const id = Number(req.params.id);
  const existing = await queryGet('SELECT * FROM sleep_logs WHERE id = ?', [id]);
  if (!existing) return res.status(404).json({ error: 'Sleep log not found' });

  const nextSleep = req.body?.sleepAt ?? existing.sleep_at;
  const nextWake = req.body?.wakeAt !== undefined ? req.body.wakeAt : existing.wake_at;
  const durMins = nextWake ? computeDurationMins(nextSleep, nextWake) : 0;
  const wakeDate = nextWake ? toLocalDateStr(new Date(nextWake)) : '';

  await runSql(
    'UPDATE sleep_logs SET sleep_at = ?, wake_at = ?, duration_mins = ?, wake_date = ?, quality = ?, notes = ? WHERE id = ?',
    [
      nextSleep,
      nextWake,
      durMins,
      wakeDate,
      req.body?.quality !== undefined
        ? req.body.quality === null || req.body.quality === ''
          ? null
          : Number(req.body.quality)
        : existing.quality,
      req.body?.notes ?? existing.notes,
      id,
    ]
  );
  res.json(await queryGet('SELECT * FROM sleep_logs WHERE id = ?', [id]));
});

app.delete('/api/sleep/:id', async (req, res) => {
  await runSql('DELETE FROM sleep_logs WHERE id = ?', [Number(req.params.id)]);
  res.json({ ok: true });
});

app.post('/api/sleep/regenerate-token', async (_req, res) => {
  const nextToken = crypto.randomBytes(18).toString('hex');
  await setSetting('sleep_webhook_token', nextToken);
  res.json({ webhookToken: nextToken });
});

// ---------------- ASSIGNMENTS & SUBJECT-WISE FILESYSTEM ----------------
const CHUNK_SIZE_BYTES = 512 * 1024; // 512 KB chunks for Turso/SQLite blob persistence

const uploadMiddleware = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 25 * 1024 * 1024, // 25 MB per file
    files: 20,
  },
});

const VALID_ASSIGNMENT_STATUSES = ['pending', 'in_progress', 'submitted', 'graded'];
const VALID_ASSIGNMENT_PRIORITIES = ['urgent', 'high', 'medium', 'low'];
const VALID_FILE_KINDS = ['brief', 'submission', 'resource', 'notes'];

function sanitizeSegment(raw, fallback = 'item') {
  const cleaned = String(raw || '')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ')
    .replace(/\.+/g, (m) => (m.length > 1 ? '.' : m))
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[.\s]+|[.\s]+$/g, '');
  if (!cleaned || cleaned === '.' || cleaned === '..') return fallback;
  return cleaned.slice(0, 120);
}

function sanitizeFileName(raw) {
  const base = path.basename(String(raw || 'file'));
  const ext = path.extname(base).replace(/[<>:"/\\|?*\x00-\x1f]/g, '').slice(0, 20);
  const stem = sanitizeSegment(path.basename(base, path.extname(base)), 'file');
  return `${stem}${ext}`;
}

function normalizeFolderPath(raw) {
  if (!raw) return '';
  const segments = String(raw)
    .split(/[/\\]+/)
    .map((s) => s.trim())
    .filter((s) => s && s !== '.' && s !== '..')
    .map((s) => sanitizeSegment(s, 'folder'));
  return segments.join('/');
}

function subjectFolderSegment(subject) {
  const label = subject?.code
    ? `${subject.code} - ${subject.name}`
    : subject?.name || `Subject ${subject?.id || ''}`;
  return sanitizeSegment(label, `subject-${subject?.id || 'unknown'}`);
}

function resolveSafeFilePath(relPath) {
  const rootResolved = path.resolve(FILES_ROOT);
  const target = path.resolve(rootResolved, relPath);
  if (target !== rootResolved && !target.startsWith(rootResolved + path.sep)) {
    throw new Error('Invalid file path');
  }
  return target;
}

async function ensureSubjectFoldersInDb(semesterId, subjectId, folderPath, tx = null) {
  const normalized = normalizeFolderPath(folderPath);
  if (!normalized) return '';
  const parts = normalized.split('/');
  const now = new Date().toISOString();
  let acc = '';
  for (const part of parts) {
    acc = acc ? `${acc}/${part}` : part;
    await runSql(
      `INSERT OR IGNORE INTO subject_folders (semester_id, subject_id, folder_path, created_at)
       VALUES (?, ?, ?, ?)`,
      [semesterId, subjectId, acc, now],
      tx
    );
  }
  return normalized;
}

function getAssignmentFolderDir(semesterId, subject, folderPath) {
  const parts = [
    `sem-${semesterId}`,
    subjectFolderSegment(subject),
    ...(folderPath ? folderPath.split('/') : []),
  ];
  return parts.join('/');
}

async function fetchAssignmentById(id) {
  const row = await queryGet(
    `SELECT a.*, s.name as subject_name, s.code as subject_code, s.color as subject_color
     FROM assignments a
     JOIN subjects s ON s.id = a.subject_id
     WHERE a.id = ?`,
    [id]
  );
  if (!row) return null;
  const files = await queryAll(
    `SELECT * FROM subject_files WHERE assignment_id = ? ORDER BY created_at DESC, id DESC`,
    [id]
  );
  return { ...row, files, fileCount: files.length };
}

app.get('/api/assignments', async (req, res) => {
  const semesterId = Number(req.query.semesterId || (await getSetting('active_semester', '6')));
  const subjectId = req.query.subjectId ? Number(req.query.subjectId) : null;

  let query = `
    SELECT a.*, s.name as subject_name, s.code as subject_code, s.color as subject_color
    FROM assignments a
    JOIN subjects s ON s.id = a.subject_id
    WHERE a.semester_id = ?
  `;
  const params = [semesterId];
  if (subjectId) {
    query += ' AND a.subject_id = ?';
    params.push(subjectId);
  }
  query += `
    ORDER BY
      CASE a.status WHEN 'in_progress' THEN 0 WHEN 'pending' THEN 1 WHEN 'submitted' THEN 2 ELSE 3 END ASC,
      CASE WHEN a.due_date = '' THEN '9999-99-99' ELSE a.due_date END ASC,
      a.id DESC
  `;

  const [rows, files] = await Promise.all([
    queryAll(query, params),
    queryAll(
      `SELECT * FROM subject_files WHERE semester_id = ? AND assignment_id IS NOT NULL ORDER BY created_at DESC, id DESC`,
      [semesterId]
    ),
  ]);

  const fileMap = new Map();
  for (const f of files) {
    if (!fileMap.has(f.assignment_id)) fileMap.set(f.assignment_id, []);
    fileMap.get(f.assignment_id).push(f);
  }

  res.json(
    rows.map((r) => {
      const attached = fileMap.get(r.id) || [];
      return { ...r, files: attached, fileCount: attached.length };
    })
  );
});

app.post('/api/assignments', async (req, res) => {
  const {
    semesterId,
    subjectId,
    title,
    description = '',
    assignmentType = 'Assignment',
    status = 'pending',
    priority = 'medium',
    dueDate = '',
    dueTime = '',
    maxMarks = null,
    obtainedMarks = null,
    submissionUrl = '',
    notes = '',
    createFolder = true,
  } = req.body || {};

  const semId = Number(semesterId || (await getSetting('active_semester', '6')));
  if (!subjectId || !title || !String(title).trim()) {
    return res.status(400).json({ error: 'subjectId and title are required' });
  }

  const subject = await queryGet('SELECT * FROM subjects WHERE id = ?', [Number(subjectId)]);
  if (!subject) return res.status(404).json({ error: 'Subject not found' });

  const cleanStatus = VALID_ASSIGNMENT_STATUSES.includes(status) ? status : 'pending';
  const cleanPriority = VALID_ASSIGNMENT_PRIORITIES.includes(priority) ? priority : 'medium';
  const now = new Date().toISOString();
  const submittedAt = cleanStatus === 'submitted' || cleanStatus === 'graded' ? now : '';

  const info = await runSql(
    `INSERT INTO assignments
     (semester_id, subject_id, title, description, assignment_type, status, priority, due_date, due_time,
      max_marks, obtained_marks, submission_url, submitted_at, notes, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      semId,
      Number(subjectId),
      String(title).trim(),
      String(description || '').trim(),
      String(assignmentType || 'Assignment').trim(),
      cleanStatus,
      cleanPriority,
      String(dueDate || '').trim(),
      String(dueTime || '').trim(),
      maxMarks === '' || maxMarks === null || maxMarks === undefined ? null : Number(maxMarks),
      obtainedMarks === '' || obtainedMarks === null || obtainedMarks === undefined ? null : Number(obtainedMarks),
      String(submissionUrl || '').trim(),
      submittedAt,
      String(notes || '').trim(),
      now,
      now,
    ]
  );

  if (createFolder) {
    const folderPath = normalizeFolderPath(`Assignments/${sanitizeSegment(title, 'Assignment')}`);
    await ensureSubjectFoldersInDb(semId, Number(subjectId), folderPath);
    const absDir = resolveSafeFilePath(getAssignmentFolderDir(semId, subject, folderPath));
    fs.mkdirSync(absDir, { recursive: true });
  }

  res.status(201).json(await fetchAssignmentById(info.lastInsertRowid));
});

app.patch('/api/assignments/:id', async (req, res) => {
  const id = Number(req.params.id);
  const existing = await queryGet('SELECT * FROM assignments WHERE id = ?', [id]);
  if (!existing) return res.status(404).json({ error: 'Assignment not found' });

  const {
    subjectId,
    title,
    description,
    assignmentType,
    status,
    priority,
    dueDate,
    dueTime,
    maxMarks,
    obtainedMarks,
    submissionUrl,
    notes,
  } = req.body || {};

  const nextStatus =
    status !== undefined && VALID_ASSIGNMENT_STATUSES.includes(status) ? status : existing.status;
  const nextPriority =
    priority !== undefined && VALID_ASSIGNMENT_PRIORITIES.includes(priority)
      ? priority
      : existing.priority;

  const now = new Date().toISOString();
  let nextSubmittedAt = existing.submitted_at;
  if ((nextStatus === 'submitted' || nextStatus === 'graded') && !existing.submitted_at) {
    nextSubmittedAt = now;
  } else if (nextStatus === 'pending' || nextStatus === 'in_progress') {
    nextSubmittedAt = '';
  }

  await runSql(
    `UPDATE assignments
     SET subject_id = ?, title = ?, description = ?, assignment_type = ?, status = ?, priority = ?,
         due_date = ?, due_time = ?, max_marks = ?, obtained_marks = ?, submission_url = ?,
         submitted_at = ?, notes = ?, updated_at = ?
     WHERE id = ?`,
    [
      subjectId !== undefined ? Number(subjectId) : existing.subject_id,
      title !== undefined ? String(title).trim() || existing.title : existing.title,
      description !== undefined ? String(description) : existing.description,
      assignmentType !== undefined ? String(assignmentType) : existing.assignment_type,
      nextStatus,
      nextPriority,
      dueDate !== undefined ? String(dueDate) : existing.due_date,
      dueTime !== undefined ? String(dueTime) : existing.due_time,
      maxMarks === '' || maxMarks === null
        ? null
        : maxMarks !== undefined
        ? Number(maxMarks)
        : existing.max_marks,
      obtainedMarks === '' || obtainedMarks === null
        ? null
        : obtainedMarks !== undefined
        ? Number(obtainedMarks)
        : existing.obtained_marks,
      submissionUrl !== undefined ? String(submissionUrl) : existing.submission_url,
      nextSubmittedAt,
      notes !== undefined ? String(notes) : existing.notes,
      now,
      id,
    ]
  );

  res.json(await fetchAssignmentById(id));
});

app.delete('/api/assignments/:id', async (req, res) => {
  const id = Number(req.params.id);
  const existing = await queryGet('SELECT * FROM assignments WHERE id = ?', [id]);
  if (!existing) return res.status(404).json({ error: 'Assignment not found' });

  const deleteFiles = req.query.deleteFiles === 'true';
  if (deleteFiles) {
    const attached = await queryAll('SELECT * FROM subject_files WHERE assignment_id = ?', [id]);
    for (const f of attached) {
      try {
        const abs = resolveSafeFilePath(f.stored_path);
        if (fs.existsSync(abs)) fs.unlinkSync(abs);
      } catch {}
      if (isS3Configured()) {
        try {
          await s3DeleteObject(f.stored_path);
        } catch {}
      }
    }
    await runSql('DELETE FROM subject_files WHERE assignment_id = ?', [id]);
  }

  await runSql('DELETE FROM assignments WHERE id = ?', [id]);
  res.json({ ok: true });
});

app.get('/api/files', async (req, res) => {
  const semesterId = Number(req.query.semesterId || (await getSetting('active_semester', '6')));
  const subjectId = req.query.subjectId ? Number(req.query.subjectId) : null;
  const assignmentId = req.query.assignmentId ? Number(req.query.assignmentId) : null;

  let fileSql = `
    SELECT f.*, s.name as subject_name, s.code as subject_code, s.color as subject_color,
           a.title as assignment_title
    FROM subject_files f
    JOIN subjects s ON s.id = f.subject_id
    LEFT JOIN assignments a ON a.id = f.assignment_id
    WHERE f.semester_id = ?
  `;
  const fileParams = [semesterId];
  if (subjectId) {
    fileSql += ' AND f.subject_id = ?';
    fileParams.push(subjectId);
  }
  if (assignmentId) {
    fileSql += ' AND f.assignment_id = ?';
    fileParams.push(assignmentId);
  }
  fileSql += ' ORDER BY f.folder_path ASC, f.created_at DESC, f.id DESC';

  let folderSql = `
    SELECT sf.*, s.name as subject_name, s.code as subject_code, s.color as subject_color
    FROM subject_folders sf
    JOIN subjects s ON s.id = sf.subject_id
    WHERE sf.semester_id = ?
  `;
  const folderParams = [semesterId];
  if (subjectId) {
    folderSql += ' AND sf.subject_id = ?';
    folderParams.push(subjectId);
  }
  folderSql += ' ORDER BY sf.folder_path ASC';

  const [files, folders] = await Promise.all([
    queryAll(fileSql, fileParams),
    queryAll(folderSql, folderParams),
  ]);

  res.json({
    storageMode: isS3Configured() ? 's3' : isTurso ? 'turso' : 'local',
    rootPath: path.join(FILES_ROOT, `sem-${semesterId}`),
    files,
    folders,
  });
});

app.post('/api/files/folders', async (req, res) => {
  const { semesterId, subjectId, folderPath } = req.body || {};
  const semId = Number(semesterId || (await getSetting('active_semester', '6')));
  if (!subjectId || !folderPath || !String(folderPath).trim()) {
    return res.status(400).json({ error: 'subjectId and folderPath are required' });
  }
  const subject = await queryGet('SELECT * FROM subjects WHERE id = ?', [Number(subjectId)]);
  if (!subject) return res.status(404).json({ error: 'Subject not found' });

  const normalized = await ensureSubjectFoldersInDb(semId, Number(subjectId), folderPath);
  if (!normalized) return res.status(400).json({ error: 'Invalid folder path' });

  const absDir = resolveSafeFilePath(getAssignmentFolderDir(semId, subject, normalized));
  fs.mkdirSync(absDir, { recursive: true });

  res.status(201).json({ ok: true, folderPath: normalized });
});

app.delete('/api/files/folders', async (req, res) => {
  const semesterId = Number(req.query.semesterId || req.body?.semesterId || (await getSetting('active_semester', '6')));
  const subjectId = Number(req.query.subjectId || req.body?.subjectId);
  const rawFolder = req.query.folderPath ?? req.body?.folderPath;
  const recursive = String(req.query.recursive ?? req.body?.recursive ?? 'false') === 'true';

  if (!subjectId || !rawFolder) {
    return res.status(400).json({ error: 'subjectId and folderPath are required' });
  }
  const normalized = normalizeFolderPath(rawFolder);
  if (!normalized) return res.status(400).json({ error: 'Cannot delete root folder' });

  const subject = await queryGet('SELECT * FROM subjects WHERE id = ?', [subjectId]);
  if (!subject) return res.status(404).json({ error: 'Subject not found' });

  const filesInside = await queryAll(
    `SELECT * FROM subject_files
     WHERE semester_id = ? AND subject_id = ?
       AND (folder_path = ? OR folder_path LIKE ?)`,
    [semesterId, subjectId, normalized, `${normalized}/%`]
  );

  if (filesInside.length > 0 && !recursive) {
    return res.status(400).json({
      error: `Folder contains ${filesInside.length} file(s). Delete or move them first, or confirm recursive delete.`,
    });
  }

  for (const f of filesInside) {
    try {
      const abs = resolveSafeFilePath(f.stored_path);
      if (fs.existsSync(abs)) fs.unlinkSync(abs);
    } catch {}
    if (isS3Configured()) {
      try {
        await s3DeleteObject(f.stored_path);
      } catch {}
    }
  }

  await runSql(
    `DELETE FROM subject_files
     WHERE semester_id = ? AND subject_id = ? AND (folder_path = ? OR folder_path LIKE ?)`,
    [semesterId, subjectId, normalized, `${normalized}/%`]
  );
  await runSql(
    `DELETE FROM subject_folders
     WHERE semester_id = ? AND subject_id = ? AND (folder_path = ? OR folder_path LIKE ?)`,
    [semesterId, subjectId, normalized, `${normalized}/%`]
  );

  try {
    const absDir = resolveSafeFilePath(getAssignmentFolderDir(semesterId, subject, normalized));
    if (fs.existsSync(absDir)) fs.rmSync(absDir, { recursive: true, force: true });
  } catch {}

  res.json({ ok: true, deletedFiles: filesInside.length });
});

app.post('/api/files/upload', (req, res, next) => {
  uploadMiddleware.array('files', 20)(req, res, (err) => {
    if (err) {
      return res.status(400).json({ error: err.message || 'File upload error' });
    }
    next();
  });
}, async (req, res) => {
  const uploadedFiles = req.files || [];
  if (!Array.isArray(uploadedFiles) || uploadedFiles.length === 0) {
    return res.status(400).json({ error: 'No files uploaded' });
  }

  const semId = Number(req.body?.semesterId || (await getSetting('active_semester', '6')));
  const subjectId = Number(req.body?.subjectId);
  const assignmentId = req.body?.assignmentId ? Number(req.body.assignmentId) : null;
  const kind = VALID_FILE_KINDS.includes(req.body?.kind) ? req.body.kind : 'resource';
  const notes = String(req.body?.notes || '').trim();

  if (!subjectId) {
    return res.status(400).json({ error: 'subjectId is required' });
  }
  const subject = await queryGet('SELECT * FROM subjects WHERE id = ?', [subjectId]);
  if (!subject) return res.status(404).json({ error: 'Subject not found' });

  let assignment = null;
  if (assignmentId) {
    assignment = await queryGet('SELECT * FROM assignments WHERE id = ?', [assignmentId]);
    if (!assignment) return res.status(404).json({ error: 'Assignment not found' });
  }

  let folderPath = normalizeFolderPath(req.body?.folderPath || '');
  if (!folderPath && assignment) {
    folderPath = normalizeFolderPath(`Assignments/${sanitizeSegment(assignment.title, 'Assignment')}`);
  }

  if (folderPath) {
    await ensureSubjectFoldersInDb(semId, subjectId, folderPath);
  }

  const relDir = getAssignmentFolderDir(semId, subject, folderPath);
  const absDir = resolveSafeFilePath(relDir);
  fs.mkdirSync(absDir, { recursive: true });

  const created = [];
  const now = new Date().toISOString();

  for (const file of uploadedFiles) {
    // Decode latin1 -> utf8 when multer receives non-ASCII filenames from browsers
    let originalName = file.originalname || 'file';
    try {
      const decoded = Buffer.from(originalName, 'latin1').toString('utf8');
      if (decoded && !decoded.includes('\ufffd')) originalName = decoded;
    } catch {}

    const safeName = sanitizeFileName(originalName);
    const uniqueName = `${Date.now()}-${crypto.randomBytes(3).toString('hex')}-${safeName}`;
    const relPath = `${relDir}/${uniqueName}`;
    const absPath = resolveSafeFilePath(relPath);

    try {
      await fs.promises.writeFile(absPath, file.buffer);
    } catch {
      // Ephemeral/read-only local disk fallback
    }

    const useS3 = isS3Configured();
    if (useS3) {
      await s3PutObject(
        relPath,
        file.buffer,
        file.mimetype || 'application/octet-stream'
      );
    }

    const fileId = await withTransaction(async (tx) => {
      const info = await runSql(
        `INSERT INTO subject_files
         (semester_id, subject_id, assignment_id, folder_path, original_name, stored_path, mime_type, size_bytes, kind, notes, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          semId,
          subjectId,
          assignmentId,
          folderPath,
          safeName,
          relPath,
          file.mimetype || 'application/octet-stream',
          file.size || file.buffer.length,
          kind,
          notes,
          now,
        ],
        tx
      );
      const fid = info.lastInsertRowid;
      if (!useS3) {
        const buf = file.buffer || Buffer.alloc(0);
        if (buf.length === 0) {
          await runSql(
            'INSERT INTO subject_file_chunks (file_id, chunk_index, data) VALUES (?, 0, ?)',
            [fid, new Uint8Array(0)],
            tx
          );
        } else {
          let idx = 0;
          for (let offset = 0; offset < buf.length; offset += CHUNK_SIZE_BYTES) {
            const slice = new Uint8Array(buf.subarray(offset, offset + CHUNK_SIZE_BYTES));
            await runSql(
              'INSERT INTO subject_file_chunks (file_id, chunk_index, data) VALUES (?, ?, ?)',
              [fid, idx++, slice],
              tx
            );
          }
        }
      }
      return fid;
    });

    const row = await queryGet(
      `SELECT f.*, s.name as subject_name, s.code as subject_code, s.color as subject_color,
              a.title as assignment_title
       FROM subject_files f
       JOIN subjects s ON s.id = f.subject_id
       LEFT JOIN assignments a ON a.id = f.assignment_id
       WHERE f.id = ?`,
      [fileId]
    );
    created.push(row);
  }

  res.status(201).json({ ok: true, files: created });
});

app.get('/api/files/:id/content', async (req, res) => {
  const id = Number(req.params.id);
  const file = await queryGet('SELECT * FROM subject_files WHERE id = ?', [id]);
  if (!file) return res.status(404).json({ error: 'File not found' });

  const download = req.query.download === '1' || req.query.download === 'true';
  res.setHeader('Content-Type', file.mime_type || 'application/octet-stream');
  res.setHeader(
    'Content-Disposition',
    `${download ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(file.original_name)}`
  );

  const absPath = resolveSafeFilePath(file.stored_path);
  if (fs.existsSync(absPath)) {
    const stat = fs.statSync(absPath);
    res.setHeader('Content-Length', String(stat.size));
    fs.createReadStream(absPath).pipe(res);
    return;
  }

  // Fallback to persistent S3/R2 or Turso/SQLite blob chunks (survives Render restarts/redeploys)
  let assembled = null;
  if (isS3Configured()) {
    try {
      assembled = await s3GetObject(file.stored_path);
    } catch {
      assembled = null;
    }
  }

  if (!assembled) {
    const chunks = await queryAll(
      'SELECT data FROM subject_file_chunks WHERE file_id = ? ORDER BY chunk_index ASC',
      [id]
    );
    if (chunks && chunks.length > 0) {
      assembled = Buffer.concat(chunks.map((c) => Buffer.from(c.data)));
    }
  }

  if (!assembled) {
    return res.status(404).json({ error: 'File data not found' });
  }
  try {
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    fs.writeFileSync(absPath, assembled);
  } catch {
    // Ignore local cache write failures
  }

  res.setHeader('Content-Length', String(assembled.length));
  res.send(assembled);
});

app.patch('/api/files/:id', async (req, res) => {
  const id = Number(req.params.id);
  const existing = await queryGet('SELECT * FROM subject_files WHERE id = ?', [id]);
  if (!existing) return res.status(404).json({ error: 'File not found' });

  const subject = await queryGet('SELECT * FROM subjects WHERE id = ?', [existing.subject_id]);
  const { originalName, folderPath, assignmentId, kind, notes } = req.body || {};

  const nextName =
    originalName !== undefined ? sanitizeFileName(originalName) : existing.original_name;
  const nextFolder =
    folderPath !== undefined ? normalizeFolderPath(folderPath) : existing.folder_path;
  const nextAssignmentId =
    assignmentId !== undefined ? (assignmentId ? Number(assignmentId) : null) : existing.assignment_id;
  const nextKind = kind !== undefined && VALID_FILE_KINDS.includes(kind) ? kind : existing.kind;
  const nextNotes = notes !== undefined ? String(notes) : existing.notes;

  let nextStoredPath = existing.stored_path;
  if (!isS3Configured() && nextFolder !== existing.folder_path && subject) {
    if (nextFolder) {
      await ensureSubjectFoldersInDb(existing.semester_id, existing.subject_id, nextFolder);
    }
    const newRelDir = getAssignmentFolderDir(existing.semester_id, subject, nextFolder);
    const newAbsDir = resolveSafeFilePath(newRelDir);
    fs.mkdirSync(newAbsDir, { recursive: true });
    const baseDiskName = path.basename(existing.stored_path);
    nextStoredPath = `${newRelDir}/${baseDiskName}`;
    const oldAbs = resolveSafeFilePath(existing.stored_path);
    const newAbs = resolveSafeFilePath(nextStoredPath);
    if (fs.existsSync(oldAbs) && oldAbs !== newAbs) {
      fs.renameSync(oldAbs, newAbs);
    }
  } else if (nextFolder) {
    await ensureSubjectFoldersInDb(existing.semester_id, existing.subject_id, nextFolder);
  }

  await runSql(
    `UPDATE subject_files
     SET original_name = ?, folder_path = ?, stored_path = ?, assignment_id = ?, kind = ?, notes = ?
     WHERE id = ?`,
    [nextName, nextFolder, nextStoredPath, nextAssignmentId, nextKind, nextNotes, id]
  );

  res.json(
    await queryGet(
      `SELECT f.*, s.name as subject_name, s.code as subject_code, s.color as subject_color,
              a.title as assignment_title
       FROM subject_files f
       JOIN subjects s ON s.id = f.subject_id
       LEFT JOIN assignments a ON a.id = f.assignment_id
       WHERE f.id = ?`,
      [id]
    )
  );
});

app.delete('/api/files/:id', async (req, res) => {
  const id = Number(req.params.id);
  const existing = await queryGet('SELECT * FROM subject_files WHERE id = ?', [id]);
  if (!existing) return res.status(404).json({ error: 'File not found' });

  try {
    const absPath = resolveSafeFilePath(existing.stored_path);
    if (fs.existsSync(absPath)) fs.unlinkSync(absPath);
  } catch {}
  if (isS3Configured()) {
    try {
      await s3DeleteObject(existing.stored_path);
    } catch {}
  }

  await runSql('DELETE FROM subject_files WHERE id = ?', [id]);
  res.json({ ok: true });
});

// ---------------- EXPORT / IMPORT BACKUP ----------------
app.get('/api/export', async (_req, res) => {
  const [
    settings,
    semesters,
    subjects,
    timetable_slots,
    attendance_logs,
    todos,
    habits,
    habit_logs,
    goals,
    goal_milestones,
    transactions,
    exams,
    sleep_logs,
    assignments,
    subject_folders,
    subject_files,
    rawChunks,
  ] = await Promise.all([
    readSettingsObject(),
    queryAll('SELECT * FROM semesters ORDER BY id ASC'),
    queryAll('SELECT * FROM subjects ORDER BY id ASC'),
    queryAll('SELECT * FROM timetable_slots ORDER BY id ASC'),
    queryAll('SELECT * FROM attendance_logs ORDER BY id ASC'),
    queryAll('SELECT * FROM todos ORDER BY id ASC'),
    queryAll('SELECT * FROM habits ORDER BY id ASC'),
    queryAll('SELECT * FROM habit_logs ORDER BY id ASC'),
    queryAll('SELECT * FROM goals ORDER BY id ASC'),
    queryAll('SELECT * FROM goal_milestones ORDER BY id ASC'),
    queryAll('SELECT * FROM transactions ORDER BY id ASC'),
    queryAll('SELECT * FROM exams ORDER BY id ASC'),
    queryAll('SELECT * FROM sleep_logs ORDER BY id ASC'),
    queryAll('SELECT * FROM assignments ORDER BY id ASC'),
    queryAll('SELECT * FROM subject_folders ORDER BY id ASC'),
    queryAll('SELECT * FROM subject_files ORDER BY id ASC'),
    queryAll('SELECT id, file_id, chunk_index, data FROM subject_file_chunks ORDER BY file_id ASC, chunk_index ASC'),
  ]);

  const subject_file_chunks = rawChunks.map((c) => ({
    id: c.id,
    file_id: c.file_id,
    chunk_index: c.chunk_index,
    data_b64: Buffer.from(c.data).toString('base64'),
  }));

  res.json({
    exportedAt: new Date().toISOString(),
    version: 1,
    settings,
    semesters,
    subjects,
    timetable_slots,
    attendance_logs,
    todos,
    habits,
    habit_logs,
    goals,
    goal_milestones,
    transactions,
    exams,
    sleep_logs,
    assignments,
    subject_folders,
    subject_files,
    subject_file_chunks,
  });
});

app.post('/api/import', async (req, res) => {
  const data = req.body;
  if (!data || typeof data !== 'object' || !Array.isArray(data.semesters)) {
    return res.status(400).json({ error: 'Invalid backup file' });
  }

  await withTransaction(async (tx) => {
    for (const tbl of [
      'subject_file_chunks',
      'subject_files',
      'subject_folders',
      'assignments',
      'goal_milestones',
      'goals',
      'habit_logs',
      'habits',
      'todos',
      'attendance_logs',
      'timetable_slots',
      'exams',
      'subjects',
      'semesters',
      'transactions',
      'sleep_logs',
    ]) {
      await runSql(`DELETE FROM ${tbl}`, [], tx);
    }

    for (const r of data.semesters || []) {
      await runSql(
        'INSERT INTO semesters (id, name, status, start_date, end_date, sgpa, credits, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        [r.id, r.name, r.status, r.start_date || '', r.end_date || '', r.sgpa ?? null, r.credits ?? null, r.notes || ''],
        tx
      );
    }
    for (const r of data.subjects || []) {
      await runSql(
        'INSERT INTO subjects (id, semester_id, code, name, instructor, color, target_pct, credits, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [r.id, r.semester_id, r.code || '', r.name, r.instructor || '', r.color || '#6366f1', r.target_pct ?? 75, r.credits ?? 4, r.created_at || new Date().toISOString()],
        tx
      );
    }
    for (const r of data.timetable_slots || []) {
      await runSql(
        'INSERT INTO timetable_slots (id, semester_id, subject_id, day_of_week, start_time, end_time, slot_type, room) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        [r.id, r.semester_id, r.subject_id, r.day_of_week, r.start_time, r.end_time, r.slot_type || 'Lecture', r.room || ''],
        tx
      );
    }
    for (const r of data.attendance_logs || []) {
      await runSql(
        'INSERT INTO attendance_logs (id, semester_id, subject_id, slot_id, date, start_time, end_time, slot_type, room, status, is_extra, note, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [r.id, r.semester_id, r.subject_id, r.slot_id ?? null, r.date, r.start_time || '', r.end_time || '', r.slot_type || 'Lecture', r.room || '', r.status, r.is_extra || 0, r.note || '', r.updated_at || new Date().toISOString()],
        tx
      );
    }
    for (const r of data.todos || []) {
      await runSql(
        'INSERT INTO todos (id, title, notes, due_date, due_time, priority, category, semester_id, subject_id, completed, completed_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [r.id, r.title, r.notes || '', r.due_date || '', r.due_time || '', r.priority || 'medium', r.category || 'College', r.semester_id ?? null, r.subject_id ?? null, r.completed || 0, r.completed_at || '', r.created_at || new Date().toISOString()],
        tx
      );
    }
    for (const r of data.habits || []) {
      await runSql(
        'INSERT INTO habits (id, title, color, target_per_week, created_at) VALUES (?, ?, ?, ?, ?)',
        [r.id, r.title, r.color || '#6366f1', r.target_per_week ?? 7, r.created_at || new Date().toISOString()],
        tx
      );
    }
    for (const r of data.habit_logs || []) {
      await runSql('INSERT INTO habit_logs (id, habit_id, date) VALUES (?, ?, ?)', [r.id, r.habit_id, r.date], tx);
    }
    for (const r of data.goals || []) {
      await runSql(
        'INSERT INTO goals (id, title, description, horizon, category, semester_id, target_date, progress, status, pinned, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [r.id, r.title, r.description || '', r.horizon || 'short', r.category || 'Academic', r.semester_id ?? null, r.target_date || '', r.progress || 0, r.status || 'active', r.pinned || 0, r.created_at || new Date().toISOString()],
        tx
      );
    }
    for (const r of data.goal_milestones || []) {
      await runSql(
        'INSERT INTO goal_milestones (id, goal_id, title, completed, sort_order) VALUES (?, ?, ?, ?, ?)',
        [r.id, r.goal_id, r.title, r.completed || 0, r.sort_order || 0],
        tx
      );
    }
    for (const r of data.transactions || []) {
      await runSql(
        'INSERT INTO transactions (id, type, amount, category, title, payment_mode, date, notes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [r.id, r.type || 'expense', r.amount, r.category, r.title, r.payment_mode || 'UPI', r.date, r.notes || '', r.created_at || new Date().toISOString()],
        tx
      );
    }
    for (const r of data.exams || []) {
      await runSql(
        'INSERT INTO exams (id, semester_id, subject_id, exam_type, title, date, start_time, end_time, room, max_marks, obtained_marks, replace_mode, notes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [r.id, r.semester_id, r.subject_id, r.exam_type || 'CCE1', r.title || '', r.date, r.start_time, r.end_time, r.room || '', r.max_marks ?? 30, r.obtained_marks ?? null, r.replace_mode || 'overlap', r.notes || '', r.created_at || new Date().toISOString()],
        tx
      );
    }
    for (const r of data.sleep_logs || []) {
      await runSql(
        'INSERT INTO sleep_logs (id, sleep_at, wake_at, duration_mins, wake_date, source, quality, notes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [r.id, r.sleep_at, r.wake_at || '', r.duration_mins || 0, r.wake_date || '', r.source || 'manual', r.quality ?? null, r.notes || '', r.created_at || new Date().toISOString()],
        tx
      );
    }
    for (const r of data.assignments || []) {
      await runSql(
        `INSERT INTO assignments (id, semester_id, subject_id, title, description, assignment_type, status, priority, due_date, due_time, max_marks, obtained_marks, submission_url, submitted_at, notes, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          r.id,
          r.semester_id,
          r.subject_id,
          r.title,
          r.description || '',
          r.assignment_type || 'Assignment',
          r.status || 'pending',
          r.priority || 'medium',
          r.due_date || '',
          r.due_time || '',
          r.max_marks ?? null,
          r.obtained_marks ?? null,
          r.submission_url || '',
          r.submitted_at || '',
          r.notes || '',
          r.created_at || new Date().toISOString(),
          r.updated_at || new Date().toISOString(),
        ],
        tx
      );
    }
    for (const r of data.subject_folders || []) {
      await runSql(
        'INSERT INTO subject_folders (id, semester_id, subject_id, folder_path, created_at) VALUES (?, ?, ?, ?, ?)',
        [r.id, r.semester_id, r.subject_id, r.folder_path, r.created_at || new Date().toISOString()],
        tx
      );
    }
    for (const r of data.subject_files || []) {
      await runSql(
        `INSERT INTO subject_files (id, semester_id, subject_id, assignment_id, folder_path, original_name, stored_path, mime_type, size_bytes, kind, notes, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          r.id,
          r.semester_id,
          r.subject_id,
          r.assignment_id ?? null,
          r.folder_path || '',
          r.original_name,
          r.stored_path,
          r.mime_type || 'application/octet-stream',
          r.size_bytes || 0,
          r.kind || 'resource',
          r.notes || '',
          r.created_at || new Date().toISOString(),
        ],
        tx
      );
    }
    for (const c of data.subject_file_chunks || []) {
      const buf = c.data_b64 ? Buffer.from(c.data_b64, 'base64') : Buffer.alloc(0);
      await runSql(
        'INSERT INTO subject_file_chunks (id, file_id, chunk_index, data) VALUES (?, ?, ?, ?)',
        [c.id, c.file_id, c.chunk_index, new Uint8Array(buf)],
        tx
      );
    }
  });

  if (data.settings) {
    const s = data.settings;
    if (s.userName) await setSetting('user_name', s.userName);
    if (s.activeSemester) await setSetting('active_semester', s.activeSemester);
    if (s.totalSemesters) await setSetting('total_semesters', s.totalSemesters);
    if (s.defaultAttendanceTarget) await setSetting('default_attendance_target', s.defaultAttendanceTarget);
    if (s.monthlyBudget !== undefined) await setSetting('monthly_budget', s.monthlyBudget);
    if (s.categoryBudgets) await setSetting('category_budgets', JSON.stringify(s.categoryBudgets));
    if (s.priorCgpa !== undefined && s.priorCgpa !== null) await setSetting('prior_cgpa', s.priorCgpa);
    if (s.priorCgpaSems !== undefined) await setSetting('prior_cgpa_sems', s.priorCgpaSems);
  }

  res.json({ ok: true });
});

// Clean JSON error handler for /api routes
app.use('/api', (err, _req, res, _next) => {
  console.error('API Error:', err);
  res.status(500).json({ error: err?.message || 'Internal server error' });
});

// ---------------- PRODUCTION STATIC SERVING ----------------
const distDir = path.resolve(process.cwd(), 'dist');
if (fs.existsSync(distDir)) {
  app.use(express.static(distDir));
  app.get('/{*splat}', (_req, res) => {
    res.sendFile(path.join(distDir, 'index.html'));
  });
}

app.listen(PORT, () => {
  console.log(`DayOS server running on http://localhost:${PORT} (db: ${isTurso ? 'turso' : 'sqlite'})`);
});
