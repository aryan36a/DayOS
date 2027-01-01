import express from 'express';
import cookieParser from 'cookie-parser';
import multer from 'multer';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { buildExpenseWorkbookBuffer } from './expense-report.mjs';
import {
  isTurso,
  FILES_ROOT,
  initSchema,
  closeDb,
  queryAll,
  queryGet,
  runSql,
  execSql,
  withTransaction,
  getSetting,
  setSetting,
  getUserSetting,
  getUserSettingsMap,
  setUserSetting,
  seedUserDefaults,
  DEFAULT_CATEGORY_BUDGETS,
} from './db.mjs';
import {
  isAuthDisabled,
  hasAnyUsers,
  hashPassword,
  verifyPasswordHash,
  createSessionToken,
  verifySessionAndLoadUser,
  setSessionCookie,
  clearSessionCookie,
  createAdminViewToken,
  setAdminViewCookie,
  clearAdminViewCookie,
  resolveRequestAuth,
  requireAuth,
  requireAdmin,
  invalidateUserAuthCache,
  invalidateUsersExistCache,
  normalizeUsername,
  isValidUsername,
  getClientIp,
  checkRateLimit,
  recordRateLimitHit,
  clearRateLimitKey,
} from './auth.mjs';
import { computeAttendanceStats, recalcGoalProgress } from './stats.mjs';
import { isS3Configured, s3PutObject, s3GetObject, s3DeleteObject } from './s3.mjs';
import { createClassroomRouter } from './classroom.mjs';
import { createColabRouter } from './colab.mjs';
import { createSpotifyRouter } from './spotify.mjs';
import { safeUrl } from './classroom-data.mjs';
import {
  flushUsageTracker,
  usageTrackingMiddleware,
  collectClientUsage,
  recordServerAuthOrWebhookEvent,
  buildPlatformAnalytics,
  buildUserDetailedAnalytics,
} from './usage.mjs';

await initSchema();

const app = express();
const PORT = Number(process.env.PORT || 3001);

app.set('trust proxy', 1);
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});
app.use(express.json({ limit: '50mb' }));
app.use(cookieParser());

let colabRouter = null;

// Health check for deployment platforms & uptime pings
app.get('/api/health', (_req, res) => {
  void colabRouter?.sweepOfflineRuntimes?.().catch(() => {});
  res.json({
    ok: true,
    db: isTurso ? 'turso' : 'sqlite',
    time: new Date().toISOString(),
  });
});

// ---------------- AUTH (MULTI-USER + ADMIN APPROVAL) ----------------
async function buildAuthStatus(req, res = null) {
  const auth = await resolveRequestAuth(req, res);
  let pendingApprovalsCount = 0;
  if (auth.actor?.role === 'admin') {
    const row = await queryGet("SELECT COUNT(*) as c FROM users WHERE status = 'pending'");
    pendingApprovalsCount = row?.c || 0;
  }

  return {
    authenticated: Boolean(auth.actor && auth.user),
    setupRequired: auth.setupRequired,
    authDisabled: isAuthDisabled(),
    user: auth.user,
    actor: auth.actor,
    impersonating: auth.impersonating,
    pendingApprovalsCount,
  };
}

app.get('/api/auth/status', async (req, res) => {
  res.json(await buildAuthStatus(req, res));
});

app.get('/api/bootstrap', async (req, res) => {
  const auth = await buildAuthStatus(req, res);
  if (!auth.authenticated || !auth.user) {
    return res.json({ auth, settings: null, semesters: null });
  }
  const userId = auth.user.id;
  const [settingsMap, semesters] = await Promise.all([
    getUserSettingsMap(userId),
    buildSemestersPayload(userId),
  ]);
  const settings = buildSettingsFromMap(settingsMap);
  res.json({ auth, settings, semesters });
});

app.post('/api/auth/setup', async (req, res) => {
  if (await hasAnyUsers()) {
    return res.status(400).json({ error: 'Admin account is already configured. Please sign in.' });
  }
  const { username: rawUsername, displayName, passcode } = req.body || {};
  const cleanName = String(displayName || '').trim() || 'Admin';
  const username = normalizeUsername(rawUsername || cleanName.replace(/[^a-z0-9._-]/gi, '') || 'admin');

  if (!isValidUsername(username)) {
    return res.status(400).json({
      error: 'Username must be 3–32 characters (letters, numbers, ., _, -).',
    });
  }
  if (!passcode || String(passcode).trim().length < 6) {
    return res.status(400).json({ error: 'Admin password must be at least 6 characters.' });
  }

  const { hash, salt } = hashPassword(String(passcode).trim());
  const now = new Date().toISOString();
  const info = await runSql(
    `INSERT INTO users (username, display_name, password_hash, password_salt, role, status, token_version, created_at, approved_at, last_login_at)
     VALUES (?, ?, ?, ?, 'admin', 'approved', 1, ?, ?, ?)`,
    [username, cleanName, hash, salt, now, now, now]
  );
  const userId = info.lastInsertRowid;
  await seedUserDefaults(userId, cleanName);

  const user = await queryGet('SELECT * FROM users WHERE id = ?', [userId]);
  const { token, maxAgeMs } = await createSessionToken(user, true);
  setSessionCookie(res, token, maxAgeMs);
  res.status(201).json({
    ok: true,
    user: {
      id: user.id,
      username: user.username,
      displayName: user.display_name,
      role: user.role,
      status: user.status,
    },
  });
});

app.post('/api/auth/register', async (req, res) => {
  if (!(await hasAnyUsers())) {
    return res.status(400).json({ error: 'Initial admin setup required first', setupRequired: true });
  }

  const ip = getClientIp(req);
  const { username: rawUsername, displayName, password } = req.body || {};
  const username = normalizeUsername(rawUsername);
  const rateKey = `reg:${ip}`;
  const limit = checkRateLimit(rateKey, ip);
  if (limit.limited) {
    return res.status(429).json({
      error: `Too many requests. Please try again in ${limit.retryAfterSec}s.`,
    });
  }

  if (!isValidUsername(username)) {
    recordRateLimitHit(rateKey, ip);
    return res.status(400).json({
      error: 'Username must be 3–32 characters (lowercase letters, numbers, ., _, -).',
    });
  }
  const cleanDisplay = String(displayName || '').trim();
  if (cleanDisplay.length < 2 || cleanDisplay.length > 60) {
    recordRateLimitHit(rateKey, ip);
    return res.status(400).json({ error: 'Display name must be 2–60 characters.' });
  }
  if (!password || String(password).length < 8) {
    recordRateLimitHit(rateKey, ip);
    return res.status(400).json({ error: 'Password must be at least 8 characters.' });
  }

  const existing = await queryGet('SELECT id FROM users WHERE username = ?', [username]);
  if (existing) {
    recordRateLimitHit(rateKey, ip);
    return res.status(409).json({ error: 'That username is already taken.' });
  }

  const { hash, salt } = hashPassword(String(password));
  const now = new Date().toISOString();
  await runSql(
    `INSERT INTO users (username, display_name, password_hash, password_salt, role, status, token_version, created_at)
     VALUES (?, ?, ?, ?, 'user', 'pending', 1, ?)`,
    [username, cleanDisplay, hash, salt, now]
  );

  recordRateLimitHit(rateKey, ip);
  res.status(201).json({
    ok: true,
    status: 'pending',
    message: 'Account request submitted. You can sign in once the admin approves your account.',
  });
});

app.post('/api/auth/login', async (req, res) => {
  if (!(await hasAnyUsers())) {
    return res.status(400).json({ error: 'Setup required', setupRequired: true });
  }

  const ip = getClientIp(req);
  const { username: rawUsername, passcode, password, remember = true } = req.body || {};
  const secretInput = String(password ?? passcode ?? '').trim();
  const username = normalizeUsername(rawUsername);
  const rateKey = `login:${ip}:${username || '_'}`;
  const limit = checkRateLimit(rateKey, ip);
  if (limit.limited) {
    return res.status(429).json({
      error: `Too many failed login attempts. Try again in ${limit.retryAfterSec}s.`,
    });
  }

  if (!username || !secretInput) {
    recordRateLimitHit(rateKey, ip);
    return res.status(400).json({ error: 'Username and password are required.' });
  }

  const user = await queryGet('SELECT * FROM users WHERE username = ?', [username]);
  const validPass = user && verifyPasswordHash(secretInput, user.password_hash, user.password_salt);
  if (!validPass) {
    recordRateLimitHit(rateKey, ip);
    return res.status(401).json({ error: 'Invalid username or password.' });
  }

  if (user.status === 'pending') {
    return res.status(403).json({
      error: 'Your account is pending admin approval.',
      accountStatus: 'pending',
    });
  }
  if (user.status === 'rejected') {
    return res.status(403).json({
      error: 'Your account request was declined by the admin.',
      accountStatus: 'rejected',
    });
  }
  if (user.status === 'suspended') {
    return res.status(403).json({
      error: 'Your account has been suspended by the admin.',
      accountStatus: 'suspended',
    });
  }

  clearRateLimitKey(rateKey);
  await seedUserDefaults(user.id, user.display_name);
  await runSql('UPDATE users SET last_login_at = ? WHERE id = ?', [
    new Date().toISOString(),
    user.id,
  ]);

  const { token, maxAgeMs } = await createSessionToken(user, Boolean(remember));
  clearAdminViewCookie(res);
  setSessionCookie(res, token, maxAgeMs);
  recordServerAuthOrWebhookEvent({
    userId: user.id,
    eventType: 'auth',
    action: 'auth_login',
    route: '/api/auth/login',
    method: 'POST',
    statusCode: 200,
    ipAddress: ip,
    userAgent: req.headers['user-agent'] || '',
  });
  res.json({
    ok: true,
    user: {
      id: user.id,
      username: user.username,
      displayName: user.display_name,
      role: user.role,
      status: user.status,
    },
  });
});

app.post('/api/auth/logout', (_req, res) => {
  clearSessionCookie(res);
  clearAdminViewCookie(res);
  res.json({ ok: true });
});

app.post('/api/auth/logout-all', requireAuth, async (req, res) => {
  if (req.isImpersonating) {
    return res.status(403).json({
      error: 'Cannot revoke sessions while viewing another user profile anonymously.',
    });
  }
  await runSql('UPDATE users SET token_version = token_version + 1 WHERE id = ?', [req.user.id]);
  invalidateUserAuthCache(req.user.id);
  clearSessionCookie(res);
  clearAdminViewCookie(res);
  recordServerAuthOrWebhookEvent({
    userId: req.user.id,
    eventType: 'auth',
    action: 'auth_logout_all',
    route: '/api/auth/logout-all',
    method: 'POST',
    statusCode: 200,
    ipAddress: getClientIp(req),
    userAgent: req.headers['user-agent'] || '',
  });
  res.json({ ok: true });
});

app.post('/api/auth/change-passcode', requireAuth, async (req, res) => {
  if (req.isImpersonating) {
    return res.status(403).json({
      error: 'Cannot change password while viewing another user profile anonymously. Use Admin Console to reset passwords.',
    });
  }
  const { currentPasscode, newPasscode } = req.body || {};
  const user = await queryGet('SELECT * FROM users WHERE id = ?', [req.user.id]);
  if (!user) return res.status(404).json({ error: 'User not found' });

  if (!verifyPasswordHash(String(currentPasscode || '').trim(), user.password_hash, user.password_salt)) {
    return res.status(401).json({ error: 'Current password is incorrect' });
  }
  const cleanNew = String(newPasscode || '').trim();
  if (cleanNew.length < 6) {
    return res.status(400).json({ error: 'New password must be at least 6 characters' });
  }

  const { hash, salt } = hashPassword(cleanNew);
  await runSql(
    'UPDATE users SET password_hash = ?, password_salt = ?, token_version = token_version + 1 WHERE id = ?',
    [hash, salt, user.id]
  );
  invalidateUserAuthCache(user.id);

  const updated = await queryGet('SELECT * FROM users WHERE id = ?', [user.id]);
  const { token, maxAgeMs } = await createSessionToken(updated, true);
  setSessionCookie(res, token, maxAgeMs);
  res.json({ ok: true });
});

// ---------------- PHONE SLEEP WEBHOOK (Token-authenticated per user) ----------------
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

async function resolveSleepWebhookUserId(req) {
  const provided = String(
    req.body?.token || req.query?.token || req.headers['x-sleep-token'] || ''
  ).trim();
  if (!provided) return null;

  const rows = await queryAll(
    "SELECT user_id, value FROM user_settings WHERE key = 'sleep_webhook_token'"
  );
  const b = Buffer.from(provided);
  for (const r of rows) {
    const a = Buffer.from(String(r.value || ''));
    if (a.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b)) {
      const user = await queryGet("SELECT id, status FROM users WHERE id = ? AND status = 'approved'", [
        r.user_id,
      ]);
      if (user) return user.id;
    }
  }
  return null;
}

app.post('/api/sleep/webhook', async (req, res) => {
  const userId = await resolveSleepWebhookUserId(req);
  if (!userId) {
    return res.status(401).json({ error: 'Invalid sleep webhook token' });
  }
  const event = String(req.body?.event || 'sleep_ping').toLowerCase().trim();
  const source = String(req.body?.source || 'macrodroid').trim();
  const now = new Date();
  const nowIso = now.toISOString();
  const todayLocal = toLocalDateStr(now);

  if (event === 'sleep' || event === 'sleep_ping' || event === 'wake') {
    recordServerAuthOrWebhookEvent({
      userId,
      eventType: 'webhook',
      action: 'sleep_webhook_triggered',
      route: '/api/sleep/webhook',
      method: 'POST',
      statusCode: 200,
      ipAddress: getClientIp(req),
      userAgent: req.headers['user-agent'] || '',
      meta: { event, source },
    });
  }

  const openSession = await queryGet(
    "SELECT * FROM sleep_logs WHERE user_id = ? AND wake_at = '' ORDER BY id DESC LIMIT 1",
    [userId]
  );

  if (event === 'sleep' || event === 'sleep_ping') {
    if (openSession) {
      const hoursOpen = (now.getTime() - new Date(openSession.sleep_at).getTime()) / 3600000;
      if (hoursOpen <= 12) {
        await runSql('UPDATE sleep_logs SET sleep_at = ?, source = ? WHERE id = ? AND user_id = ?', [
          nowIso,
          source,
          openSession.id,
          userId,
        ]);
        return res.json({ ok: true, action: 'updated_bedtime', id: openSession.id, sleepAt: nowIso });
      }
    }
    const info = await runSql(
      "INSERT INTO sleep_logs (user_id, sleep_at, wake_at, duration_mins, wake_date, source, notes, created_at) VALUES (?, ?, '', 0, '', ?, ?, ?)",
      [userId, nowIso, source, String(req.body?.notes || ''), nowIso]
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
        'UPDATE sleep_logs SET wake_at = ?, duration_mins = ?, wake_date = ?, source = ? WHERE id = ? AND user_id = ?',
        [nowIso, durMins, todayLocal, source, openSession.id, userId]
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
      "SELECT id FROM sleep_logs WHERE user_id = ? AND wake_date = ? AND wake_at != '' LIMIT 1",
      [userId, todayLocal]
    );
    if (alreadyToday) {
      return res.json({ ok: true, action: 'ignored_duplicate_wake', id: alreadyToday.id });
    }

    const info = await runSql(
      'INSERT INTO sleep_logs (user_id, sleep_at, wake_at, duration_mins, wake_date, source, notes, created_at) VALUES (?, ?, ?, 0, ?, ?, ?, ?)',
      [userId, nowIso, nowIso, todayLocal, source, 'Wake logged (no night sleep ping)', nowIso]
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

// Anonymous Admin Impersonation Guard (read-only enforcement + OAuth account-link safety)
app.use('/api', (req, res, next) => {
  if (!req.isImpersonating) return next();
  const pathOnly = String(req.originalUrl || req.url || '').split('?')[0];
  if (
    pathOnly.startsWith('/api/admin') ||
    pathOnly === '/api/auth/logout' ||
    pathOnly === '/api/usage/collect'
  ) {
    return next();
  }
  if (
    pathOnly === '/api/integrations/classroom/connect' ||
    pathOnly === '/api/integrations/classroom/callback' ||
    pathOnly === '/api/integrations/classroom/disconnect'
  ) {
    return res.status(403).json({
      error: 'Google Classroom account linking is disabled during anonymous profile access.',
    });
  }
  if (pathOnly.startsWith('/api/integrations/colab') && pathOnly !== '/api/integrations/colab/status') {
    return res.status(403).json({
      error: 'Google Colab access and account linking are disabled during anonymous profile access.',
    });
  }
  if (pathOnly.startsWith('/api/integrations/spotify') && pathOnly !== '/api/integrations/spotify/status') {
    return res.status(403).json({
      error: 'Spotify playback and account linking are disabled during anonymous profile access.',
    });
  }
  if (req.impersonating?.readOnly && req.method !== 'GET' && req.method !== 'HEAD') {
    return res.status(403).json({
      error: 'Anonymous view is read-only. Enable Edit Mode in the admin bar to make changes.',
      readOnlyBlocked: true,
    });
  }
  next();
});

colabRouter = createColabRouter();
app.use('/api', usageTrackingMiddleware);
app.use('/api', (req, _res, next) => {
  if (req.user && !req.isImpersonating) {
    colabRouter.touchPresence(req.user.id);
  }
  next();
});
app.use('/api/integrations/classroom', createClassroomRouter());
app.use('/api/integrations/colab', colabRouter);
app.use('/api/integrations/spotify', createSpotifyRouter());

// ---------------- CLIENT USAGE TRACKING ----------------
app.post(
  '/api/usage/collect',
  express.text({ type: 'text/plain', limit: '256kb' }),
  async (req, res) => {
    if (req.isImpersonating) {
      return res.json({ ok: true, ignored: true });
    }
    let body = req.body;
    if (typeof body === 'string') {
      try {
        body = JSON.parse(body);
      } catch {
        body = {};
      }
    }
    await collectClientUsage({
      userId: req.user.id,
      body,
      userAgent: req.headers['user-agent'] || '',
      ipAddress: getClientIp(req),
    });
    res.json({ ok: true });
  }
);

// ---------------- ADMIN ANONYMOUS PROFILE ACCESS ----------------
app.post('/api/admin/impersonate', requireAdmin, async (req, res) => {
  const actorId = req.actorUser?.id ?? req.user.id;
  const targetId = Number(req.body?.userId);
  const readOnly = req.body?.readOnly !== false;

  if (!targetId || targetId === actorId) {
    clearAdminViewCookie(res);
    return res.json({ ok: true, impersonating: null });
  }

  const target = await queryGet(
    'SELECT id, username, display_name, role, status FROM users WHERE id = ?',
    [targetId]
  );
  if (!target) {
    return res.status(404).json({ error: 'Target user not found' });
  }

  const token = await createAdminViewToken(actorId, target.id, readOnly);
  setAdminViewCookie(res, token);
  res.json({
    ok: true,
    impersonating: {
      active: true,
      readOnly,
      startedAt: new Date().toISOString(),
      targetUser: {
        id: target.id,
        username: target.username,
        displayName: target.display_name,
        role: target.role,
        status: target.status,
      },
    },
  });
});

app.patch('/api/admin/impersonate', requireAdmin, async (req, res) => {
  const actorId = req.actorUser?.id ?? req.user.id;
  if (!req.isImpersonating || !req.impersonating?.targetUser?.id) {
    return res.status(400).json({ error: 'Not currently accessing another profile' });
  }
  const readOnly = req.body?.readOnly !== false;
  const target = req.impersonating.targetUser;
  const token = await createAdminViewToken(actorId, target.id, readOnly);
  setAdminViewCookie(res, token);
  res.json({
    ok: true,
    impersonating: {
      ...req.impersonating,
      readOnly,
    },
  });
});

app.post('/api/admin/impersonate/stop', requireAdmin, (_req, res) => {
  clearAdminViewCookie(res);
  res.json({ ok: true, impersonating: null });
});

// ---------------- ADMIN USAGE ANALYTICS ----------------
app.get('/api/admin/analytics/overview', requireAdmin, async (req, res) => {
  const days = req.query.days ? Number(req.query.days) : 30;
  res.json(await buildPlatformAnalytics(days));
});

app.get('/api/admin/analytics/users/:id', requireAdmin, async (req, res) => {
  const days = req.query.days ? Number(req.query.days) : 30;
  const data = await buildUserDetailedAnalytics(Number(req.params.id), days);
  if (!data) return res.status(404).json({ error: 'User not found' });
  res.json(data);
});

// ---------------- ADMIN USER MANAGEMENT ----------------
app.get('/api/admin/users', requireAdmin, async (_req, res) => {
  const rows = await queryAll(
    `SELECT id, username, display_name, role, status, created_at, approved_at, last_login_at
     FROM users
     ORDER BY
       CASE status WHEN 'pending' THEN 0 WHEN 'approved' THEN 1 WHEN 'suspended' THEN 2 ELSE 3 END ASC,
       id ASC`
  );
  res.json(rows);
});

app.post('/api/admin/users/:id/approve', requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  const target = await queryGet('SELECT * FROM users WHERE id = ?', [id]);
  if (!target) return res.status(404).json({ error: 'User not found' });

  const now = new Date().toISOString();
  await runSql("UPDATE users SET status = 'approved', approved_at = ? WHERE id = ?", [now, id]);
  await seedUserDefaults(id, target.display_name);
  invalidateUserAuthCache(id);
  res.json({ ok: true });
});

app.post('/api/admin/users/:id/reject', requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  const actorId = req.actorUser?.id ?? req.user.id;
  if (id === actorId) return res.status(400).json({ error: 'Cannot reject your own admin account' });
  const target = await queryGet('SELECT * FROM users WHERE id = ?', [id]);
  if (!target) return res.status(404).json({ error: 'User not found' });
  if (target.role === 'admin') return res.status(400).json({ error: 'Cannot reject an admin account' });

  await runSql(
    "UPDATE users SET status = 'rejected', token_version = token_version + 1 WHERE id = ?",
    [id]
  );
  invalidateUserAuthCache(id);
  res.json({ ok: true });
});

app.post('/api/admin/users/:id/suspend', requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  const actorId = req.actorUser?.id ?? req.user.id;
  if (id === actorId) return res.status(400).json({ error: 'Cannot suspend your own admin account' });
  const target = await queryGet('SELECT * FROM users WHERE id = ?', [id]);
  if (!target) return res.status(404).json({ error: 'User not found' });
  if (target.role === 'admin') return res.status(400).json({ error: 'Cannot suspend an admin account' });

  await runSql(
    "UPDATE users SET status = 'suspended', token_version = token_version + 1 WHERE id = ?",
    [id]
  );
  invalidateUserAuthCache(id);
  res.json({ ok: true });
});

app.post('/api/admin/users/:id/reactivate', requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  const target = await queryGet('SELECT * FROM users WHERE id = ?', [id]);
  if (!target) return res.status(404).json({ error: 'User not found' });

  await runSql("UPDATE users SET status = 'approved', approved_at = ? WHERE id = ?", [
    target.approved_at || new Date().toISOString(),
    id,
  ]);
  await seedUserDefaults(id, target.display_name);
  invalidateUserAuthCache(id);
  res.json({ ok: true });
});

