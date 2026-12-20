import express from 'express';
import cookieParser from 'cookie-parser';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  isTurso,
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

await initSchema();

const app = express();
const PORT = Number(process.env.PORT || 3001);

app.use(express.json({ limit: '5mb' }));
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
  ]);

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
  });
});

app.post('/api/import', async (req, res) => {
  const data = req.body;
  if (!data || typeof data !== 'object' || !Array.isArray(data.semesters)) {
    return res.status(400).json({ error: 'Invalid backup file' });
  }

  await withTransaction(async (tx) => {
    for (const tbl of [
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