app.post('/api/admin/users/:id/reset-password', requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  const target = await queryGet('SELECT * FROM users WHERE id = ?', [id]);
  if (!target) return res.status(404).json({ error: 'User not found' });
  const cleanNew = String(req.body?.newPassword || '').trim();
  if (cleanNew.length < 6) {
    return res.status(400).json({ error: 'New password must be at least 6 characters.' });
  }
  const { hash, salt } = hashPassword(cleanNew);
  await runSql(
    'UPDATE users SET password_hash = ?, password_salt = ?, token_version = token_version + 1 WHERE id = ?',
    [hash, salt, id]
  );
  invalidateUserAuthCache(id);
  res.json({ ok: true });
});

app.delete('/api/admin/users/:id', requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  const actorId = req.actorUser?.id ?? req.user.id;
  if (id === actorId) return res.status(400).json({ error: 'Cannot delete your own admin account' });
  const target = await queryGet('SELECT * FROM users WHERE id = ?', [id]);
  if (!target) return res.status(404).json({ error: 'User not found' });
  if (target.role === 'admin') return res.status(400).json({ error: 'Cannot delete an admin account' });

  const files = await queryAll('SELECT stored_path FROM subject_files WHERE user_id = ?', [id]);
  for (const f of files) {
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

  for (const tbl of [
    'usage_events',
    'usage_dimension_daily',
    'usage_daily_user_stats',
    'usage_sessions',
    'classroom_course_settings',
    'classroom_oauth_states',
    'classroom_connections',
    'colab_active_runtimes',
    'colab_oauth_states',
    'colab_connections',
    'timetable_day_overrides',
    'timetable_slot_overrides',
    'subject_files',
    'subject_folders',
    'assignments',
    'exams',
    'attendance_logs',
    'timetable_slots',
    'subjects',
    'todos',
    'habits',
    'goals',
    'transactions',
    'sleep_logs',
    'semesters',
  ]) {
    await runSql(`DELETE FROM ${tbl} WHERE user_id = ?`, [id]);
  }
  await runSql('DELETE FROM users WHERE id = ?', [id]);
  if (req.impersonating?.targetUser?.id === id) {
    clearAdminViewCookie(res);
  }
  invalidateUserAuthCache(id);
  invalidateUsersExistCache();
  res.json({ ok: true });
});

// ---------------- USER SCOPING HELPERS ----------------
async function resolveUserSemester(userId, semNumberParam = null) {
  let semNum = semNumberParam ? Number(semNumberParam) : null;
  if (!semNum) {
    semNum = Number(await getUserSetting(userId, 'active_semester', '1')) || 1;
  }
  let sem = await queryGet(
    'SELECT * FROM semesters WHERE user_id = ? AND sem_number = ?',
    [userId, semNum]
  );
  if (!sem) {
    sem = await queryGet(
      'SELECT * FROM semesters WHERE user_id = ? ORDER BY sem_number ASC LIMIT 1',
      [userId]
    );
  }
  return sem;
}

async function verifyUserSubject(userId, subjectId) {
  return queryGet('SELECT * FROM subjects WHERE id = ? AND user_id = ?', [
    Number(subjectId),
    userId,
  ]);
}

// ---------------- SETTINGS ----------------
function buildSettingsFromMap(map) {
  let categoryBudgets = DEFAULT_CATEGORY_BUDGETS;
  try {
    if (map.category_budgets) categoryBudgets = JSON.parse(map.category_budgets);
  } catch {
    categoryBudgets = DEFAULT_CATEGORY_BUDGETS;
  }
  const priorRaw = map.prior_cgpa ?? '';
  return {
    userName: map.user_name ?? 'Student',
    activeSemester: Number(map.active_semester ?? '1'),
    totalSemesters: Number(map.total_semesters ?? '8'),
    defaultAttendanceTarget: Number(map.default_attendance_target ?? '75'),
    monthlyBudget: Number(map.monthly_budget ?? '12000'),
    currencySymbol: map.currency_symbol ?? '₹',
    categoryBudgets,
    showSunday: map.show_sunday === 'true',
    priorCgpa: priorRaw ? Number(priorRaw) : null,
    priorCgpaSems: Number(map.prior_cgpa_sems ?? '0'),
  };
}

async function readSettingsObject(userId) {
  const map = await getUserSettingsMap(userId);
  return buildSettingsFromMap(map);
}

app.get('/api/settings', async (req, res) => {
  res.json(await readSettingsObject(req.user.id));
});

app.patch('/api/settings', async (req, res) => {
  const userId = req.user.id;
  const body = req.body || {};
  if (body.userName !== undefined) {
    const cleanName = String(body.userName).trim() || 'Student';
    await setUserSetting(userId, 'user_name', cleanName);
    await runSql('UPDATE users SET display_name = ? WHERE id = ?', [cleanName, userId]);
    invalidateUserAuthCache(userId);
  }
  if (body.activeSemester !== undefined) {
    await setUserSetting(userId, 'active_semester', Number(body.activeSemester));
  }
  if (body.totalSemesters !== undefined) {
    const total = Math.max(1, Math.min(12, Number(body.totalSemesters) || 8));
    await setUserSetting(userId, 'total_semesters', total);
    const existing = (
      await queryAll('SELECT sem_number FROM semesters WHERE user_id = ?', [userId])
    ).map((r) => r.sem_number);
    for (let i = 1; i <= total; i++) {
      if (!existing.includes(i)) {
        await runSql(
          'INSERT INTO semesters (user_id, sem_number, name, status, start_date, end_date, sgpa, credits, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
          [userId, i, `Semester ${i}`, 'upcoming', '', '', null, null, '']
        );
      }
    }
  }
  if (body.defaultAttendanceTarget !== undefined) {
    await setUserSetting(
      userId,
      'default_attendance_target',
      Math.max(1, Math.min(99, Number(body.defaultAttendanceTarget) || 75))
    );
  }
  if (body.monthlyBudget !== undefined) {
    await setUserSetting(userId, 'monthly_budget', Math.max(0, Number(body.monthlyBudget) || 0));
  }
  if (body.currencySymbol !== undefined) {
    await setUserSetting(userId, 'currency_symbol', String(body.currencySymbol) || '₹');
  }
  if (body.categoryBudgets !== undefined) {
    await setUserSetting(userId, 'category_budgets', JSON.stringify(body.categoryBudgets));
  }
  if (body.showSunday !== undefined) {
    await setUserSetting(userId, 'show_sunday', body.showSunday ? 'true' : 'false');
  }
  if (body.priorCgpa !== undefined) {
    await setUserSetting(
      userId,
      'prior_cgpa',
      body.priorCgpa === null || body.priorCgpa === '' ? '' : String(Number(body.priorCgpa))
    );
  }
  if (body.priorCgpaSems !== undefined) {
    await setUserSetting(
      userId,
      'prior_cgpa_sems',
      String(Math.max(0, Math.min(12, Number(body.priorCgpaSems) || 0)))
    );
  }
  res.json(await readSettingsObject(userId));
});

// ---------------- SEMESTERS ----------------
async function buildSemestersPayload(userId) {
  const [settingsMap, allSems, subCounts, attCounts] = await Promise.all([
    getUserSettingsMap(userId),
    queryAll('SELECT * FROM semesters WHERE user_id = ? ORDER BY sem_number ASC', [userId]),
    queryAll('SELECT semester_id, COUNT(*) as c FROM subjects WHERE user_id = ? GROUP BY semester_id', [
      userId,
    ]),
    queryAll(
      `SELECT semester_id,
              SUM(CASE WHEN status = 'attended' THEN 1 ELSE 0 END) as attended,
              SUM(CASE WHEN status = 'missed' THEN 1 ELSE 0 END) as missed,
              SUM(CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END) as cancelled
       FROM attendance_logs WHERE user_id = ? GROUP BY semester_id`,
      [userId]
    ),
  ]);

  const totalSemesters = Number(settingsMap.total_semesters ?? '8');
  const activeSemester = Number(settingsMap.active_semester ?? '1');
  const sems = allSems.filter((s) => s.sem_number <= totalSemesters);
  const subCountMap = Object.fromEntries(subCounts.map((r) => [r.semester_id, r.c]));
  const attMap = Object.fromEntries(attCounts.map((r) => [r.semester_id, r]));

  const defaultTarget = Number(settingsMap.default_attendance_target ?? '75');
  const enriched = sems.map((s) => {
    const a = attMap[s.id] || { attended: 0, missed: 0, cancelled: 0 };
    return {
      ...s,
      dbId: s.id,
      id: s.sem_number,
      isCurrent: s.sem_number === activeSemester,
      subjectCount: subCountMap[s.id] || 0,
      attendance: computeAttendanceStats(a.attended || 0, a.missed || 0, a.cancelled || 0, defaultTarget),
    };
  });

  const priorCgpaRaw = settingsMap.prior_cgpa ?? '';
  const priorCgpa = priorCgpaRaw !== null && priorCgpaRaw !== '' ? Number(priorCgpaRaw) : null;
  const priorCgpaSems = Number(settingsMap.prior_cgpa_sems ?? '0');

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

  return {
    semesters: enriched,
    activeSemester,
    totalSemesters,
    completedCount: enriched.filter((s) => s.status === 'completed').length,
    cgpa,
    priorCgpa,
    priorCgpaSems,
  };
}

app.get('/api/semesters', async (req, res) => {
  res.json(await buildSemestersPayload(req.user.id));
});

app.patch('/api/semesters/:id', async (req, res) => {
  const userId = req.user.id;
  const semNumber = Number(req.params.id);
  const existing = await queryGet(
    'SELECT * FROM semesters WHERE user_id = ? AND sem_number = ?',
    [userId, semNumber]
  );
  if (!existing) return res.status(404).json({ error: 'Semester not found' });

  const { name, status, start_date, end_date, sgpa, credits, notes } = req.body || {};
  await runSql(
    `UPDATE semesters
     SET name = ?, status = ?, start_date = ?, end_date = ?, sgpa = ?, credits = ?, notes = ?
     WHERE id = ? AND user_id = ?`,
    [
      name ?? existing.name,
      status ?? existing.status,
      start_date ?? existing.start_date,
      end_date ?? existing.end_date,
      sgpa === '' || sgpa === null ? null : sgpa !== undefined ? Number(sgpa) : existing.sgpa,
      credits === '' || credits === null ? null : credits !== undefined ? Number(credits) : existing.credits,
      notes ?? existing.notes,
      existing.id,
      userId,
    ]
  );
  const updated = await queryGet('SELECT * FROM semesters WHERE id = ?', [existing.id]);
  res.json({ ...updated, dbId: updated.id, id: updated.sem_number });
});

app.post('/api/semesters/:id/activate', async (req, res) => {
  const userId = req.user.id;
  const semNumber = Number(req.params.id);
  const existing = await queryGet(
    'SELECT * FROM semesters WHERE user_id = ? AND sem_number = ?',
    [userId, semNumber]
  );
  if (!existing) return res.status(404).json({ error: 'Semester not found' });

  await setUserSetting(userId, 'active_semester', String(semNumber));
  await runSql("UPDATE semesters SET status = 'active' WHERE id = ? AND user_id = ?", [
    existing.id,
    userId,
  ]);
  res.json({ ok: true, activeSemester: semNumber });
});

app.post('/api/semesters/:id/transition', async (req, res) => {
  const userId = req.user.id;
  const currentSemNum = Number(req.params.id);
  const {
    targetSemesterNumber = currentSemNum + 1,
    sgpa,
    credits,
    endDate = toLocalDateStr(new Date()),
    startDate = toLocalDateStr(new Date()),
    notes,
  } = req.body || {};

  const currentSem = await queryGet(
    'SELECT * FROM semesters WHERE user_id = ? AND sem_number = ?',
    [userId, currentSemNum]
  );
  if (!currentSem) return res.status(404).json({ error: 'Current semester not found' });

  const targetNum = Number(targetSemesterNumber);
  if (!Number.isInteger(targetNum) || targetNum < 1 || targetNum === currentSemNum) {
    return res.status(400).json({ error: 'Invalid target semester number' });
  }

  let targetSem = await queryGet(
    'SELECT * FROM semesters WHERE user_id = ? AND sem_number = ?',
    [userId, targetNum]
  );

  await withTransaction(async (tx) => {
    await runSql(
      `UPDATE semesters
       SET status = 'completed',
           sgpa = ?,
           credits = ?,
           end_date = ?,
           notes = ?
       WHERE id = ? AND user_id = ?`,
      [
        sgpa === '' || sgpa === null ? null : sgpa !== undefined ? Number(sgpa) : currentSem.sgpa,
        credits === '' || credits === null
          ? null
          : credits !== undefined
          ? Number(credits)
          : currentSem.credits,
        endDate || currentSem.end_date,
        notes !== undefined ? String(notes) : currentSem.notes,
        currentSem.id,
        userId,
      ],
      tx
    );

    if (!targetSem) {
      await runSql(
        `INSERT INTO semesters (user_id, sem_number, name, status, start_date)
         VALUES (?, ?, ?, 'active', ?)`,
        [userId, targetNum, `Semester ${targetNum}`, startDate || ''],
        tx
      );
      const totalRow = await queryGet(
        'SELECT MAX(sem_number) as max_sem FROM semesters WHERE user_id = ?',
        [userId],
        tx
      );
      if (totalRow?.max_sem) {
        await setUserSetting(userId, 'total_semesters', String(totalRow.max_sem), tx);
      }
    } else {
      await runSql(
        `UPDATE semesters
         SET status = 'active',
             start_date = CASE WHEN ? != '' THEN ? ELSE start_date END
         WHERE id = ? AND user_id = ?`,
        [startDate || '', startDate || '', targetSem.id, userId],
        tx
      );
    }

    await setUserSetting(userId, 'active_semester', String(targetNum), tx);
  });

  res.json({ ok: true, completedSemester: currentSemNum, activeSemester: targetNum });
});

// ---------------- SUBJECTS ----------------
app.get('/api/subjects', async (req, res) => {
  const userId = req.user.id;
  const sem = await resolveUserSemester(userId, req.query.semesterId);
  if (!sem) return res.json([]);
  const [subjects, logs, allSlots] = await Promise.all([
    queryAll('SELECT * FROM subjects WHERE user_id = ? AND semester_id = ? ORDER BY name ASC', [
      userId,
      sem.id,
    ]),
    queryAll(
      `SELECT subject_id,
              SUM(CASE WHEN status = 'attended' THEN 1 ELSE 0 END) as attended,
              SUM(CASE WHEN status = 'missed' THEN 1 ELSE 0 END) as missed,
              SUM(CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END) as cancelled
       FROM attendance_logs WHERE user_id = ? AND semester_id = ? GROUP BY subject_id`,
      [userId, sem.id]
    ),
    queryAll(
      'SELECT subject_id, effective_from, effective_to FROM timetable_slots WHERE user_id = ? AND semester_id = ?',
      [userId, sem.id]
    ),
  ]);
  const todayStr = toLocalDateStr(new Date());
  const logMap = Object.fromEntries(logs.map((r) => [r.subject_id, r]));
  const slotMap = {};
  for (const sl of allSlots) {
    if (isSlotActiveOnDate(sl, todayStr)) {
      slotMap[sl.subject_id] = (slotMap[sl.subject_id] || 0) + 1;
    }
  }

  const enriched = subjects.map((sub) => {
    const l = logMap[sub.id] || { attended: 0, missed: 0, cancelled: 0 };
    return {
      ...sub,
      semester_id: sem.sem_number,
      weeklySlots: slotMap[sub.id] || 0,
      stats: computeAttendanceStats(l.attended || 0, l.missed || 0, l.cancelled || 0, sub.target_pct),
    };
  });

  res.json(enriched);
});

app.post('/api/subjects', async (req, res) => {
  const userId = req.user.id;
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
  const sem = await resolveUserSemester(userId, semesterId);
  if (!sem) return res.status(404).json({ error: 'Semester not found' });
  const target = Number(targetPct ?? (await getUserSetting(userId, 'default_attendance_target', '75')));
  const info = await runSql(
    `INSERT INTO subjects (user_id, semester_id, code, name, instructor, color, target_pct, credits, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      userId,
      sem.id,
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
    semester_id: sem.sem_number,
    weeklySlots: 0,
    stats: computeAttendanceStats(0, 0, 0, created.target_pct),
  });
});

app.patch('/api/subjects/:id', async (req, res) => {
  const userId = req.user.id;
  const id = Number(req.params.id);
  const existing = await queryGet('SELECT * FROM subjects WHERE id = ? AND user_id = ?', [id, userId]);
  if (!existing) return res.status(404).json({ error: 'Subject not found' });
  const { code, name, instructor, color, target_pct, credits } = req.body || {};
  await runSql(
    `UPDATE subjects SET code = ?, name = ?, instructor = ?, color = ?, target_pct = ?, credits = ? WHERE id = ? AND user_id = ?`,
    [
      code ?? existing.code,
      name ?? existing.name,
      instructor ?? existing.instructor,
      color ?? existing.color,
      target_pct !== undefined ? Number(target_pct) : existing.target_pct,
      credits !== undefined ? Number(credits) : existing.credits,
      id,
      userId,
    ]
  );
  res.json(await queryGet('SELECT * FROM subjects WHERE id = ?', [id]));
});

app.delete('/api/subjects/:id', async (req, res) => {
  await runSql('DELETE FROM subjects WHERE id = ? AND user_id = ?', [
    Number(req.params.id),
    req.user.id,
  ]);
  res.json({ ok: true });
});

function isSlotActiveOnDate(slot, dateStr) {
  if (!dateStr) return true;
  const from = String(slot?.effective_from || '').trim();
  const to = String(slot?.effective_to || '').trim();
  if (from && dateStr < from) return false;
  if (to && dateStr > to) return false;
  return true;
}

function shiftDateStr(dateStr, deltaDays) {
  const [y, m, d] = String(dateStr).split('-').map(Number);
  const dt = new Date(y, m - 1, d + deltaDays);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}

function resolveSlotInstructor(slot) {
  return String(slot?.instructor || '').trim() || String(slot?.subject_instructor || '').trim();
}

function formatTimetableSlot(slot, semNumber = null) {
  return {
    ...slot,
    ...(semNumber !== null ? { semester_id: semNumber } : {}),
    instructor: resolveSlotInstructor(slot),
    effective_from: String(slot?.effective_from || ''),
    effective_to: String(slot?.effective_to || ''),
  };
}

// ---------------- TIMETABLE ----------------
app.get('/api/timetable', async (req, res) => {
  const userId = req.user.id;
  const sem = await resolveUserSemester(userId, req.query.semesterId);
  if (!sem) return res.json([]);
  const includeHistory = String(req.query.includeHistory || '').toLowerCase() === 'true';
  const refDate = req.query.date ? String(req.query.date) : toLocalDateStr(new Date());
  const slots = await queryAll(
    `SELECT t.*, s.name as subject_name, s.code as subject_code, s.color as subject_color, s.instructor as subject_instructor
     FROM timetable_slots t
     JOIN subjects s ON s.id = t.subject_id
     WHERE t.user_id = ? AND t.semester_id = ?
     ORDER BY t.day_of_week ASC, t.start_time ASC`,
    [userId, sem.id]
  );
  const filtered = includeHistory ? slots : slots.filter((sl) => isSlotActiveOnDate(sl, refDate));
  res.json(filtered.map((sl) => formatTimetableSlot(sl, sem.sem_number)));
});

app.post('/api/timetable/slots', async (req, res) => {
  const userId = req.user.id;
  const {
    semesterId,
    subjectId,
    dayOfWeek,
    startTime,
    endTime,
    slotType = 'Lecture',
    room = '',
    instructor = '',
    effectiveFrom = '',
    effectiveTo = '',
  } = req.body || {};
  const sem = await resolveUserSemester(userId, semesterId);
  if (!sem) return res.status(404).json({ error: 'Semester not found' });
  if (!subjectId || dayOfWeek === undefined || !startTime || !endTime) {
    return res.status(400).json({ error: 'subjectId, dayOfWeek, startTime, and endTime are required' });
  }
  const sub = await verifyUserSubject(userId, subjectId);
  if (!sub) return res.status(404).json({ error: 'Subject not found' });

  const info = await runSql(
    `INSERT INTO timetable_slots (user_id, semester_id, subject_id, day_of_week, start_time, end_time, slot_type, room, instructor, effective_from, effective_to)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      userId,
      sem.id,
      sub.id,
      Number(dayOfWeek),
      startTime,
      endTime,
      slotType,
      room,
      String(instructor).trim(),
      String(effectiveFrom || '').trim(),
      String(effectiveTo || '').trim(),
    ]
  );
  const slot = await queryGet(
    `SELECT t.*, s.name as subject_name, s.code as subject_code, s.color as subject_color, s.instructor as subject_instructor
     FROM timetable_slots t JOIN subjects s ON s.id = t.subject_id WHERE t.id = ?`,
    [info.lastInsertRowid]
  );
  res.status(201).json(formatTimetableSlot(slot, sem.sem_number));
});

app.patch('/api/timetable/slots/:id', async (req, res) => {
  const userId = req.user.id;
  const id = Number(req.params.id);
  const existing = await queryGet('SELECT * FROM timetable_slots WHERE id = ? AND user_id = ?', [
    id,
    userId,
  ]);
  if (!existing) return res.status(404).json({ error: 'Slot not found' });
  const { subjectId, dayOfWeek, startTime, endTime, slotType, room, instructor, effectiveFrom, effectiveTo } =
    req.body || {};
  if (subjectId !== undefined) {
    const sub = await verifyUserSubject(userId, subjectId);
    if (!sub) return res.status(404).json({ error: 'Subject not found' });
  }
  await runSql(
    `UPDATE timetable_slots SET subject_id = ?, day_of_week = ?, start_time = ?, end_time = ?, slot_type = ?, room = ?, instructor = ?, effective_from = ?, effective_to = ? WHERE id = ? AND user_id = ?`,
    [
      subjectId !== undefined ? Number(subjectId) : existing.subject_id,
      dayOfWeek !== undefined ? Number(dayOfWeek) : existing.day_of_week,
      startTime ?? existing.start_time,
      endTime ?? existing.end_time,
      slotType ?? existing.slot_type,
      room ?? existing.room,
      instructor !== undefined ? String(instructor).trim() : (existing.instructor || ''),
      effectiveFrom !== undefined ? String(effectiveFrom || '').trim() : (existing.effective_from || ''),
      effectiveTo !== undefined ? String(effectiveTo || '').trim() : (existing.effective_to || ''),
      id,
      userId,
    ]
  );
  const updated = await queryGet(
    `SELECT t.*, s.name as subject_name, s.code as subject_code, s.color as subject_color, s.instructor as subject_instructor
     FROM timetable_slots t JOIN subjects s ON s.id = t.subject_id WHERE t.id = ?`,
    [id]
  );
  res.json(formatTimetableSlot(updated));
});

app.delete('/api/timetable/slots/:id', async (req, res) => {
  await runSql('DELETE FROM timetable_slots WHERE id = ? AND user_id = ?', [
    Number(req.params.id),
    req.user.id,
  ]);
  res.json({ ok: true });
});

// ---------------- TIMETABLE DAY OVERRIDES (e.g. Saturday following Mon-Fri) ----------------
app.get('/api/timetable/day-overrides', async (req, res) => {
  const userId = req.user.id;
  const sem = await resolveUserSemester(userId, req.query.semesterId);
  if (!sem) return res.json([]);
  const rows = await queryAll(
    'SELECT id, date, source_day_of_week, note, created_at FROM timetable_day_overrides WHERE user_id = ? AND semester_id = ? ORDER BY date DESC',
    [userId, sem.id]
  );
  res.json(rows);
});

app.post('/api/timetable/day-overrides', async (req, res) => {
  const userId = req.user.id;
  const { semesterId, date, sourceDayOfWeek, note = '' } = req.body || {};
  const sem = await resolveUserSemester(userId, semesterId);
  if (!sem) return res.status(404).json({ error: 'Semester not found' });
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(String(date))) {
    return res.status(400).json({ error: 'Valid YYYY-MM-DD date is required' });
  }
  const sourceDow = Number(sourceDayOfWeek);
  if (!Number.isInteger(sourceDow) || sourceDow < 0 || sourceDow > 6) {
    return res.status(400).json({ error: 'sourceDayOfWeek must be between 0 and 6' });
  }

  await runSql(
    `INSERT INTO timetable_day_overrides (user_id, semester_id, date, source_day_of_week, note)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(user_id, semester_id, date) DO UPDATE SET
       source_day_of_week = excluded.source_day_of_week,
       note = excluded.note`,
    [userId, sem.id, String(date), sourceDow, String(note || '').trim()]
  );

  const saved = await queryGet(
    'SELECT id, date, source_day_of_week, note, created_at FROM timetable_day_overrides WHERE user_id = ? AND semester_id = ? AND date = ?',
    [userId, sem.id, String(date)]
  );
  res.status(201).json(saved);
});

app.delete('/api/timetable/day-overrides/:date', async (req, res) => {
  const userId = req.user.id;
  const sem = await resolveUserSemester(userId, req.query.semesterId);
  if (!sem) return res.status(404).json({ error: 'Semester not found' });
  await runSql(
    'DELETE FROM timetable_day_overrides WHERE user_id = ? AND semester_id = ? AND date = ?',
    [userId, sem.id, String(req.params.date)]
  );
  res.json({ ok: true });
});

// ---------------- TIMETABLE SLOT OVERRIDES (replace one lecture for one day) ----------------
app.get('/api/timetable/slot-overrides', async (req, res) => {
  const userId = req.user.id;
  const sem = await resolveUserSemester(userId, req.query.semesterId);
  if (!sem) return res.json([]);
  const date = req.query.date ? String(req.query.date) : null;
  const sql = date
    ? `SELECT o.*, s.name as subject_name, s.code as subject_code, s.color as subject_color, s.instructor as subject_instructor
       FROM timetable_slot_overrides o
       JOIN subjects s ON s.id = o.subject_id
       WHERE o.user_id = ? AND o.semester_id = ? AND o.date = ?
       ORDER BY o.id ASC`
    : `SELECT o.*, s.name as subject_name, s.code as subject_code, s.color as subject_color, s.instructor as subject_instructor
       FROM timetable_slot_overrides o
       JOIN subjects s ON s.id = o.subject_id
       WHERE o.user_id = ? AND o.semester_id = ?
       ORDER BY o.date DESC, o.id ASC`;
  const rows = await queryAll(sql, date ? [userId, sem.id, date] : [userId, sem.id]);
  res.json(rows);
});

app.post('/api/timetable/slot-overrides', async (req, res) => {
  const userId = req.user.id;
  const {
    semesterId,
    slotId,
    date,
    subjectId,
    slotType = '',
    room = '',
    instructor = '',
    note = '',
  } = req.body || {};

  const sem = await resolveUserSemester(userId, semesterId);
  if (!sem) return res.status(404).json({ error: 'Semester not found' });
  if (!slotId || !subjectId) {
    return res.status(400).json({ error: 'slotId and subjectId are required' });
  }
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(String(date))) {
    return res.status(400).json({ error: 'Valid YYYY-MM-DD date is required' });
  }

  const cleanDate = String(date);
  const cleanSlotId = Number(slotId);
  const cleanSubjectId = Number(subjectId);

  const slot = await queryGet(
    'SELECT * FROM timetable_slots WHERE id = ? AND user_id = ? AND semester_id = ?',
    [cleanSlotId, userId, sem.id]
  );
  if (!slot) return res.status(404).json({ error: 'Timetable slot not found' });

  const sub = await queryGet(
    'SELECT * FROM subjects WHERE id = ? AND user_id = ? AND semester_id = ?',
    [cleanSubjectId, userId, sem.id]
  );
  if (!sub) return res.status(404).json({ error: 'Replacement subject not found in this semester' });

  const cleanSlotType = String(slotType || '').trim();
  const cleanRoom = String(room || '').trim();
  const cleanInstructor = String(instructor || '').trim();
  const cleanNote = String(note || '').trim();
  const now = new Date().toISOString();

  await withTransaction(async (tx) => {
    await runSql(
      `INSERT INTO timetable_slot_overrides
       (user_id, semester_id, slot_id, date, subject_id, slot_type, room, instructor, note)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id, semester_id, slot_id, date) DO UPDATE SET
         subject_id = excluded.subject_id,
         slot_type = excluded.slot_type,
         room = excluded.room,
         instructor = excluded.instructor,
         note = excluded.note`,
      [userId, sem.id, cleanSlotId, cleanDate, sub.id, cleanSlotType, cleanRoom, cleanInstructor, cleanNote],
      tx
    );

    // Keep any already-marked attendance log for (slot_id, date) attributed to the replacement subject
    await runSql(
      `UPDATE attendance_logs
       SET subject_id = ?, slot_type = ?, room = ?, updated_at = ?
       WHERE user_id = ? AND slot_id = ? AND date = ?`,
      [
        sub.id,
        cleanSlotType || slot.slot_type,
        cleanRoom !== '' ? cleanRoom : slot.room || '',
        now,
        userId,
        cleanSlotId,
        cleanDate,
      ],
      tx
    );
  });

  const saved = await queryGet(
    `SELECT o.*, s.name as subject_name, s.code as subject_code, s.color as subject_color, s.instructor as subject_instructor
     FROM timetable_slot_overrides o
     JOIN subjects s ON s.id = o.subject_id
     WHERE o.user_id = ? AND o.semester_id = ? AND o.slot_id = ? AND o.date = ?`,
    [userId, sem.id, cleanSlotId, cleanDate]
  );
  res.status(201).json(saved);
});

app.delete('/api/timetable/slot-overrides/:slotId', async (req, res) => {
  const userId = req.user.id;
  const sem = await resolveUserSemester(userId, req.query.semesterId);
  if (!sem) return res.status(404).json({ error: 'Semester not found' });
  const date = req.query.date ? String(req.query.date) : '';
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return res.status(400).json({ error: 'Valid YYYY-MM-DD date query param is required' });
  }
  const cleanSlotId = Number(req.params.slotId);
  const now = new Date().toISOString();

  await withTransaction(async (tx) => {
    await runSql(
      'DELETE FROM timetable_slot_overrides WHERE user_id = ? AND semester_id = ? AND slot_id = ? AND date = ?',
      [userId, sem.id, cleanSlotId, date],
      tx
    );

    const slot = await queryGet(
      'SELECT * FROM timetable_slots WHERE id = ? AND user_id = ? AND semester_id = ?',
      [cleanSlotId, userId, sem.id],
      tx
    );
    if (slot) {
      await runSql(
        `UPDATE attendance_logs
         SET subject_id = ?, slot_type = ?, room = ?, updated_at = ?
         WHERE user_id = ? AND slot_id = ? AND date = ?`,
        [slot.subject_id, slot.slot_type, slot.room || '', now, userId, cleanSlotId, date],
        tx
      );
    }
  });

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
  const userId = req.user.id;
  const { semesterId, replaceExisting = false, effectiveFrom = '', items = [] } = req.body || {};
  const sem = await resolveUserSemester(userId, semesterId);
  if (!sem) return res.status(404).json({ error: 'Semester not found' });
  if (!Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ error: 'No timetable items provided' });
  }
  const cleanEffectiveFrom = /^\d{4}-\d{2}-\d{2}$/.test(String(effectiveFrom || '').trim())
    ? String(effectiveFrom).trim()
    : '';

  const defaultTarget = Number(await getUserSetting(userId, 'default_attendance_target', '75'));

  const result = await withTransaction(async (tx) => {
    if (replaceExisting) {
      if (cleanEffectiveFrom) {
        const cutoff = shiftDateStr(cleanEffectiveFrom, -1);
        await runSql(
          `DELETE FROM timetable_slots
           WHERE user_id = ? AND semester_id = ? AND effective_from != '' AND effective_from >= ?`,
          [userId, sem.id, cleanEffectiveFrom],
          tx
        );
        await runSql(
          `UPDATE timetable_slots
           SET effective_to = ?
           WHERE user_id = ? AND semester_id = ? AND (effective_to = '' OR effective_to > ?)`,
          [cutoff, userId, sem.id, cutoff],
          tx
        );
      } else {
        await runSql(
          'DELETE FROM timetable_slots WHERE user_id = ? AND semester_id = ?',
          [userId, sem.id],
          tx
        );
      }
    }

    const existingSubjects = await queryAll(
      'SELECT * FROM subjects WHERE user_id = ? AND semester_id = ?',
      [userId, sem.id],
      tx
    );

    const existingSlots = replaceExisting
      ? []
      : await queryAll(
          'SELECT id, subject_id, day_of_week, start_time, end_time, instructor, effective_from, effective_to FROM timetable_slots WHERE user_id = ? AND semester_id = ?',
          [userId, sem.id],
          tx
        );

    const activeExistingSlots = cleanEffectiveFrom
      ? existingSlots.filter((s) => isSlotActiveOnDate(s, cleanEffectiveFrom))
      : existingSlots;

    const slotKey = (subjectId, dow, startTime, endTime) =>
      `${subjectId}|${dow}|${String(startTime).trim()}|${String(endTime).trim()}`;
    const existingSlotMap = new Map(
      activeExistingSlots.map((s) => [slotKey(s.subject_id, s.day_of_week, s.start_time, s.end_time), s])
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
      const itemInstructor = String(item.instructor || '').trim();
      if (!name) continue;

      let sub = findSubject(code, name);
      if (!sub) {
        const color = item.color || PALETTE[existingSubjects.length % PALETTE.length];
        const info = await runSql(
          `INSERT INTO subjects (user_id, semester_id, code, name, instructor, color, target_pct, credits, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            userId,
            sem.id,
            code,
            name,
            itemInstructor,
            color,
            Number(item.targetPct || defaultTarget),
            Number(item.credits || 4),
            new Date().toISOString(),
          ],
          tx
        );
        sub = { id: info.lastInsertRowid, code, name, instructor: itemInstructor };
        existingSubjects.push(sub);
        createdSubjects++;
      } else if (!String(sub.instructor || '').trim() && itemInstructor) {
        await runSql(
          'UPDATE subjects SET instructor = ? WHERE id = ? AND user_id = ?',
          [itemInstructor, sub.id, userId],
          tx
        );
        sub.instructor = itemInstructor;
      }

      const dow = Number(item.dayOfWeek);
      const startTime = String(item.startTime || '').trim();
      const endTime = String(item.endTime || '').trim();
      if (Number.isFinite(dow) && dow >= 0 && dow <= 6 && startTime && endTime) {
        const key = slotKey(sub.id, dow, startTime, endTime);
        const dup = existingSlotMap.get(key);
        if (dup) {
          if (itemInstructor && !String(dup.instructor || '').trim()) {
            await runSql(
              'UPDATE timetable_slots SET instructor = ? WHERE id = ? AND user_id = ?',
              [itemInstructor, dup.id, userId],
              tx
            );
            dup.instructor = itemInstructor;
          }
          skippedDuplicates++;
          continue;
        }

        const slotInfo = await runSql(
          `INSERT INTO timetable_slots (user_id, semester_id, subject_id, day_of_week, start_time, end_time, slot_type, room, instructor, effective_from, effective_to)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '')`,
          [
            userId,
            sem.id,
            sub.id,
            dow,
            startTime,
            endTime,
            String(item.slotType || 'Lecture').trim(),
            String(item.room || '').trim(),
            itemInstructor,
            cleanEffectiveFrom,
          ],
          tx
        );
        existingSlotMap.set(key, { id: slotInfo.lastInsertRowid, instructor: itemInstructor });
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

function buildDayItems(daySlots, dayLogs, dayExams = [], daySlotOverrides = []) {
  const logBySlot = Object.fromEntries(dayLogs.filter((l) => l.slot_id !== null).map((l) => [l.slot_id, l]));
  const slotOverrideBySlot = Object.fromEntries(daySlotOverrides.map((o) => [o.slot_id, o]));

  const activeSlots = daySlots.filter(
    (slot) => !dayExams.some((ex) => slotReplacedByExam(slot.start_time, slot.end_time, ex))
  );

  const scheduled = activeSlots.map((slot) => {
    const ov = slotOverrideBySlot[slot.id];
    const log = logBySlot[slot.id];
    const itemStatus =
      log?.status === 'scheduled' ? 'unmarked' : log?.status || 'unmarked';

    if (ov) {
      return {
        slotId: slot.id,
        subjectId: ov.subject_id,
        subjectName: ov.subject_name,
        subjectCode: ov.subject_code,
        subjectColor: ov.subject_color,
        instructor: resolveSlotInstructor(ov),
        startTime: slot.start_time,
        endTime: slot.end_time,
        slotType: ov.slot_type || slot.slot_type,
        room: ov.room !== '' ? ov.room : slot.room,
        status: itemStatus,
        logId: log?.id || null,
        note: log?.note || '',
        isExtra: false,
        isExam: false,
        isReplaced: true,
        originalSubjectId: slot.subject_id,
        originalSubjectName: slot.subject_name,
        originalSubjectCode: slot.subject_code,
        originalSlotType: slot.slot_type,
        originalRoom: slot.room,
        originalInstructor: resolveSlotInstructor(slot),
        replaceNote: ov.note || '',
      };
    }

    return {
      slotId: slot.id,
      subjectId: slot.subject_id,
      subjectName: slot.subject_name,
      subjectCode: slot.subject_code,
      subjectColor: slot.subject_color,
      instructor: resolveSlotInstructor(slot),
      startTime: slot.start_time,
      endTime: slot.end_time,
      slotType: slot.slot_type,
      room: slot.room,
      status: itemStatus,
      logId: log?.id || null,
      note: log?.note || '',
      isExtra: false,
      isExam: false,
      isReplaced: false,
    };
  });

  const extras = dayLogs
    .filter((l) => l.slot_id === null)
    .map((l) => ({
      slotId: null,
      subjectId: l.subject_id,
      subjectName: l.subject_name,
      subjectCode: l.subject_code,
      subjectColor: l.subject_color,
      instructor: l.subject_instructor || '',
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
  const userId = req.user.id;
  const sem = await resolveUserSemester(userId, req.query.semesterId);
  if (!sem) return res.json(req.query.date ? { date: req.query.date, dayOfWeek: 0, items: [] } : []);
  const date = req.query.date ? String(req.query.date) : null;
  const subjectId = req.query.subjectId ? Number(req.query.subjectId) : null;

  if (date) {
    const [y, m, d] = date.split('-').map(Number);
    const dayOfWeek = new Date(y, m - 1, d).getDay();
    const override = await queryGet(
      'SELECT source_day_of_week, note FROM timetable_day_overrides WHERE user_id = ? AND semester_id = ? AND date = ?',
      [userId, sem.id, date]
    );
    const effectiveDayOfWeek = override ? override.source_day_of_week : dayOfWeek;

    const [slots, logs, dayExams, daySlotOverrides] = await Promise.all([
      queryAll(
        `SELECT t.*, s.name as subject_name, s.code as subject_code, s.color as subject_color, s.instructor as subject_instructor
         FROM timetable_slots t
         JOIN subjects s ON s.id = t.subject_id
         WHERE t.user_id = ? AND t.semester_id = ? AND t.day_of_week = ?
         ORDER BY t.start_time ASC`,
        [userId, sem.id, effectiveDayOfWeek]
      ),
      queryAll(
        `SELECT a.*, s.name as subject_name, s.code as subject_code, s.color as subject_color, s.instructor as subject_instructor
         FROM attendance_logs a
         JOIN subjects s ON s.id = a.subject_id
         WHERE a.user_id = ? AND a.semester_id = ? AND a.date = ?
         ORDER BY a.start_time ASC`,
        [userId, sem.id, date]
      ),
      queryAll(
        `SELECT e.*, s.name as subject_name, s.code as subject_code, s.color as subject_color
         FROM exams e
         JOIN subjects s ON s.id = e.subject_id
         WHERE e.user_id = ? AND e.semester_id = ? AND e.date = ?
         ORDER BY e.start_time ASC`,
        [userId, sem.id, date]
      ),
      queryAll(
        `SELECT o.*, s.name as subject_name, s.code as subject_code, s.color as subject_color, s.instructor as subject_instructor
         FROM timetable_slot_overrides o
         JOIN subjects s ON s.id = o.subject_id
         WHERE o.user_id = ? AND o.semester_id = ? AND o.date = ?`,
        [userId, sem.id, date]
      ),
    ]);

    return res.json({
      date,
      dayOfWeek,
      override: override ? { sourceDayOfWeek: override.source_day_of_week, note: override.note } : null,
      items: buildDayItems(
        slots.filter((sl) => isSlotActiveOnDate(sl, date)),
        logs,
        dayExams,
        daySlotOverrides
      ),
    });
  }

  let query = `
    SELECT a.*, s.name as subject_name, s.code as subject_code, s.color as subject_color
    FROM attendance_logs a
    JOIN subjects s ON s.id = a.subject_id
    WHERE a.user_id = ? AND a.semester_id = ?
  `;
  const params = [userId, sem.id];
  if (subjectId) {
    query += ' AND a.subject_id = ?';
    params.push(subjectId);
  }
  query += ' ORDER BY a.date DESC, a.start_time DESC LIMIT 500';
  res.json(await queryAll(query, params));
});

app.get('/api/attendance/week', async (req, res) => {
  const userId = req.user.id;
  const sem = await resolveUserSemester(userId, req.query.semesterId);
  const startDate = req.query.startDate ? String(req.query.startDate) : toLocalDateStr(new Date());
  const [sy, sm, sd] = startDate.split('-').map(Number);
  const dates = [];
  for (let i = 0; i < 7; i++) {
    const dt = new Date(sy, sm - 1, sd + i);
    const iso = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
    dates.push({ date: iso, dayOfWeek: dt.getDay() });
  }
  const endDate = dates[dates.length - 1].date;
  if (!sem) {
    return res.json({ startDate, endDate, days: dates.map((d) => ({ ...d, items: [] })) });
  }

  const [allSlots, weekLogs, weekExams, weekOverrides, weekSlotOverrides] = await Promise.all([
    queryAll(
      `SELECT t.*, s.name as subject_name, s.code as subject_code, s.color as subject_color, s.instructor as subject_instructor
       FROM timetable_slots t
       JOIN subjects s ON s.id = t.subject_id
       WHERE t.user_id = ? AND t.semester_id = ?
       ORDER BY t.start_time ASC`,
      [userId, sem.id]
    ),
    queryAll(
      `SELECT a.*, s.name as subject_name, s.code as subject_code, s.color as subject_color, s.instructor as subject_instructor
       FROM attendance_logs a
       JOIN subjects s ON s.id = a.subject_id
       WHERE a.user_id = ? AND a.semester_id = ? AND a.date >= ? AND a.date <= ?
       ORDER BY a.start_time ASC`,
      [userId, sem.id, startDate, endDate]
    ),
    queryAll(
      `SELECT e.*, s.name as subject_name, s.code as subject_code, s.color as subject_color
       FROM exams e
       JOIN subjects s ON s.id = e.subject_id
       WHERE e.user_id = ? AND e.semester_id = ? AND e.date >= ? AND e.date <= ?
       ORDER BY e.start_time ASC`,
      [userId, sem.id, startDate, endDate]
    ),
    queryAll(
      'SELECT date, source_day_of_week, note FROM timetable_day_overrides WHERE user_id = ? AND semester_id = ? AND date >= ? AND date <= ?',
      [userId, sem.id, startDate, endDate]
    ),
    queryAll(
      `SELECT o.*, s.name as subject_name, s.code as subject_code, s.color as subject_color, s.instructor as subject_instructor
       FROM timetable_slot_overrides o
       JOIN subjects s ON s.id = o.subject_id
       WHERE o.user_id = ? AND o.semester_id = ? AND o.date >= ? AND o.date <= ?`,
      [userId, sem.id, startDate, endDate]
    ),
  ]);

  const overrideByDate = Object.fromEntries(weekOverrides.map((o) => [o.date, o]));

  const days = dates.map(({ date, dayOfWeek }) => {
    const ov = overrideByDate[date];
    const effectiveDow = ov ? ov.source_day_of_week : dayOfWeek;
    return {
      date,
      dayOfWeek,
      override: ov ? { sourceDayOfWeek: ov.source_day_of_week, note: ov.note } : null,
      items: buildDayItems(
        allSlots.filter((s) => s.day_of_week === effectiveDow && isSlotActiveOnDate(s, date)),
        weekLogs.filter((l) => l.date === date),
        weekExams.filter((e) => e.date === date),
        weekSlotOverrides.filter((o) => o.date === date)
      ),
    };
  });

  res.json({ startDate, endDate, days });
});

app.get('/api/attendance/reasons/export', async (req, res) => {
  const userId = req.user.id;
  const semParam = req.query.semesterId
    ? String(req.query.semesterId)
    : String(await getUserSetting(userId, 'active_semester', '1'));
  const allSemesters = semParam === 'all';
  const sem = allSemesters ? null : await resolveUserSemester(userId, semParam);

  let query = `
    SELECT a.*, s.name as subject_name, s.code as subject_code, sem.name as semester_name, sem.sem_number
    FROM attendance_logs a
    JOIN subjects s ON s.id = a.subject_id
    JOIN semesters sem ON sem.id = a.semester_id
    WHERE a.user_id = ? AND a.status = 'missed'
  `;
  const params = [userId];
  if (!allSemesters && sem) {
    query += ' AND a.semester_id = ?';
    params.push(sem.id);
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
      semesterId: r.sem_number,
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
    scope: allSemesters ? 'all_semesters' : `semester_${sem?.sem_number ?? semParam}`,
    totalMissed,
    summaryByReason,
    summaryBySubject,
    summaryByDayOfWeek,
    missedLectures,
  });
});

app.post('/api/attendance/mark-day', async (req, res) => {
  const userId = req.user.id;
  const {
    semesterId,
    date,
    mode = 'holiday',
    half = 'afternoon',
    cutoffTime = '13:30',
    note = '',
  } = req.body || {};

  const sem = await resolveUserSemester(userId, semesterId);
  if (!sem) return res.status(404).json({ error: 'Semester not found' });
  if (!date) return res.status(400).json({ error: 'date is required' });

  const [y, m, d] = String(date).split('-').map(Number);
  const dayOfWeek = new Date(y, m - 1, d).getDay();
  const override = await queryGet(
    'SELECT source_day_of_week FROM timetable_day_overrides WHERE user_id = ? AND semester_id = ? AND date = ?',
    [userId, sem.id, String(date)]
  );
  const effectiveDayOfWeek = override ? override.source_day_of_week : dayOfWeek;
  const label =
    note?.trim() ||
    (mode === 'holiday'
      ? 'Holiday'
      : half === 'morning'
      ? 'Half Day (Morning)'
      : 'Half Day (Afternoon)');

  const slots = (
    await queryAll(
      'SELECT * FROM timetable_slots WHERE user_id = ? AND semester_id = ? AND day_of_week = ?',
      [userId, sem.id, effectiveDayOfWeek]
    )
  ).filter((s) => isSlotActiveOnDate(s, String(date)));

  const matchingSlots = slots.filter((s) => {
    if (mode === 'holiday') return true;
    return half === 'morning' ? s.start_time < cutoffTime : s.start_time >= cutoffTime;
  });

  const slotOverrides = await queryAll(
    'SELECT slot_id, subject_id, slot_type, room FROM timetable_slot_overrides WHERE user_id = ? AND semester_id = ? AND date = ?',
    [userId, sem.id, String(date)]
  );
  const slotOverrideBySlot = Object.fromEntries(slotOverrides.map((o) => [o.slot_id, o]));

  const now = new Date().toISOString();
  const affected = await withTransaction(async (tx) => {
    let count = 0;
    for (const s of matchingSlots) {
      const ov = slotOverrideBySlot[s.id];
      const existing = await queryGet(
        'SELECT id FROM attendance_logs WHERE user_id = ? AND slot_id = ? AND date = ?',
        [userId, s.id, date],
        tx
      );
      if (existing) {
        await runSql(
          'UPDATE attendance_logs SET status = ?, note = ?, updated_at = ? WHERE id = ? AND user_id = ?',
          ['cancelled', label, now, existing.id, userId],
          tx
        );
      } else {
        await runSql(
          `INSERT INTO attendance_logs
           (user_id, semester_id, subject_id, slot_id, date, start_time, end_time, slot_type, room, status, is_extra, note, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'cancelled', 0, ?, ?)`,
          [
            userId,
            sem.id,
            ov ? ov.subject_id : s.subject_id,
            s.id,
            date,
            s.start_time,
            s.end_time,
            ov?.slot_type || s.slot_type,
            ov && ov.room !== '' ? ov.room : s.room || '',
            label,
            now,
          ],
          tx
        );
      }
      count++;
    }

    const extras = await queryAll(
      'SELECT * FROM attendance_logs WHERE user_id = ? AND semester_id = ? AND date = ? AND slot_id IS NULL',
      [userId, sem.id, date],
      tx
    );
    for (const ex of extras) {
      const matchesHalf =
        mode === 'holiday' ||
        (half === 'morning' ? (ex.start_time || '') < cutoffTime : (ex.start_time || '') >= cutoffTime);
      if (matchesHalf) {
        await runSql(
          'UPDATE attendance_logs SET status = ?, note = ?, updated_at = ? WHERE id = ? AND user_id = ?',
          ['cancelled', label, now, ex.id, userId],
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
  const userId = req.user.id;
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

  const sem = await resolveUserSemester(userId, semesterId);
  if (!sem) return res.status(404).json({ error: 'Semester not found' });
  if (!subjectId || !date || !status) {
    return res.status(400).json({ error: 'subjectId, date, and status are required' });
  }
  const sub = await verifyUserSubject(userId, subjectId);
  if (!sub) return res.status(404).json({ error: 'Subject not found' });

  if (status === 'unmarked') {
    if (slotId) {
      await runSql('DELETE FROM attendance_logs WHERE user_id = ? AND slot_id = ? AND date = ?', [
        userId,
        Number(slotId),
        date,
      ]);
      return res.json({ ok: true, status: 'unmarked' });
    }
    if (logId) {
      await runSql(
        'UPDATE attendance_logs SET status = ?, updated_at = ? WHERE id = ? AND user_id = ?',
        ['scheduled', new Date().toISOString(), Number(logId), userId]
      );
      return res.json({ ok: true, id: Number(logId), status: 'unmarked' });
    }
  }

  if (!['scheduled', 'attended', 'missed', 'cancelled'].includes(status)) {
    return res.status(400).json({ error: 'Invalid status' });
  }

  const now = new Date().toISOString();
  if (logId && !slotId) {
    await runSql(
      'UPDATE attendance_logs SET status = ?, note = ?, updated_at = ? WHERE id = ? AND user_id = ?',
      [status, note, now, Number(logId), userId]
    );
    return res.json({ ok: true, id: Number(logId), status });
  }

  if (slotId) {
    const slot = await queryGet(
      'SELECT * FROM timetable_slots WHERE id = ? AND user_id = ?',
      [Number(slotId), userId]
    );
    if (!slot) return res.status(404).json({ error: 'Timetable slot not found' });

    const ov = await queryGet(
      'SELECT subject_id, slot_type, room FROM timetable_slot_overrides WHERE user_id = ? AND semester_id = ? AND slot_id = ? AND date = ?',
      [userId, sem.id, Number(slotId), date]
    );
    const effectiveSubjectId = ov ? ov.subject_id : slot.subject_id;
    const effectiveSlotType = ov?.slot_type || slot.slot_type || slotType;
    const effectiveRoom = ov && ov.room !== '' ? ov.room : slot.room || room;

    const upserted = await queryGet(
      `INSERT INTO attendance_logs
       (user_id, semester_id, subject_id, slot_id, date, start_time, end_time, slot_type, room, status, is_extra, note, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(slot_id, date) WHERE slot_id IS NOT NULL DO UPDATE SET
         subject_id = excluded.subject_id,
         slot_type = excluded.slot_type,
         room = excluded.room,
         status = excluded.status,
         note = excluded.note,
         updated_at = excluded.updated_at
       RETURNING id`,
      [
        userId,
        sem.id,
        effectiveSubjectId,
        Number(slotId),
        date,
        startTime,
        endTime,
        effectiveSlotType,
        effectiveRoom,
        status,
        isExtra ? 1 : 0,
        note,
        now,
      ]
    );
    return res.json({ ok: true, id: upserted?.id ?? null, status });
  }

  const info = await runSql(
    `INSERT INTO attendance_logs
     (user_id, semester_id, subject_id, slot_id, date, start_time, end_time, slot_type, room, status, is_extra, note, updated_at)
     VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      userId,
      sem.id,
      sub.id,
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
  await runSql('DELETE FROM attendance_logs WHERE id = ? AND user_id = ?', [
    Number(req.params.id),
    req.user.id,
  ]);
  res.json({ ok: true });
});

// ---------------- TODOS ----------------
app.get('/api/todos', async (req, res) => {
  const userId = req.user.id;
  const rows = await queryAll(
    `SELECT t.*, s.name as subject_name, s.code as subject_code, s.color as subject_color,
            a.title as assignment_title
     FROM todos t
     LEFT JOIN subjects s ON s.id = t.subject_id AND s.user_id = t.user_id
     LEFT JOIN assignments a ON a.id = t.assignment_id AND a.user_id = t.user_id
     WHERE t.user_id = ?
     ORDER BY t.completed ASC,
       CASE t.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END ASC,
       CASE WHEN t.due_date = '' THEN '9999-99-99' ELSE t.due_date END ASC,
       t.id DESC`,
    [userId]
  );
  res.json(rows);
});

app.post('/api/todos', async (req, res) => {
  const userId = req.user.id;
  const {
    title,
    notes = '',
    dueDate = '',
    dueTime = '',
    priority = 'medium',
    category = 'College',
    semesterId = null,
    subjectId = null,
    assignmentId = null,
    resourceUrl = '',
  } = req.body || {};
  if (!title || !String(title).trim()) {
    return res.status(400).json({ error: 'Task title is required' });
  }
  const sem = semesterId ? await resolveUserSemester(userId, semesterId) : null;
  if (subjectId) {
    const sub = await verifyUserSubject(userId, subjectId);
    if (!sub) return res.status(404).json({ error: 'Subject not found' });
  }
  if (assignmentId) {
    const asg = await queryGet('SELECT id FROM assignments WHERE id = ? AND user_id = ?', [
      Number(assignmentId),
      userId,
    ]);
    if (!asg) return res.status(404).json({ error: 'Assignment not found' });
  }

  const info = await runSql(
    `INSERT INTO todos (user_id, title, notes, due_date, due_time, priority, category, semester_id, subject_id, assignment_id, resource_url, completed, completed_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, '', ?)`,
    [
      userId,
      String(title).trim(),
      notes,
      dueDate,
      dueTime,
      priority,
      category,
      sem ? sem.id : null,
      subjectId ? Number(subjectId) : null,
      assignmentId ? Number(assignmentId) : null,
      String(resourceUrl || '').trim(),
      new Date().toISOString(),
    ]
  );
  res.status(201).json(await queryGet('SELECT * FROM todos WHERE id = ?', [info.lastInsertRowid]));
});

app.patch('/api/todos/:id', async (req, res) => {
  const userId = req.user.id;
  const id = Number(req.params.id);
  const existing = await queryGet('SELECT * FROM todos WHERE id = ? AND user_id = ?', [id, userId]);
  if (!existing) return res.status(404).json({ error: 'Task not found' });
  const {
    title,
    notes,
    dueDate,
    dueTime,
    priority,
    category,
    semesterId,
    subjectId,
    assignmentId,
    resourceUrl,
    completed,
  } = req.body || {};
  const nextCompleted = completed !== undefined ? (completed ? 1 : 0) : existing.completed;
  const nextCompletedAt =
    completed !== undefined ? (completed ? new Date().toISOString() : '') : existing.completed_at;

  let nextSemId = existing.semester_id;
  if (semesterId !== undefined) {
    if (semesterId) {
      const sem = await resolveUserSemester(userId, semesterId);
      nextSemId = sem ? sem.id : null;
    } else {
      nextSemId = null;
    }
  }
  if (subjectId !== undefined && subjectId) {
    const sub = await verifyUserSubject(userId, subjectId);
    if (!sub) return res.status(404).json({ error: 'Subject not found' });
  }

  await runSql(
    `UPDATE todos
     SET title = ?, notes = ?, due_date = ?, due_time = ?, priority = ?, category = ?,
         semester_id = ?, subject_id = ?, assignment_id = ?, resource_url = ?, completed = ?, completed_at = ?
     WHERE id = ? AND user_id = ?`,
    [
      title ?? existing.title,
      notes ?? existing.notes,
      dueDate ?? existing.due_date,
      dueTime ?? existing.due_time,
      priority ?? existing.priority,
      category ?? existing.category,
      nextSemId,
      subjectId !== undefined ? (subjectId ? Number(subjectId) : null) : existing.subject_id,
      assignmentId !== undefined ? (assignmentId ? Number(assignmentId) : null) : existing.assignment_id,
      resourceUrl !== undefined ? String(resourceUrl).trim() : (existing.resource_url || ''),
      nextCompleted,
      nextCompletedAt,
      id,
      userId,
    ]
  );
  res.json(await queryGet('SELECT * FROM todos WHERE id = ?', [id]));
});

app.delete('/api/todos/:id', async (req, res) => {
  await runSql('DELETE FROM todos WHERE id = ? AND user_id = ?', [
    Number(req.params.id),
    req.user.id,
  ]);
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
  const userId = req.user.id;
  const today = req.query.today ? String(req.query.today) : toLocalDateStr(new Date());
  const [habits, logs] = await Promise.all([
    queryAll('SELECT * FROM habits WHERE user_id = ? ORDER BY id ASC', [userId]),
    queryAll(
      `SELECT hl.habit_id, hl.date
       FROM habit_logs hl
       JOIN habits h ON h.id = hl.habit_id
       WHERE h.user_id = ?
       ORDER BY hl.date DESC`,
      [userId]
    ),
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
  const userId = req.user.id;
  const { title, color = '#6366f1', targetPerWeek = 7 } = req.body || {};
  if (!title || !String(title).trim()) return res.status(400).json({ error: 'Habit title required' });
  const info = await runSql(
    'INSERT INTO habits (user_id, title, color, target_per_week, created_at) VALUES (?, ?, ?, ?, ?)',
    [userId, String(title).trim(), color, Number(targetPerWeek) || 7, new Date().toISOString()]
  );
  res.status(201).json(await queryGet('SELECT * FROM habits WHERE id = ?', [info.lastInsertRowid]));
});

app.delete('/api/habits/:id', async (req, res) => {
  await runSql('DELETE FROM habits WHERE id = ? AND user_id = ?', [
    Number(req.params.id),
    req.user.id,
  ]);
  res.json({ ok: true });
});

app.post('/api/habits/:id/toggle', async (req, res) => {
  const userId = req.user.id;
  const habitId = Number(req.params.id);
  const habit = await queryGet('SELECT id FROM habits WHERE id = ? AND user_id = ?', [
    habitId,
    userId,
  ]);
  if (!habit) return res.status(404).json({ error: 'Habit not found' });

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
app.get('/api/goals', async (req, res) => {
  const userId = req.user.id;
  const [goals, milestones] = await Promise.all([
    queryAll('SELECT * FROM goals WHERE user_id = ? ORDER BY pinned DESC, status ASC, id DESC', [
      userId,
    ]),
    queryAll(
      `SELECT gm.*
       FROM goal_milestones gm
       JOIN goals g ON g.id = gm.goal_id
       WHERE g.user_id = ?
       ORDER BY gm.sort_order ASC, gm.id ASC`,
      [userId]
    ),
  ]);
  const mMap = {};
  for (const m of milestones) {
    if (!mMap[m.goal_id]) mMap[m.goal_id] = [];
    mMap[m.goal_id].push(m);
  }
  res.json(goals.map((g) => ({ ...g, milestones: mMap[g.id] || [] })));
});

app.post('/api/goals', async (req, res) => {
  const userId = req.user.id;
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

  const sem = semesterId ? await resolveUserSemester(userId, semesterId) : null;

  const goalId = await withTransaction(async (tx) => {
    const info = await runSql(
      `INSERT INTO goals (user_id, title, description, horizon, category, semester_id, target_date, progress, status, pinned, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`,
      [
        userId,
        String(title).trim(),
        description,
        horizon,
        category,
        sem ? sem.id : null,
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
  const userId = req.user.id;
  const id = Number(req.params.id);
  const existing = await queryGet('SELECT * FROM goals WHERE id = ? AND user_id = ?', [id, userId]);
  if (!existing) return res.status(404).json({ error: 'Goal not found' });

  const { title, description, horizon, category, semesterId, targetDate, progress, status, pinned } = req.body || {};
  const nextProgress = progress !== undefined ? Math.max(0, Math.min(100, Number(progress))) : existing.progress;
  const nextStatus = status ?? (nextProgress === 100 ? 'completed' : existing.status);

  let nextSemId = existing.semester_id;
  if (semesterId !== undefined) {
    if (semesterId) {
      const sem = await resolveUserSemester(userId, semesterId);
      nextSemId = sem ? sem.id : null;
    } else {
      nextSemId = null;
    }
  }

  await runSql(
    `UPDATE goals
     SET title = ?, description = ?, horizon = ?, category = ?, semester_id = ?,
         target_date = ?, progress = ?, status = ?, pinned = ?
     WHERE id = ? AND user_id = ?`,
    [
      title ?? existing.title,
      description ?? existing.description,
      horizon ?? existing.horizon,
      category ?? existing.category,
      nextSemId,
      targetDate ?? existing.target_date,
      nextProgress,
      nextStatus,
      pinned !== undefined ? (pinned ? 1 : 0) : existing.pinned,
      id,
      userId,
    ]
  );
  const updated = await queryGet('SELECT * FROM goals WHERE id = ?', [id]);
  const ms = await queryAll('SELECT * FROM goal_milestones WHERE goal_id = ? ORDER BY sort_order ASC, id ASC', [id]);
  res.json({ ...updated, milestones: ms });
});

app.delete('/api/goals/:id', async (req, res) => {
  await runSql('DELETE FROM goals WHERE id = ? AND user_id = ?', [
    Number(req.params.id),
    req.user.id,
  ]);
  res.json({ ok: true });
});

app.post('/api/goals/:id/milestones', async (req, res) => {
  const userId = req.user.id;
  const goalId = Number(req.params.id);
  const goal = await queryGet('SELECT id FROM goals WHERE id = ? AND user_id = ?', [goalId, userId]);
  if (!goal) return res.status(404).json({ error: 'Goal not found' });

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
  const userId = req.user.id;
  const id = Number(req.params.id);
  const existing = await queryGet(
    `SELECT gm.* FROM goal_milestones gm JOIN goals g ON g.id = gm.goal_id WHERE gm.id = ? AND g.user_id = ?`,
    [id, userId]
  );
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
  const userId = req.user.id;
  const id = Number(req.params.id);
  const existing = await queryGet(
    `SELECT gm.* FROM goal_milestones gm JOIN goals g ON g.id = gm.goal_id WHERE gm.id = ? AND g.user_id = ?`,
    [id, userId]
  );
  if (!existing) return res.status(404).json({ error: 'Milestone not found' });
  await runSql('DELETE FROM goal_milestones WHERE id = ?', [id]);
  await recalcGoalProgress(existing.goal_id);
  res.json({ ok: true });
});

// ---------------- TRANSACTIONS (EXPENSE & INCOME TRACKER) ----------------
app.get('/api/transactions/export/xlsx', async (req, res) => {
  const userId = req.user.id;
  const scopeRaw = String(req.query.scope || 'all').toLowerCase();
  const scope = scopeRaw === 'month' || scopeRaw === 'range' ? scopeRaw : 'all';
  const month = req.query.month ? String(req.query.month).trim() : '';
  const from = req.query.from ? String(req.query.from).trim() : '';
  const to = req.query.to ? String(req.query.to).trim() : '';

  let rows = [];
  let scopeLabel = 'All Time';
  let fileSlug = 'all-time';
  let monthCountOverride = null;

  if (scope === 'month') {
    if (!/^\d{4}-\d{2}$/.test(month)) {
      return res.status(400).json({ error: 'Valid YYYY-MM month is required' });
    }
    rows = await queryAll(
      'SELECT * FROM transactions WHERE user_id = ? AND date LIKE ? ORDER BY date ASC, id ASC',
      [userId, `${month}-%`]
    );
    const [yy, mm] = month.split('-').map(Number);
    scopeLabel = new Date(yy, mm - 1, 1).toLocaleDateString('en-IN', {
      month: 'long',
      year: 'numeric',
    });
    fileSlug = month;
    monthCountOverride = 1;
  } else if (scope === 'range') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to) {
      return res.status(400).json({ error: 'Valid from/to YYYY-MM-DD date range is required' });
    }
    rows = await queryAll(
      'SELECT * FROM transactions WHERE user_id = ? AND date >= ? AND date <= ? ORDER BY date ASC, id ASC',
      [userId, from, to]
    );
    scopeLabel = `${from} to ${to}`;
    fileSlug = `${from}-to-${to}`;
  } else {
    rows = await queryAll(
      'SELECT * FROM transactions WHERE user_id = ? ORDER BY date ASC, id ASC',
      [userId]
    );
    if (rows.length > 0) {
      const firstDate = String(rows[0].date || '').slice(0, 10);
      const lastDate = String(rows[rows.length - 1].date || '').slice(0, 10);
      scopeLabel = firstDate && lastDate ? `All Time (${firstDate} to ${lastDate})` : 'All Time';
    }
  }

  const settings = await readSettingsObject(userId);
  const buffer = await buildExpenseWorkbookBuffer({
    transactions: rows,
    settings,
    scopeLabel,
    userName: req.user.displayName || settings.userName || 'Student',
    monthCountOverride,
  });

  const safeSlug = fileSlug.replace(/[^a-zA-Z0-9._-]/g, '-');
  res.setHeader(
    'Content-Type',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  );
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="dayos-expense-report-${safeSlug}.xlsx"`
  );
  res.setHeader('Cache-Control', 'no-store');
  res.send(buffer);
});

app.get('/api/transactions', async (req, res) => {
  const userId = req.user.id;
  const month = req.query.month ? String(req.query.month) : null;
  const rows = month
    ? await queryAll(
        'SELECT * FROM transactions WHERE user_id = ? AND date LIKE ? ORDER BY date DESC, id DESC',
        [userId, `${month}-%`]
      )
    : await queryAll('SELECT * FROM transactions WHERE user_id = ? ORDER BY date DESC, id DESC LIMIT 500', [
        userId,
      ]);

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
  const userId = req.user.id;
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
    `INSERT INTO transactions (user_id, type, amount, category, title, payment_mode, date, notes, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      userId,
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
  const userId = req.user.id;
  const id = Number(req.params.id);
  const existing = await queryGet('SELECT * FROM transactions WHERE id = ? AND user_id = ?', [
    id,
    userId,
  ]);
  if (!existing) return res.status(404).json({ error: 'Transaction not found' });
  const { type, amount, category, title, paymentMode, date, notes } = req.body || {};
  await runSql(
    `UPDATE transactions SET type = ?, amount = ?, category = ?, title = ?, payment_mode = ?, date = ?, notes = ? WHERE id = ? AND user_id = ?`,
    [
      type ?? existing.type,
      amount !== undefined ? Number(amount) : existing.amount,
      category ?? existing.category,
      title ?? existing.title,
      paymentMode ?? existing.payment_mode,
      date ?? existing.date,
      notes ?? existing.notes,
      id,
      userId,
    ]
  );
  res.json(await queryGet('SELECT * FROM transactions WHERE id = ?', [id]));
});

app.delete('/api/transactions/:id', async (req, res) => {
  await runSql('DELETE FROM transactions WHERE id = ? AND user_id = ?', [
    Number(req.params.id),
    req.user.id,
  ]);
  res.json({ ok: true });
});

// ---------------- EXAMS & MARKS TRACKER ----------------
app.get('/api/exams', async (req, res) => {
  const userId = req.user.id;
  const sem = await resolveUserSemester(userId, req.query.semesterId);
  if (!sem) return res.json([]);
  const rows = await queryAll(
    `SELECT e.*, s.name as subject_name, s.code as subject_code, s.color as subject_color
     FROM exams e
     JOIN subjects s ON s.id = e.subject_id
     WHERE e.user_id = ? AND e.semester_id = ?
     ORDER BY e.date ASC, e.start_time ASC`,
    [userId, sem.id]
  );
  res.json(rows.map((r) => ({ ...r, semester_id: sem.sem_number })));
});

app.post('/api/exams', async (req, res) => {
  const userId = req.user.id;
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

  const sem = await resolveUserSemester(userId, semesterId);
  if (!sem) return res.status(404).json({ error: 'Semester not found' });
  if (!subjectId || !date || !startTime || !endTime) {
    return res.status(400).json({ error: 'subjectId, date, startTime, and endTime are required' });
  }
  const sub = await verifyUserSubject(userId, subjectId);
  if (!sub) return res.status(404).json({ error: 'Subject not found' });

  const info = await runSql(
    `INSERT INTO exams
     (user_id, semester_id, subject_id, exam_type, title, date, start_time, end_time, room, max_marks, obtained_marks, replace_mode, notes, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      userId,
      sem.id,
      sub.id,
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

  const created = await queryGet(
    `SELECT e.*, s.name as subject_name, s.code as subject_code, s.color as subject_color
     FROM exams e JOIN subjects s ON s.id = e.subject_id WHERE e.id = ?`,
    [info.lastInsertRowid]
  );
  res.status(201).json({ ...created, semester_id: sem.sem_number });
});

app.post('/api/exams/import', async (req, res) => {
  const userId = req.user.id;
  const { semesterId, items = [] } = req.body || {};
  const sem = await resolveUserSemester(userId, semesterId);
  if (!sem) return res.status(404).json({ error: 'Semester not found' });
  if (!Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ error: 'No exam items provided' });
  }

  const defaultTarget = Number(await getUserSetting(userId, 'default_attendance_target', '75'));

  const createdCount = await withTransaction(async (tx) => {
    const existingSubjects = await queryAll(
      'SELECT * FROM subjects WHERE user_id = ? AND semester_id = ?',
      [userId, sem.id],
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
          `INSERT INTO subjects (user_id, semester_id, code, name, instructor, color, target_pct, credits, created_at)
           VALUES (?, ?, ?, ?, '', ?, ?, 4, ?)`,
          [userId, sem.id, code, name || code, color, defaultTarget, new Date().toISOString()],
          tx
        );
        sub = { id: info.lastInsertRowid, code, name: name || code };
        existingSubjects.push(sub);
      }

      await runSql(
        `INSERT INTO exams
         (user_id, semester_id, subject_id, exam_type, title, date, start_time, end_time, room, max_marks, obtained_marks, replace_mode, notes, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          userId,
          sem.id,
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
  const userId = req.user.id;
  const id = Number(req.params.id);
  const existing = await queryGet('SELECT * FROM exams WHERE id = ? AND user_id = ?', [id, userId]);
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

  if (subjectId !== undefined) {
    const sub = await verifyUserSubject(userId, subjectId);
    if (!sub) return res.status(404).json({ error: 'Subject not found' });
  }

  await runSql(
    `UPDATE exams
     SET subject_id = ?, exam_type = ?, title = ?, date = ?, start_time = ?, end_time = ?,
         room = ?, max_marks = ?, obtained_marks = ?, replace_mode = ?, notes = ?
     WHERE id = ? AND user_id = ?`,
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
      userId,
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
  await runSql('DELETE FROM exams WHERE id = ? AND user_id = ?', [
    Number(req.params.id),
    req.user.id,
  ]);
  res.json({ ok: true });
});

// ---------------- SLEEP & WAKEUP TRACKER ----------------
function computeDurationMins(sleepAt, wakeAt) {
  if (!sleepAt || !wakeAt) return 0;
  return Math.max(0, Math.round((new Date(wakeAt).getTime() - new Date(sleepAt).getTime()) / 60000));
}

function buildSleepResponse({ activeSessionRow, logs, morningMissed, targetHours, webhookToken }) {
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

  return {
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
  };
}

app.get('/api/sleep', async (req, res) => {
  const userId = req.user.id;
  const [sem, settingsMap, activeSessionRow, logs] = await Promise.all([
    resolveUserSemester(userId, req.query.semesterId),
    getUserSettingsMap(userId),
    queryGet("SELECT * FROM sleep_logs WHERE user_id = ? AND wake_at = '' ORDER BY id DESC LIMIT 1", [
      userId,
    ]),
    queryAll('SELECT * FROM sleep_logs WHERE user_id = ? ORDER BY sleep_at DESC, id DESC LIMIT 60', [
      userId,
    ]),
  ]);
  const targetHours = Number(settingsMap.sleep_target_hours ?? '7.5') || 7.5;
  const webhookToken = settingsMap.sleep_webhook_token ?? '';
  const morningMissed = sem
    ? await queryAll(
        `SELECT a.date, s.code, s.name
         FROM attendance_logs a
         JOIN subjects s ON s.id = a.subject_id
         WHERE a.user_id = ? AND a.semester_id = ? AND a.status = 'missed' AND a.start_time != '' AND a.start_time < '10:30'`,
        [userId, sem.id]
      )
    : [];

  res.json(buildSleepResponse({ activeSessionRow, logs, morningMissed, targetHours, webhookToken }));
});

app.post('/api/sleep/toggle', async (req, res) => {
  const userId = req.user.id;
  const now = new Date();
  const nowIso = now.toISOString();
  const todayLocal = toLocalDateStr(now);

  if (event === 'sleep' || event === 'sleep_ping' || event === 'wake') {
    recordServerAuthOrWebhookEvent({
      userId,
      eventType: 'webhook',
      action: 'sleep_webhook_triggered',
      route: '/api/sleep/webhook',
      method: 'POST',
      statusCode: 200,
      ipAddress: getClientIp(req),
      userAgent: req.headers['user-agent'] || '',
      meta: { event, source },
    });
  }

  const openSession = await queryGet(
    "SELECT * FROM sleep_logs WHERE user_id = ? AND wake_at = '' ORDER BY id DESC LIMIT 1",
    [userId]
  );

  if (openSession) {
    const durMins = computeDurationMins(openSession.sleep_at, nowIso);
    await runSql(
      'UPDATE sleep_logs SET wake_at = ?, duration_mins = ?, wake_date = ? WHERE id = ? AND user_id = ?',
      [nowIso, durMins, todayLocal, openSession.id, userId]
    );
    return res.json({ action: 'woke_up', id: openSession.id, durationMins: durMins });
  }

  const info = await runSql(
    "INSERT INTO sleep_logs (user_id, sleep_at, wake_at, duration_mins, wake_date, source, notes, created_at) VALUES (?, ?, '', 0, '', 'manual', '', ?)",
    [userId, nowIso, nowIso]
  );
  res.status(201).json({ action: 'started_sleep', id: info.lastInsertRowid });
});

app.post('/api/sleep', async (req, res) => {
  const userId = req.user.id;
  const { sleepAt, wakeAt = '', quality = null, notes = '' } = req.body || {};
  if (!sleepAt) return res.status(400).json({ error: 'sleepAt is required' });
  const durMins = wakeAt ? computeDurationMins(sleepAt, wakeAt) : 0;
  const wakeDate = wakeAt ? toLocalDateStr(new Date(wakeAt)) : '';
  const info = await runSql(
    'INSERT INTO sleep_logs (user_id, sleep_at, wake_at, duration_mins, wake_date, source, quality, notes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [
      userId,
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
  const userId = req.user.id;
  const id = Number(req.params.id);
  const existing = await queryGet('SELECT * FROM sleep_logs WHERE id = ? AND user_id = ?', [
    id,
    userId,
  ]);
  if (!existing) return res.status(404).json({ error: 'Sleep log not found' });

  const nextSleep = req.body?.sleepAt ?? existing.sleep_at;
  const nextWake = req.body?.wakeAt !== undefined ? req.body.wakeAt : existing.wake_at;
  const durMins = nextWake ? computeDurationMins(nextSleep, nextWake) : 0;
  const wakeDate = nextWake ? toLocalDateStr(new Date(nextWake)) : '';

  await runSql(
    'UPDATE sleep_logs SET sleep_at = ?, wake_at = ?, duration_mins = ?, wake_date = ?, quality = ?, notes = ? WHERE id = ? AND user_id = ?',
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
      userId,
    ]
  );
  res.json(await queryGet('SELECT * FROM sleep_logs WHERE id = ?', [id]));
});

app.delete('/api/sleep/:id', async (req, res) => {
  await runSql('DELETE FROM sleep_logs WHERE id = ? AND user_id = ?', [
    Number(req.params.id),
    req.user.id,
  ]);
  res.json({ ok: true });
});

app.post('/api/sleep/regenerate-token', async (req, res) => {
  const nextToken = crypto.randomBytes(18).toString('hex');
  await setUserSetting(req.user.id, 'sleep_webhook_token', nextToken);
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

async function ensureSubjectFoldersInDb(userId, semesterId, subjectId, folderPath, tx = null) {
  const normalized = normalizeFolderPath(folderPath);
  if (!normalized) return '';
  const parts = normalized.split('/');
  const now = new Date().toISOString();
  let acc = '';
  for (const part of parts) {
    acc = acc ? `${acc}/${part}` : part;
    await runSql(
      `INSERT OR IGNORE INTO subject_folders (user_id, semester_id, subject_id, folder_path, created_at)
       VALUES (?, ?, ?, ?, ?)`,
      [userId, semesterId, subjectId, acc, now],
      tx
    );
  }
  return normalized;
}

function getAssignmentFolderDir(userId, semNumber, subject, folderPath) {
  const parts = [
    `user-${userId}`,
    `sem-${semNumber}`,
    subjectFolderSegment(subject),
    ...(folderPath ? folderPath.split('/') : []),
  ];
  return parts.join('/');
}

async function fetchAssignmentById(id, userId) {
  const row = await queryGet(
    `SELECT a.*, s.name as subject_name, s.code as subject_code, s.color as subject_color
     FROM assignments a
     JOIN subjects s ON s.id = a.subject_id
     WHERE a.id = ? AND a.user_id = ?`,
    [id, userId]
  );
  if (!row) return null;
  const files = await queryAll(
    `SELECT * FROM subject_files WHERE assignment_id = ? AND user_id = ? ORDER BY created_at DESC, id DESC`,
    [id, userId]
  );
  return { ...row, files, fileCount: files.length };
}

app.get('/api/assignments', async (req, res) => {
  const userId = req.user.id;
  const sem = await resolveUserSemester(userId, req.query.semesterId);
  if (!sem) return res.json([]);
  const subjectId = req.query.subjectId ? Number(req.query.subjectId) : null;

  let query = `
    SELECT a.*, s.name as subject_name, s.code as subject_code, s.color as subject_color
    FROM assignments a
    JOIN subjects s ON s.id = a.subject_id
    WHERE a.user_id = ? AND a.semester_id = ?
  `;
  const params = [userId, sem.id];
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
      `SELECT * FROM subject_files WHERE user_id = ? AND semester_id = ? AND assignment_id IS NOT NULL ORDER BY created_at DESC, id DESC`,
      [userId, sem.id]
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
      return { ...r, semester_id: sem.sem_number, files: attached, fileCount: attached.length };
    })
  );
});

app.post('/api/assignments', async (req, res) => {
  const userId = req.user.id;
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
    syllabusPs = '',
    isSelected = true,
    createFolder = true,
  } = req.body || {};

  const sem = await resolveUserSemester(userId, semesterId);
  if (!sem) return res.status(404).json({ error: 'Semester not found' });
  if (!subjectId || !title || !String(title).trim()) {
    return res.status(400).json({ error: 'subjectId and title are required' });
  }

  const subject = await verifyUserSubject(userId, subjectId);
  if (!subject) return res.status(404).json({ error: 'Subject not found' });

  const cleanStatus = VALID_ASSIGNMENT_STATUSES.includes(status) ? status : 'pending';
  const cleanPriority = VALID_ASSIGNMENT_PRIORITIES.includes(priority) ? priority : 'medium';
  const now = new Date().toISOString();
  const submittedAt = cleanStatus === 'submitted' || cleanStatus === 'graded' ? now : '';

  const info = await runSql(
    `INSERT INTO assignments
     (user_id, semester_id, subject_id, title, description, assignment_type, status, priority, due_date, due_time,
      max_marks, obtained_marks, submission_url, submitted_at, notes, syllabus_ps, is_selected, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      userId,
      sem.id,
      subject.id,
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
      String(syllabusPs || '').trim(),
      isSelected ? 1 : 0,
      now,
      now,
    ]
  );

  if (createFolder) {
    const folderPath = normalizeFolderPath(`Assignments/${sanitizeSegment(title, 'Assignment')}`);
    await ensureSubjectFoldersInDb(userId, sem.id, subject.id, folderPath);
    try {
      const absDir = resolveSafeFilePath(
        getAssignmentFolderDir(userId, sem.sem_number, subject, folderPath)
      );
      fs.mkdirSync(absDir, { recursive: true });
    } catch {}
  }

  const created = await fetchAssignmentById(info.lastInsertRowid, userId);
  res.status(201).json({ ...created, semester_id: sem.sem_number });
});

app.patch('/api/assignments/:id', async (req, res) => {
  const userId = req.user.id;
  const id = Number(req.params.id);
  const existing = await queryGet('SELECT * FROM assignments WHERE id = ? AND user_id = ?', [
    id,
    userId,
  ]);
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
    syllabusPs,
    isSelected,
  } = req.body || {};

  if (subjectId !== undefined) {
    const sub = await verifyUserSubject(userId, subjectId);
    if (!sub) return res.status(404).json({ error: 'Subject not found' });
  }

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
         submitted_at = ?, notes = ?, syllabus_ps = ?, is_selected = ?, updated_at = ?
     WHERE id = ? AND user_id = ?`,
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
      syllabusPs !== undefined ? String(syllabusPs) : (existing.syllabus_ps || ''),
      isSelected !== undefined ? (isSelected ? 1 : 0) : (existing.is_selected ?? 1),
      now,
      id,
      userId,
    ]
  );

  res.json(await fetchAssignmentById(id, userId));
});

app.post('/api/assignments/bulk-select', async (req, res) => {
  const userId = req.user.id;
  const { semesterId, selectedIds = [], scopeIds = [] } = req.body || {};
  const sem = await resolveUserSemester(userId, semesterId);
  if (!sem) return res.status(404).json({ error: 'Semester not found' });
  const selectedSet = new Set(Array.isArray(selectedIds) ? selectedIds.map(Number) : []);
  const scopeSet = new Set(Array.isArray(scopeIds) ? scopeIds.map(Number) : []);
  if (scopeSet.size === 0) return res.json({ ok: true, updated: 0 });

  const now = new Date().toISOString();
  let updated = 0;
  await withTransaction(async (tx) => {
    for (const id of scopeSet) {
      const val = selectedSet.has(id) ? 1 : 0;
      const r = await runSql(
        'UPDATE assignments SET is_selected = ?, updated_at = ? WHERE id = ? AND user_id = ? AND semester_id = ?',
        [val, now, id, userId, sem.id],
        tx
      );
      updated += r.changes;
    }
  });
  res.json({ ok: true, updated });
});

app.delete('/api/assignments/:id', async (req, res) => {
  const userId = req.user.id;
  const id = Number(req.params.id);
  const existing = await queryGet('SELECT * FROM assignments WHERE id = ? AND user_id = ?', [
    id,
    userId,
  ]);
  if (!existing) return res.status(404).json({ error: 'Assignment not found' });

  const deleteFiles = req.query.deleteFiles === 'true';
  if (deleteFiles) {
    const attached = await queryAll(
      'SELECT * FROM subject_files WHERE assignment_id = ? AND user_id = ?',
      [id, userId]
    );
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
    await runSql('DELETE FROM subject_files WHERE assignment_id = ? AND user_id = ?', [id, userId]);
  }

  await runSql('DELETE FROM assignments WHERE id = ? AND user_id = ?', [id, userId]);
  res.json({ ok: true });
});

app.get('/api/files', async (req, res) => {
  const userId = req.user.id;
  const sem = await resolveUserSemester(userId, req.query.semesterId);
  if (!sem) {
    return res.json({
      storageMode: isS3Configured() ? 's3' : isTurso ? 'turso' : 'local',
      rootPath: path.join(FILES_ROOT, `user-${userId}`),
      files: [],
      folders: [],
    });
  }
  const subjectId = req.query.subjectId ? Number(req.query.subjectId) : null;
  const assignmentId = req.query.assignmentId ? Number(req.query.assignmentId) : null;

  let fileSql = `
    SELECT f.*, s.name as subject_name, s.code as subject_code, s.color as subject_color,
           a.title as assignment_title
    FROM subject_files f
    JOIN subjects s ON s.id = f.subject_id
    LEFT JOIN assignments a ON a.id = f.assignment_id
    WHERE f.user_id = ? AND f.semester_id = ?
  `;
  const fileParams = [userId, sem.id];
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
    WHERE sf.user_id = ? AND sf.semester_id = ?
  `;
  const folderParams = [userId, sem.id];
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
    rootPath: path.join(FILES_ROOT, `user-${userId}`, `sem-${sem.sem_number}`),
    files: files.map((f) => ({ ...f, semester_id: sem.sem_number })),
    folders: folders.map((f) => ({ ...f, semester_id: sem.sem_number })),
  });
});

app.post('/api/files/folders', async (req, res) => {
  const userId = req.user.id;
  const { semesterId, subjectId, folderPath } = req.body || {};
  const sem = await resolveUserSemester(userId, semesterId);
  if (!sem) return res.status(404).json({ error: 'Semester not found' });
  if (!subjectId || !folderPath || !String(folderPath).trim()) {
    return res.status(400).json({ error: 'subjectId and folderPath are required' });
  }
  const subject = await verifyUserSubject(userId, subjectId);
  if (!subject) return res.status(404).json({ error: 'Subject not found' });

  const normalized = await ensureSubjectFoldersInDb(userId, sem.id, subject.id, folderPath);
  if (!normalized) return res.status(400).json({ error: 'Invalid folder path' });

  try {
    const absDir = resolveSafeFilePath(
      getAssignmentFolderDir(userId, sem.sem_number, subject, normalized)
    );
    fs.mkdirSync(absDir, { recursive: true });
  } catch {}

  res.status(201).json({ ok: true, folderPath: normalized });
});

app.delete('/api/files/folders', async (req, res) => {
  const userId = req.user.id;
  const sem = await resolveUserSemester(userId, req.query.semesterId || req.body?.semesterId);
  if (!sem) return res.status(404).json({ error: 'Semester not found' });
  const subjectId = Number(req.query.subjectId || req.body?.subjectId);
  const rawFolder = req.query.folderPath ?? req.body?.folderPath;
  const recursive = String(req.query.recursive ?? req.body?.recursive ?? 'false') === 'true';

  if (!subjectId || !rawFolder) {
    return res.status(400).json({ error: 'subjectId and folderPath are required' });
  }
  const normalized = normalizeFolderPath(rawFolder);
  if (!normalized) return res.status(400).json({ error: 'Cannot delete root folder' });

  const subject = await verifyUserSubject(userId, subjectId);
  if (!subject) return res.status(404).json({ error: 'Subject not found' });

  const filesInside = await queryAll(
    `SELECT * FROM subject_files
     WHERE user_id = ? AND semester_id = ? AND subject_id = ?
       AND (folder_path = ? OR folder_path LIKE ?)`,
    [userId, sem.id, subject.id, normalized, `${normalized}/%`]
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
     WHERE user_id = ? AND semester_id = ? AND subject_id = ? AND (folder_path = ? OR folder_path LIKE ?)`,
    [userId, sem.id, subject.id, normalized, `${normalized}/%`]
  );
  await runSql(
    `DELETE FROM subject_folders
     WHERE user_id = ? AND semester_id = ? AND subject_id = ? AND (folder_path = ? OR folder_path LIKE ?)`,
    [userId, sem.id, subject.id, normalized, `${normalized}/%`]
  );

  try {
    const absDir = resolveSafeFilePath(
      getAssignmentFolderDir(userId, sem.sem_number, subject, normalized)
    );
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
  const userId = req.user.id;
  const uploadedFiles = req.files || [];
  if (!Array.isArray(uploadedFiles) || uploadedFiles.length === 0) {
    return res.status(400).json({ error: 'No files uploaded' });
  }

  const sem = await resolveUserSemester(userId, req.body?.semesterId);
  if (!sem) return res.status(404).json({ error: 'Semester not found' });
  const subjectId = Number(req.body?.subjectId);
  const assignmentId = req.body?.assignmentId ? Number(req.body.assignmentId) : null;
  const kind = VALID_FILE_KINDS.includes(req.body?.kind) ? req.body.kind : 'resource';
  const notes = String(req.body?.notes || '').trim();

  if (!subjectId) {
    return res.status(400).json({ error: 'subjectId is required' });
  }
  const subject = await verifyUserSubject(userId, subjectId);
  if (!subject) return res.status(404).json({ error: 'Subject not found' });

  let assignment = null;
  if (assignmentId) {
    assignment = await queryGet('SELECT * FROM assignments WHERE id = ? AND user_id = ?', [
      assignmentId,
      userId,
    ]);
    if (!assignment) return res.status(404).json({ error: 'Assignment not found' });
  }

  let folderPath = normalizeFolderPath(req.body?.folderPath || '');
  if (!folderPath && assignment) {
    folderPath = normalizeFolderPath(`Assignments/${sanitizeSegment(assignment.title, 'Assignment')}`);
  }

  if (folderPath) {
    await ensureSubjectFoldersInDb(userId, sem.id, subject.id, folderPath);
  }

  const relDir = getAssignmentFolderDir(userId, sem.sem_number, subject, folderPath);
  try {
    const absDir = resolveSafeFilePath(relDir);
    fs.mkdirSync(absDir, { recursive: true });
  } catch {}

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
         (user_id, semester_id, subject_id, assignment_id, folder_path, original_name, stored_path, mime_type, size_bytes, kind, notes, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          userId,
          sem.id,
          subject.id,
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
    created.push({ ...row, semester_id: sem.sem_number });
  }

  res.status(201).json({ ok: true, files: created });
});

app.get('/api/files/:id/content', async (req, res) => {
  const userId = req.user.id;
  const id = Number(req.params.id);
  const file = await queryGet('SELECT * FROM subject_files WHERE id = ? AND user_id = ?', [
    id,
    userId,
  ]);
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

app.put('/api/files/:id/content', async (req, res) => {
  const userId = req.user.id;
  const id = Number(req.params.id);
  const existing = await queryGet('SELECT * FROM subject_files WHERE id = ? AND user_id = ?', [
    id,
    userId,
  ]);
  if (!existing) return res.status(404).json({ error: 'File not found' });

  const isNotebook =
    /\.ipynb$/i.test(existing.original_name) ||
    existing.mime_type === 'application/x-ipynb+json';
  const isTextEditable =
    isNotebook ||
    existing.mime_type.startsWith('text/') ||
    existing.mime_type === 'application/json' ||
    /\.(py|txt|md|json|csv|tsv|js|ts|sql|yaml|yml)$/i.test(existing.original_name);
  if (!isTextEditable) {
    return res.status(400).json({ error: 'Inline content updates are only supported for notebooks and text files.' });
  }

  const rawText = typeof req.body?.content === 'string' ? req.body.content : '';
  const buf = Buffer.from(rawText, 'utf8');
  if (buf.length > 25 * 1024 * 1024) {
    return res.status(400).json({ error: 'Updated file exceeds the 25 MB size limit.' });
  }
  if (isNotebook) {
    let parsed;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      return res.status(400).json({ error: 'Notebook content must be valid JSON.' });
    }
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.cells)) {
      return res.status(400).json({ error: 'Notebook JSON must contain a cells array.' });
    }
  }

  const absPath = resolveSafeFilePath(existing.stored_path);
  try {
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    await fs.promises.writeFile(absPath, buf);
  } catch {
    // Ephemeral/read-only local disk fallback
  }

  const useS3 = isS3Configured();
  if (useS3) {
    await s3PutObject(
      existing.stored_path,
      buf,
      existing.mime_type || 'application/octet-stream'
    );
  }

  await withTransaction(async (tx) => {
    await runSql(
      'UPDATE subject_files SET size_bytes = ? WHERE id = ? AND user_id = ?',
      [buf.length, id, userId],
      tx
    );
    if (!useS3) {
      await runSql('DELETE FROM subject_file_chunks WHERE file_id = ?', [id], tx);
      if (buf.length === 0) {
        await runSql(
          'INSERT INTO subject_file_chunks (file_id, chunk_index, data) VALUES (?, 0, ?)',
          [id, new Uint8Array(0)],
          tx
        );
      } else {
        let idx = 0;
        for (let offset = 0; offset < buf.length; offset += CHUNK_SIZE_BYTES) {
          const slice = new Uint8Array(buf.subarray(offset, offset + CHUNK_SIZE_BYTES));
          await runSql(
            'INSERT INTO subject_file_chunks (file_id, chunk_index, data) VALUES (?, ?, ?)',
            [id, idx++, slice],
            tx
          );
        }
      }
    }
  });

  const updated = await queryGet(
    `SELECT f.*, s.name as subject_name, s.code as subject_code, s.color as subject_color,
            a.title as assignment_title
     FROM subject_files f
     JOIN subjects s ON s.id = f.subject_id
     LEFT JOIN assignments a ON a.id = f.assignment_id
     WHERE f.id = ?`,
    [id]
  );
  res.json(updated);
});

app.patch('/api/files/:id', async (req, res) => {
  const userId = req.user.id;
  const id = Number(req.params.id);
  const existing = await queryGet('SELECT * FROM subject_files WHERE id = ? AND user_id = ?', [
    id,
    userId,
  ]);
  if (!existing) return res.status(404).json({ error: 'File not found' });

  const subject = await verifyUserSubject(userId, existing.subject_id);
  const sem = await queryGet('SELECT sem_number FROM semesters WHERE id = ?', [
    existing.semester_id,
  ]);
  const semNum = sem?.sem_number || 1;
  const { originalName, folderPath, assignmentId, kind, notes } = req.body || {};

  if (assignmentId !== undefined && assignmentId) {
    const asg = await queryGet('SELECT id FROM assignments WHERE id = ? AND user_id = ?', [
      Number(assignmentId),
      userId,
    ]);
    if (!asg) return res.status(404).json({ error: 'Assignment not found' });
  }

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
      await ensureSubjectFoldersInDb(userId, existing.semester_id, existing.subject_id, nextFolder);
    }
    const newRelDir = getAssignmentFolderDir(userId, semNum, subject, nextFolder);
    const baseDiskName = path.basename(existing.stored_path);
    nextStoredPath = `${newRelDir}/${baseDiskName}`;
    try {
      const newAbsDir = resolveSafeFilePath(newRelDir);
      fs.mkdirSync(newAbsDir, { recursive: true });
      const oldAbs = resolveSafeFilePath(existing.stored_path);
      const newAbs = resolveSafeFilePath(nextStoredPath);
      if (fs.existsSync(oldAbs) && oldAbs !== newAbs) {
        fs.renameSync(oldAbs, newAbs);
      }
    } catch {}
  } else if (nextFolder) {
    await ensureSubjectFoldersInDb(userId, existing.semester_id, existing.subject_id, nextFolder);
  }

  await runSql(
    `UPDATE subject_files
     SET original_name = ?, folder_path = ?, stored_path = ?, assignment_id = ?, kind = ?, notes = ?
     WHERE id = ? AND user_id = ?`,
    [nextName, nextFolder, nextStoredPath, nextAssignmentId, nextKind, nextNotes, id, userId]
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
  const userId = req.user.id;
  const id = Number(req.params.id);
  const existing = await queryGet('SELECT * FROM subject_files WHERE id = ? AND user_id = ?', [
    id,
    userId,
  ]);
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

  await runSql('DELETE FROM subject_files WHERE id = ? AND user_id = ?', [id, userId]);
  res.json({ ok: true });
});

// ---------------- EXPORT / IMPORT BACKUP (PER USER) ----------------
app.get('/api/export', async (req, res) => {
  const userId = req.user.id;
  const [
    settings,
    semesters,
    subjects,
    timetable_slots,
    timetable_slot_overrides,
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
    classroom_course_settings,
  ] = await Promise.all([
    readSettingsObject(userId),
    queryAll('SELECT * FROM semesters WHERE user_id = ? ORDER BY sem_number ASC', [userId]),
    queryAll('SELECT * FROM subjects WHERE user_id = ? ORDER BY id ASC', [userId]),
    queryAll('SELECT * FROM timetable_slots WHERE user_id = ? ORDER BY id ASC', [userId]),
    queryAll('SELECT * FROM timetable_slot_overrides WHERE user_id = ? ORDER BY id ASC', [userId]),
    queryAll('SELECT * FROM attendance_logs WHERE user_id = ? ORDER BY id ASC', [userId]),
    queryAll('SELECT * FROM todos WHERE user_id = ? ORDER BY id ASC', [userId]),
    queryAll('SELECT * FROM habits WHERE user_id = ? ORDER BY id ASC', [userId]),
    queryAll(
      'SELECT hl.* FROM habit_logs hl JOIN habits h ON h.id = hl.habit_id WHERE h.user_id = ? ORDER BY hl.id ASC',
      [userId]
    ),
    queryAll('SELECT * FROM goals WHERE user_id = ? ORDER BY id ASC', [userId]),
    queryAll(
      'SELECT gm.* FROM goal_milestones gm JOIN goals g ON g.id = gm.goal_id WHERE g.user_id = ? ORDER BY gm.id ASC',
      [userId]
    ),
    queryAll('SELECT * FROM transactions WHERE user_id = ? ORDER BY id ASC', [userId]),
    queryAll('SELECT * FROM exams WHERE user_id = ? ORDER BY id ASC', [userId]),
    queryAll('SELECT * FROM sleep_logs WHERE user_id = ? ORDER BY id ASC', [userId]),
    queryAll('SELECT * FROM assignments WHERE user_id = ? ORDER BY id ASC', [userId]),
    queryAll('SELECT * FROM subject_folders WHERE user_id = ? ORDER BY id ASC', [userId]),
    queryAll('SELECT * FROM subject_files WHERE user_id = ? ORDER BY id ASC', [userId]),
    queryAll(
      `SELECT c.id, c.file_id, c.chunk_index, c.data
       FROM subject_file_chunks c
       JOIN subject_files f ON f.id = c.file_id
       WHERE f.user_id = ?
       ORDER BY c.file_id ASC, c.chunk_index ASC`,
      [userId]
    ),
    queryAll('SELECT * FROM classroom_course_settings WHERE user_id = ? ORDER BY course_id ASC', [userId]),
  ]);

  const subject_file_chunks = rawChunks.map((c) => ({
    id: c.id,
    file_id: c.file_id,
    chunk_index: c.chunk_index,
    data_b64: Buffer.from(c.data).toString('base64'),
  }));

  res.json({
    exportedAt: new Date().toISOString(),
    version: 2,
    settings,
    semesters,
    subjects,
    timetable_slots,
    timetable_slot_overrides,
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
    classroom_course_settings,
  });
});

app.post('/api/import', async (req, res) => {
  const userId = req.user.id;
  const data = req.body;
  if (!data || typeof data !== 'object' || !Array.isArray(data.semesters)) {
    return res.status(400).json({ error: 'Invalid backup file' });
  }

  await withTransaction(async (tx) => {
    for (const tbl of [
      'classroom_course_settings',
      'subject_files',
      'subject_folders',
      'assignments',
      'goals',
      'habits',
      'todos',
      'attendance_logs',
      'timetable_slot_overrides',
      'timetable_slots',
      'exams',
      'subjects',
      'semesters',
      'transactions',
      'sleep_logs',
    ]) {
      await runSql(`DELETE FROM ${tbl} WHERE user_id = ?`, [userId], tx);
    }

    const semMap = new Map();
    for (const r of data.semesters || []) {
      const semNum = r.sem_number ?? r.id;
      const info = await runSql(
        'INSERT INTO semesters (user_id, sem_number, name, status, start_date, end_date, sgpa, credits, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [userId, semNum, r.name, r.status, r.start_date || '', r.end_date || '', r.sgpa ?? null, r.credits ?? null, r.notes || ''],
        tx
      );
      semMap.set(r.id, info.lastInsertRowid);
      if (r.dbId) semMap.set(r.dbId, info.lastInsertRowid);
    }

    const subMap = new Map();
    for (const r of data.subjects || []) {
      const mappedSem = semMap.get(r.semester_id);
      if (!mappedSem) continue;
      const info = await runSql(
        'INSERT INTO subjects (user_id, semester_id, code, name, instructor, color, target_pct, credits, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [userId, mappedSem, r.code || '', r.name, r.instructor || '', r.color || '#6366f1', r.target_pct ?? 75, r.credits ?? 4, r.created_at || new Date().toISOString()],
        tx
      );
      subMap.set(r.id, info.lastInsertRowid);
    }

    const slotMap = new Map();
    for (const r of data.timetable_slots || []) {
      const mappedSem = semMap.get(r.semester_id);
      const mappedSub = subMap.get(r.subject_id);
      if (!mappedSem || !mappedSub) continue;
      const info = await runSql(
        'INSERT INTO timetable_slots (user_id, semester_id, subject_id, day_of_week, start_time, end_time, slot_type, room, instructor, effective_from, effective_to) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [
          userId,
          mappedSem,
          mappedSub,
          r.day_of_week,
          r.start_time,
          r.end_time,
          r.slot_type || 'Lecture',
          r.room || '',
          r.instructor || '',
          r.effective_from || '',
          r.effective_to || '',
        ],
        tx
      );
      slotMap.set(r.id, info.lastInsertRowid);
    }

    for (const r of data.timetable_slot_overrides || []) {
      const mappedSem = semMap.get(r.semester_id);
      const mappedSlot = slotMap.get(r.slot_id);
      const mappedSub = subMap.get(r.subject_id);
      if (!mappedSem || !mappedSlot || !mappedSub) continue;
      await runSql(
        'INSERT INTO timetable_slot_overrides (user_id, semester_id, slot_id, date, subject_id, slot_type, room, instructor, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [
          userId,
          mappedSem,
          mappedSlot,
          r.date,
          mappedSub,
          r.slot_type || '',
          r.room || '',
          r.instructor || '',
          r.note || '',
          r.created_at || new Date().toISOString(),
        ],
        tx
      );
    }

    for (const r of data.attendance_logs || []) {
      const mappedSem = semMap.get(r.semester_id);
      const mappedSub = subMap.get(r.subject_id);
      if (!mappedSem || !mappedSub) continue;
      const mappedSlot = r.slot_id ? slotMap.get(r.slot_id) ?? null : null;
      await runSql(
        'INSERT INTO attendance_logs (user_id, semester_id, subject_id, slot_id, date, start_time, end_time, slot_type, room, status, is_extra, note, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [userId, mappedSem, mappedSub, mappedSlot, r.date, r.start_time || '', r.end_time || '', r.slot_type || 'Lecture', r.room || '', r.status, r.is_extra || 0, r.note || '', r.updated_at || new Date().toISOString()],
        tx
      );
    }

    const todoMap = new Map();
    for (const r of data.todos || []) {
      const mappedSem = r.semester_id ? semMap.get(r.semester_id) ?? null : null;
      const mappedSub = r.subject_id ? subMap.get(r.subject_id) ?? null : null;
      const info = await runSql(
        'INSERT INTO todos (user_id, title, notes, due_date, due_time, priority, category, semester_id, subject_id, resource_url, completed, completed_at, created_at, classroom_key, source_url) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [userId, r.title, r.notes || '', r.due_date || '', r.due_time || '', r.priority || 'medium', r.category || 'College', mappedSem, mappedSub, r.resource_url || '', r.completed || 0, r.completed_at || '', r.created_at || new Date().toISOString(), r.classroom_key || '', safeUrl(r.source_url)],
        tx
      );
      todoMap.set(r.id, info.lastInsertRowid);
    }

    const habitMap = new Map();
    for (const r of data.habits || []) {
      const info = await runSql(
        'INSERT INTO habits (user_id, title, color, target_per_week, created_at) VALUES (?, ?, ?, ?, ?)',
        [userId, r.title, r.color || '#6366f1', r.target_per_week ?? 7, r.created_at || new Date().toISOString()],
        tx
      );
      habitMap.set(r.id, info.lastInsertRowid);
    }
    for (const r of data.habit_logs || []) {
      const mappedHabit = habitMap.get(r.habit_id);
      if (!mappedHabit) continue;
      await runSql('INSERT INTO habit_logs (habit_id, date) VALUES (?, ?)', [mappedHabit, r.date], tx);
    }

    const goalMap = new Map();
    for (const r of data.goals || []) {
      const mappedSem = r.semester_id ? semMap.get(r.semester_id) ?? null : null;
      const info = await runSql(
        'INSERT INTO goals (user_id, title, description, horizon, category, semester_id, target_date, progress, status, pinned, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [userId, r.title, r.description || '', r.horizon || 'short', r.category || 'Academic', mappedSem, r.target_date || '', r.progress || 0, r.status || 'active', r.pinned || 0, r.created_at || new Date().toISOString()],
        tx
      );
      goalMap.set(r.id, info.lastInsertRowid);
    }
    for (const r of data.goal_milestones || []) {
      const mappedGoal = goalMap.get(r.goal_id);
      if (!mappedGoal) continue;
      await runSql(
        'INSERT INTO goal_milestones (goal_id, title, completed, sort_order) VALUES (?, ?, ?, ?)',
        [mappedGoal, r.title, r.completed || 0, r.sort_order || 0],
        tx
      );
    }

    for (const r of data.transactions || []) {
      await runSql(
        'INSERT INTO transactions (user_id, type, amount, category, title, payment_mode, date, notes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [userId, r.type || 'expense', r.amount, r.category, r.title, r.payment_mode || 'UPI', r.date, r.notes || '', r.created_at || new Date().toISOString()],
        tx
      );
    }

    for (const r of data.exams || []) {
      const mappedSem = semMap.get(r.semester_id);
      const mappedSub = subMap.get(r.subject_id);
      if (!mappedSem || !mappedSub) continue;
      await runSql(
        'INSERT INTO exams (user_id, semester_id, subject_id, exam_type, title, date, start_time, end_time, room, max_marks, obtained_marks, replace_mode, notes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [userId, mappedSem, mappedSub, r.exam_type || 'CCE1', r.title || '', r.date, r.start_time, r.end_time, r.room || '', r.max_marks ?? 30, r.obtained_marks ?? null, r.replace_mode || 'overlap', r.notes || '', r.created_at || new Date().toISOString()],
        tx
      );
    }

    for (const r of data.sleep_logs || []) {
      await runSql(
        'INSERT INTO sleep_logs (user_id, sleep_at, wake_at, duration_mins, wake_date, source, quality, notes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [userId, r.sleep_at, r.wake_at || '', r.duration_mins || 0, r.wake_date || '', r.source || 'manual', r.quality ?? null, r.notes || '', r.created_at || new Date().toISOString()],
        tx
      );
    }

    const asgMap = new Map();
    for (const r of data.assignments || []) {
      const mappedSem = semMap.get(r.semester_id);
      const mappedSub = subMap.get(r.subject_id);
      if (!mappedSem || !mappedSub) continue;
      const info = await runSql(
        `INSERT INTO assignments (user_id, semester_id, subject_id, title, description, assignment_type, status, priority, due_date, due_time, max_marks, obtained_marks, submission_url, submitted_at, notes, syllabus_ps, is_selected, created_at, updated_at, classroom_key, source_url)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          userId,
          mappedSem,
          mappedSub,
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
          r.syllabus_ps || '',
          r.is_selected ?? 1,
          r.created_at || new Date().toISOString(),
          r.updated_at || new Date().toISOString(),
          r.classroom_key || '',
          safeUrl(r.source_url),
        ],
        tx
      );
      asgMap.set(r.id, info.lastInsertRowid);
    }

    for (const r of data.todos || []) {
      if (r.assignment_id && asgMap.has(r.assignment_id)) {
        await runSql('UPDATE todos SET assignment_id = ? WHERE id = ? AND user_id = ?',
          [asgMap.get(r.assignment_id), todoMap.get(r.id), userId], tx);
      }
    }

    for (const r of data.subject_folders || []) {
      const mappedSem = semMap.get(r.semester_id);
      const mappedSub = subMap.get(r.subject_id);
      if (!mappedSem || !mappedSub) continue;
      await runSql(
        'INSERT INTO subject_folders (user_id, semester_id, subject_id, folder_path, created_at) VALUES (?, ?, ?, ?, ?)',
        [userId, mappedSem, mappedSub, r.folder_path, r.created_at || new Date().toISOString()],
        tx
      );
    }

    const fileMap = new Map();
    for (const r of data.subject_files || []) {
      const mappedSem = semMap.get(r.semester_id);
      const mappedSub = subMap.get(r.subject_id);
      if (!mappedSem || !mappedSub) continue;
      const mappedAsg = r.assignment_id ? asgMap.get(r.assignment_id) ?? null : null;
      const info = await runSql(
        `INSERT INTO subject_files (user_id, semester_id, subject_id, assignment_id, folder_path, original_name, stored_path, mime_type, size_bytes, kind, notes, created_at, classroom_key, source_url)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          userId,
          mappedSem,
          mappedSub,
          mappedAsg,
          r.folder_path || '',
          r.original_name,
          r.stored_path,
          r.mime_type || 'application/octet-stream',
          r.size_bytes || 0,
          r.kind || 'resource',
          r.notes || '',
          r.created_at || new Date().toISOString(),
          r.classroom_key || '',
          safeUrl(r.source_url),
        ],
        tx
      );
      fileMap.set(r.id, info.lastInsertRowid);
    }

    for (const c of data.subject_file_chunks || []) {
      const mappedFile = fileMap.get(c.file_id);
      if (!mappedFile) continue;
      const buf = c.data_b64 ? Buffer.from(c.data_b64, 'base64') : Buffer.alloc(0);
      await runSql(
        'INSERT INTO subject_file_chunks (file_id, chunk_index, data) VALUES (?, ?, ?)',
        [mappedFile, c.chunk_index, new Uint8Array(buf)],
        tx
      );
    }

    for (const cs of data.classroom_course_settings || []) {
      if (!cs.course_id) continue;
      const mappedSub = cs.subject_id ? subMap.get(cs.subject_id) ?? null : null;
      await runSql(
        `INSERT INTO classroom_course_settings (user_id, course_id, custom_name, faculty, subject_id, host_name, raw_name, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          userId,
          String(cs.course_id),
          cs.custom_name || '',
          cs.faculty || '',
          mappedSub,
          cs.host_name || '',
          cs.raw_name || '',
          cs.updated_at || new Date().toISOString(),
        ],
        tx
      );
    }
  });

  if (data.settings) {
    const s = data.settings;
    if (s.userName) await setUserSetting(userId, 'user_name', s.userName);
    if (s.activeSemester) await setUserSetting(userId, 'active_semester', s.activeSemester);
    if (s.totalSemesters) await setUserSetting(userId, 'total_semesters', s.totalSemesters);
    if (s.defaultAttendanceTarget) {
      await setUserSetting(userId, 'default_attendance_target', s.defaultAttendanceTarget);
    }
    if (s.monthlyBudget !== undefined) await setUserSetting(userId, 'monthly_budget', s.monthlyBudget);
    if (s.categoryBudgets) {
      await setUserSetting(userId, 'category_budgets', JSON.stringify(s.categoryBudgets));
    }
    if (s.priorCgpa !== undefined && s.priorCgpa !== null) {
      await setUserSetting(userId, 'prior_cgpa', s.priorCgpa);
    }
    if (s.priorCgpaSems !== undefined) {
      await setUserSetting(userId, 'prior_cgpa_sems', s.priorCgpaSems);
    }
  }

  res.json({ ok: true });
});

// ---------------- COMBINED VIEW PAYLOADS (FAST LOADS) ----------------
app.get('/api/overview', async (req, res) => {
  const userId = req.user.id;
  const date = req.query.date ? String(req.query.date) : toLocalDateStr(new Date());
  const month = req.query.month ? String(req.query.month) : date.slice(0, 7);
  const [y, m, d] = date.split('-').map(Number);
  const dayOfWeek = new Date(y, m - 1, d).getDay();

  const sem = await resolveUserSemester(userId, req.query.semesterId);
  const semId = sem?.id ?? null;

  const [
    settingsMap,
    subjects,
    semLogs,
    semSlots,
    dayExams,
    todos,
    habits,
    habitLogs,
    goals,
    milestones,
    transactions,
    activeSleepRow,
    sleepLogs,
    assignments,
    assignmentFiles,
  ] = await Promise.all([
    getUserSettingsMap(userId),
    semId
      ? queryAll('SELECT * FROM subjects WHERE user_id = ? AND semester_id = ? ORDER BY name ASC', [
          userId,
          semId,
        ])
      : Promise.resolve([]),
    semId
      ? queryAll(
          `SELECT a.*, s.name as subject_name, s.code as subject_code, s.color as subject_color, s.instructor as subject_instructor
           FROM attendance_logs a
           JOIN subjects s ON s.id = a.subject_id
           WHERE a.user_id = ? AND a.semester_id = ?
           ORDER BY a.start_time ASC`,
          [userId, semId]
        )
      : Promise.resolve([]),
    semId
      ? queryAll(
          `SELECT t.*, s.name as subject_name, s.code as subject_code, s.color as subject_color, s.instructor as subject_instructor
           FROM timetable_slots t
           JOIN subjects s ON s.id = t.subject_id
           WHERE t.user_id = ? AND t.semester_id = ?
           ORDER BY t.start_time ASC`,
          [userId, semId]
        )
      : Promise.resolve([]),
    semId
      ? queryAll(
          `SELECT e.*, s.name as subject_name, s.code as subject_code, s.color as subject_color
           FROM exams e
           JOIN subjects s ON s.id = e.subject_id
           WHERE e.user_id = ? AND e.semester_id = ? AND e.date = ?
           ORDER BY e.start_time ASC`,
          [userId, semId, date]
        )
      : Promise.resolve([]),
    queryAll(
      `SELECT t.*, s.name as subject_name, s.code as subject_code, s.color as subject_color,
              a.title as assignment_title
       FROM todos t
       LEFT JOIN subjects s ON s.id = t.subject_id AND s.user_id = t.user_id
       LEFT JOIN assignments a ON a.id = t.assignment_id AND a.user_id = t.user_id
       WHERE t.user_id = ?
       ORDER BY t.completed ASC,
         CASE t.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END ASC,
         CASE WHEN t.due_date = '' THEN '9999-99-99' ELSE t.due_date END ASC,
         t.id DESC`,
      [userId]
    ),
    queryAll('SELECT * FROM habits WHERE user_id = ? ORDER BY id ASC', [userId]),
    queryAll(
      `SELECT hl.habit_id, hl.date
       FROM habit_logs hl
       JOIN habits h ON h.id = hl.habit_id
       WHERE h.user_id = ?
       ORDER BY hl.date DESC`,
      [userId]
    ),
    queryAll('SELECT * FROM goals WHERE user_id = ? ORDER BY pinned DESC, status ASC, id DESC', [
      userId,
    ]),
    queryAll(
      `SELECT gm.*
       FROM goal_milestones gm
       JOIN goals g ON g.id = gm.goal_id
       WHERE g.user_id = ?
       ORDER BY gm.sort_order ASC, gm.id ASC`,
      [userId]
    ),
    queryAll(
      'SELECT * FROM transactions WHERE user_id = ? AND date LIKE ? ORDER BY date DESC, id DESC',
      [userId, `${month}-%`]
    ),
    queryGet("SELECT * FROM sleep_logs WHERE user_id = ? AND wake_at = '' ORDER BY id DESC LIMIT 1", [
      userId,
    ]),
    queryAll('SELECT * FROM sleep_logs WHERE user_id = ? ORDER BY sleep_at DESC, id DESC LIMIT 60', [
      userId,
    ]),
    semId
      ? queryAll(
          `SELECT a.*, s.name as subject_name, s.code as subject_code, s.color as subject_color
           FROM assignments a
           JOIN subjects s ON s.id = a.subject_id
           WHERE a.user_id = ? AND a.semester_id = ?
           ORDER BY
             CASE a.status WHEN 'in_progress' THEN 0 WHEN 'pending' THEN 1 WHEN 'submitted' THEN 2 ELSE 3 END ASC,
             CASE WHEN a.due_date = '' THEN '9999-99-99' ELSE a.due_date END ASC,
             a.id DESC`,
          [userId, semId]
        )
      : Promise.resolve([]),
    semId
      ? queryAll(
          `SELECT * FROM subject_files WHERE user_id = ? AND semester_id = ? AND assignment_id IS NOT NULL ORDER BY created_at DESC, id DESC`,
          [userId, semId]
        )
      : Promise.resolve([]),
  ]);

  // Daily schedule
  const [dayOverride, daySlotOverrides] = semId
    ? await Promise.all([
        queryGet(
          'SELECT source_day_of_week, note FROM timetable_day_overrides WHERE user_id = ? AND semester_id = ? AND date = ?',
          [userId, semId, date]
        ),
        queryAll(
          `SELECT o.*, s.name as subject_name, s.code as subject_code, s.color as subject_color, s.instructor as subject_instructor
           FROM timetable_slot_overrides o
           JOIN subjects s ON s.id = o.subject_id
           WHERE o.user_id = ? AND o.semester_id = ? AND o.date = ?`,
          [userId, semId, date]
        ),
      ])
    : [null, []];
  const effectiveDayOfWeek = dayOverride ? dayOverride.source_day_of_week : dayOfWeek;
  const daySlots = semSlots.filter(
    (s) => s.day_of_week === effectiveDayOfWeek && isSlotActiveOnDate(s, date)
  );
  const dayLogs = semLogs.filter((l) => l.date === date);
  const daily = {
    date,
    dayOfWeek,
    override: dayOverride ? { sourceDayOfWeek: dayOverride.source_day_of_week, note: dayOverride.note } : null,
    items: buildDayItems(daySlots, dayLogs, dayExams, daySlotOverrides),
  };

  // Subjects + attendance stats
  const attCountsBySub = {};
  const slotCountsBySub = {};
  for (const sl of semSlots) {
    if (isSlotActiveOnDate(sl, date)) {
      slotCountsBySub[sl.subject_id] = (slotCountsBySub[sl.subject_id] || 0) + 1;
    }
  }
  const morningMissed = [];
  for (const l of semLogs) {
    const entry = (attCountsBySub[l.subject_id] ||= { attended: 0, missed: 0, cancelled: 0 });
    if (l.status === 'attended') entry.attended++;
    else if (l.status === 'missed') {
      entry.missed++;
      if (l.start_time && l.start_time < '10:30') {
        morningMissed.push({ date: l.date, code: l.subject_code, name: l.subject_name });
      }
    } else if (l.status === 'cancelled') entry.cancelled++;
  }
  const enrichedSubjects = subjects.map((sub) => {
    const c = attCountsBySub[sub.id] || { attended: 0, missed: 0, cancelled: 0 };
    return {
      ...sub,
      semester_id: sem?.sem_number ?? 1,
      weeklySlots: slotCountsBySub[sub.id] || 0,
      stats: computeAttendanceStats(c.attended, c.missed, c.cancelled, sub.target_pct),
    };
  });

  // Habits
  const habitMap = {};
  for (const hl of habitLogs) {
    if (!habitMap[hl.habit_id]) habitMap[hl.habit_id] = [];
    habitMap[hl.habit_id].push(hl.date);
  }
  const enrichedHabits = habits.map((h) => {
    const dates = habitMap[h.id] || [];
    const set = new Set(dates);
    return {
      ...h,
      dates,
      completedToday: set.has(date),
      streak: computeStreak(set, date),
    };
  });

  // Goals
  const mMap = {};
  for (const ms of milestones) {
    if (!mMap[ms.goal_id]) mMap[ms.goal_id] = [];
    mMap[ms.goal_id].push(ms);
  }
  const enrichedGoals = goals.map((g) => ({ ...g, milestones: mMap[g.id] || [] }));

  // Transactions
  let totalExpense = 0;
  let totalIncome = 0;
  const byCategory = {};
  const byDay = {};
  for (const r of transactions) {
    if (r.type === 'expense') {
      totalExpense += Number(r.amount);
      byCategory[r.category] = (byCategory[r.category] || 0) + Number(r.amount);
      byDay[r.date] = (byDay[r.date] || 0) + Number(r.amount);
    } else {
      totalIncome += Number(r.amount);
    }
  }
  const txPayload = {
    transactions,
    summary: {
      totalExpense: Math.round(totalExpense * 100) / 100,
      totalIncome: Math.round(totalIncome * 100) / 100,
      byCategory,
      byDay,
    },
  };

  // Sleep
  const sleep = buildSleepResponse({
    activeSessionRow: activeSleepRow,
    logs: sleepLogs,
    morningMissed,
    targetHours: Number(settingsMap.sleep_target_hours ?? '7.5') || 7.5,
    webhookToken: settingsMap.sleep_webhook_token ?? '',
  });

  // Assignments
  const fileMap = new Map();
  for (const f of assignmentFiles) {
    if (!fileMap.has(f.assignment_id)) fileMap.set(f.assignment_id, []);
    fileMap.get(f.assignment_id).push(f);
  }
  const enrichedAssignments = assignments.map((r) => {
    const attached = fileMap.get(r.id) || [];
    return { ...r, semester_id: sem?.sem_number ?? 1, files: attached, fileCount: attached.length };
  });

  res.json({
    daily,
    subjects: enrichedSubjects,
    todos,
    habits: enrichedHabits,
    goals: enrichedGoals,
    transactions: txPayload,
    sleep,
    assignments: enrichedAssignments,
  });
});

app.get('/api/college', async (req, res) => {
  const userId = req.user.id;
  const date = req.query.date ? String(req.query.date) : toLocalDateStr(new Date());
  const weekStart = req.query.weekStart ? String(req.query.weekStart) : toLocalDateStr(new Date());
  const [y, m, d] = date.split('-').map(Number);
  const dayOfWeek = new Date(y, m - 1, d).getDay();

  const [sy, sm, sd] = weekStart.split('-').map(Number);
  const weekDates = [];
  for (let i = 0; i < 7; i++) {
    const dt = new Date(sy, sm - 1, sd + i);
    const iso = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
    weekDates.push({ date: iso, dayOfWeek: dt.getDay() });
  }
  const weekEnd = weekDates[weekDates.length - 1].date;

  const sem = await resolveUserSemester(userId, req.query.semesterId);
  if (!sem) {
    return res.json({
      subjects: [],
      slots: [],
      daily: { date, dayOfWeek, items: [] },
      week: { startDate: weekStart, endDate: weekEnd, days: weekDates.map((wd) => ({ ...wd, items: [] })) },
      logs: [],
    });
  }

  const [subjects, slots, semLogs, exams, dayOverrides, slotOverrides] = await Promise.all([
    queryAll('SELECT * FROM subjects WHERE user_id = ? AND semester_id = ? ORDER BY name ASC', [
      userId,
      sem.id,
    ]),
    queryAll(
      `SELECT t.*, s.name as subject_name, s.code as subject_code, s.color as subject_color, s.instructor as subject_instructor
       FROM timetable_slots t
       JOIN subjects s ON s.id = t.subject_id
       WHERE t.user_id = ? AND t.semester_id = ?
       ORDER BY t.day_of_week ASC, t.start_time ASC`,
      [userId, sem.id]
    ),
    queryAll(
      `SELECT a.*, s.name as subject_name, s.code as subject_code, s.color as subject_color, s.instructor as subject_instructor
       FROM attendance_logs a
       JOIN subjects s ON s.id = a.subject_id
       WHERE a.user_id = ? AND a.semester_id = ?
       ORDER BY a.date DESC, a.start_time DESC`,
      [userId, sem.id]
    ),
    queryAll(
      `SELECT e.*, s.name as subject_name, s.code as subject_code, s.color as subject_color
       FROM exams e
       JOIN subjects s ON s.id = e.subject_id
       WHERE e.user_id = ? AND e.semester_id = ? AND (e.date = ? OR (e.date >= ? AND e.date <= ?))
       ORDER BY e.start_time ASC`,
      [userId, sem.id, date, weekStart, weekEnd]
    ),
    queryAll(
      'SELECT id, date, source_day_of_week, note, created_at FROM timetable_day_overrides WHERE user_id = ? AND semester_id = ? ORDER BY date DESC',
      [userId, sem.id]
    ),
    queryAll(
      `SELECT o.*, s.name as subject_name, s.code as subject_code, s.color as subject_color, s.instructor as subject_instructor
       FROM timetable_slot_overrides o
       JOIN subjects s ON s.id = o.subject_id
       WHERE o.user_id = ? AND o.semester_id = ? AND (o.date = ? OR (o.date >= ? AND o.date <= ?))`,
      [userId, sem.id, date, weekStart, weekEnd]
    ),
  ]);

  const overrideByDate = Object.fromEntries(dayOverrides.map((o) => [o.date, o]));

  const todayStr = toLocalDateStr(new Date());
  const attCountsBySub = {};
  const slotCountsBySub = {};
  for (const sl of slots) {
    if (isSlotActiveOnDate(sl, todayStr)) {
      slotCountsBySub[sl.subject_id] = (slotCountsBySub[sl.subject_id] || 0) + 1;
    }
  }
  for (const l of semLogs) {
    const entry = (attCountsBySub[l.subject_id] ||= { attended: 0, missed: 0, cancelled: 0 });
    if (l.status === 'attended') entry.attended++;
    else if (l.status === 'missed') entry.missed++;
    else if (l.status === 'cancelled') entry.cancelled++;
  }

  const enrichedSubjects = subjects.map((sub) => {
    const c = attCountsBySub[sub.id] || { attended: 0, missed: 0, cancelled: 0 };
    return {
      ...sub,
      semester_id: sem.sem_number,
      weeklySlots: slotCountsBySub[sub.id] || 0,
      stats: computeAttendanceStats(c.attended, c.missed, c.cancelled, sub.target_pct),
    };
  });

  const sortedDayLogs = semLogs
    .filter((l) => l.date === date)
    .sort((a, b) => String(a.start_time).localeCompare(String(b.start_time)));

  const dailyOv = overrideByDate[date];
  const dailyEffectiveDow = dailyOv ? dailyOv.source_day_of_week : dayOfWeek;
  const daily = {
    date,
    dayOfWeek,
    override: dailyOv ? { sourceDayOfWeek: dailyOv.source_day_of_week, note: dailyOv.note } : null,
    items: buildDayItems(
      slots.filter((s) => s.day_of_week === dailyEffectiveDow && isSlotActiveOnDate(s, date)),
      sortedDayLogs,
      exams.filter((e) => e.date === date),
      slotOverrides.filter((o) => o.date === date)
    ),
  };

  const week = {
    startDate: weekStart,
    endDate: weekEnd,
    days: weekDates.map((wd) => {
      const ov = overrideByDate[wd.date];
      const effectiveDow = ov ? ov.source_day_of_week : wd.dayOfWeek;
      return {
        date: wd.date,
        dayOfWeek: wd.dayOfWeek,
        override: ov ? { sourceDayOfWeek: ov.source_day_of_week, note: ov.note } : null,
        items: buildDayItems(
          slots.filter((s) => s.day_of_week === effectiveDow && isSlotActiveOnDate(s, wd.date)),
          semLogs
            .filter((l) => l.date === wd.date)
            .sort((a, b) => String(a.start_time).localeCompare(String(b.start_time))),
          exams.filter((e) => e.date === wd.date),
          slotOverrides.filter((o) => o.date === wd.date)
        ),
      };
    }),
  };

  res.json({
    subjects: enrichedSubjects,
    slots: slots.filter((sl) => isSlotActiveOnDate(sl, todayStr)).map((sl) => formatTimetableSlot(sl, sem.sem_number)),
    daily,
    week,
    logs: semLogs.slice(0, 500),
    dayOverrides,
  });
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

const server = app.listen(PORT, () => {
  console.log(`DayOS server running on http://localhost:${PORT} (db: ${isTurso ? 'turso' : 'sqlite'})`);
});

function shutdown() {
  colabRouter?.stopSweeper?.();
  server.close(async () => {
    try {
      await flushUsageTracker();
    } catch {}
    await closeDb();
    process.exit(0);
  });
  setTimeout(async () => {
    try {
      await flushUsageTracker();
    } catch {}
    await closeDb();
    process.exit(0);
  }, 3000).unref();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
