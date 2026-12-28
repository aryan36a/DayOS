import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import cookieParser from 'cookie-parser';

const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'dayos-admin-usage-test-'));
Object.assign(process.env, {
  DATA_DIR: scratch,
  FILES_DIR: path.join(scratch, 'files'),
  TURSO_DATABASE_URL: '',
  TURSO_AUTH_TOKEN: '',
  S3_BUCKET: '',
  NODE_ENV: 'test',
  USER_TZ_OFFSET_MINS: '330',
});

const db = await import('./db.mjs');
const auth = await import('./auth.mjs');
const usage = await import('./usage.mjs');

let server;
let baseUrl;
let adminId;
let userBId;
let userCId;

function extractCookies(res) {
  const raw = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  const jar = {};
  for (const entry of raw) {
    const [pair] = entry.split(';');
    const idx = pair.indexOf('=');
    if (idx > 0) {
      jar[pair.slice(0, idx).trim()] = pair.slice(idx + 1).trim();
    }
  }
  return jar;
}

function cookieHeader(jar) {
  return Object.entries(jar)
    .filter(([, v]) => v !== '' && v !== undefined)
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

function applySetCookies(res, jar) {
  const raw = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  for (const entry of raw) {
    const [pair] = entry.split(';');
    const idx = pair.indexOf('=');
    if (idx <= 0) continue;
    const name = pair.slice(0, idx).trim();
    const val = pair.slice(idx + 1).trim();
    if (val === '' || /max-age=0/i.test(entry) || /expires=Thu, 01 Jan 1970/i.test(entry)) {
      delete jar[name];
    } else {
      jar[name] = val;
    }
  }
}

async function apiReq(jar, method, route, body, headers = {}) {
  const res = await fetch(`${baseUrl}${route}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(jar ? { Cookie: cookieHeader(jar) } : {}),
      ...headers,
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  if (jar) applySetCookies(res, jar);
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data, res };
}

before(async () => {
  await db.initSchema();
  const now = new Date().toISOString();

  const adminPass = auth.hashPassword('adminpass123');
  const aInfo = await db.runSql(
    `INSERT INTO users (username, display_name, password_hash, password_salt, role, status, token_version, created_at, approved_at, last_login_at)
     VALUES ('bossadmin', 'Boss Admin', ?, ?, 'admin', 'approved', 1, ?, ?, ?)`,
    [adminPass.hash, adminPass.salt, now, now, now]
  );
  adminId = aInfo.lastInsertRowid;
  await db.seedUserDefaults(adminId, 'Boss Admin');

  const userPass = auth.hashPassword('studentpass123');
  const bInfo = await db.runSql(
    `INSERT INTO users (username, display_name, password_hash, password_salt, role, status, token_version, created_at, approved_at, last_login_at)
     VALUES ('rohan', 'Rohan Student', ?, ?, 'user', 'approved', 1, ?, ?, '2026-12-01T10:00:00.000Z')`,
    [userPass.hash, userPass.salt, now, now]
  );
  userBId = bInfo.lastInsertRowid;
  await db.seedUserDefaults(userBId, 'Rohan Student');

  const cInfo = await db.runSql(
    `INSERT INTO users (username, display_name, password_hash, password_salt, role, status, token_version, created_at, approved_at)
     VALUES ('tempuser', 'Temp User', ?, ?, 'user', 'approved', 1, ?, ?)`,
    [userPass.hash, userPass.salt, now, now]
  );
  userCId = cInfo.lastInsertRowid;
  await db.seedUserDefaults(userCId, 'Temp User');

  const app = express();
  app.use(express.json());
  app.use(cookieParser());

  app.post('/api/auth/login', async (req, res) => {
    const user = await db.queryGet('SELECT * FROM users WHERE username = ?', [
      auth.normalizeUsername(req.body?.username),
    ]);
    if (!user || !auth.verifyPasswordHash(req.body?.password, user.password_hash, user.password_salt)) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }
    const { token, maxAgeMs } = await auth.createSessionToken(user, true);
    auth.clearAdminViewCookie(res);
    auth.setSessionCookie(res, token, maxAgeMs);
    res.json({ ok: true, user: { id: user.id, username: user.username, role: user.role } });
  });

  app.get('/api/auth/status', async (req, res) => {
    const resolved = await auth.resolveRequestAuth(req, res);
    res.json({
      authenticated: Boolean(resolved.actor && resolved.user),
      user: resolved.user,
      actor: resolved.actor,
      impersonating: resolved.impersonating,
    });
  });

  app.use('/api', auth.requireAuth);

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
      pathOnly === '/api/integrations/classroom/disconnect'
    ) {
      return res.status(403).json({ error: 'Classroom linking disabled in anonymous view' });
    }
    if (req.impersonating?.readOnly && req.method !== 'GET' && req.method !== 'HEAD') {
      return res.status(403).json({ error: 'Read-only anonymous view', readOnlyBlocked: true });
    }
    next();
  });

  app.use('/api', usage.usageTrackingMiddleware);

  app.post('/api/auth/change-passcode', (req, res) => {
    if (req.isImpersonating) return res.status(403).json({ error: 'Blocked during impersonation' });
    res.json({ ok: true });
  });

  app.post('/api/integrations/classroom/connect', (_req, res) => {
    res.json({ ok: true });
  });

  app.post('/api/usage/collect', async (req, res) => {
    if (req.isImpersonating) return res.json({ ok: true, ignored: true });
    await usage.collectClientUsage({
      userId: req.user.id,
      body: req.body,
      userAgent: req.headers['user-agent'] || '',
      ipAddress: auth.getClientIp(req),
    });
    res.json({ ok: true });
  });

  app.get('/api/todos', async (req, res) => {
    const rows = await db.queryAll('SELECT * FROM todos WHERE user_id = ?', [req.user.id]);
    res.json(rows);
  });

  app.post('/api/todos', async (req, res) => {
    const title = String(req.body?.title || '').trim();
    if (!title) return res.status(400).json({ error: 'Title required' });
    const info = await db.runSql(
      'INSERT INTO todos (user_id, title, created_at) VALUES (?, ?, ?)',
      [req.user.id, title, new Date().toISOString()]
    );
    res.status(201).json(await db.queryGet('SELECT * FROM todos WHERE id = ?', [info.lastInsertRowid]));
  });

  app.patch('/api/todos/:id', async (req, res) => {
    const id = Number(req.params.id);
    await db.runSql('UPDATE todos SET completed = ? WHERE id = ? AND user_id = ?', [
      req.body?.completed ? 1 : 0,
      id,
      req.user.id,
    ]);
    res.json({ ok: true });
  });

  app.post('/api/admin/impersonate', auth.requireAdmin, async (req, res) => {
    const actorId = req.actorUser?.id ?? req.user.id;
    const targetId = Number(req.body?.userId);
    const readOnly = req.body?.readOnly !== false;
    if (!targetId || targetId === actorId) {
      auth.clearAdminViewCookie(res);
      return res.json({ ok: true, impersonating: null });
    }
    const target = await db.queryGet(
      'SELECT id, username, display_name, role, status FROM users WHERE id = ?',
      [targetId]
    );
    if (!target) return res.status(404).json({ error: 'Not found' });
    const token = await auth.createAdminViewToken(actorId, target.id, readOnly);
    auth.setAdminViewCookie(res, token);
    res.json({ ok: true, impersonating: { active: true, readOnly, targetUser: target } });
  });

  app.patch('/api/admin/impersonate', auth.requireAdmin, async (req, res) => {
    const actorId = req.actorUser?.id ?? req.user.id;
    if (!req.isImpersonating) return res.status(400).json({ error: 'Not impersonating' });
    const readOnly = req.body?.readOnly !== false;
    const token = await auth.createAdminViewToken(actorId, req.impersonating.targetUser.id, readOnly);
    auth.setAdminViewCookie(res, token);
    res.json({ ok: true, readOnly });
  });

  app.post('/api/admin/impersonate/stop', auth.requireAdmin, (_req, res) => {
    auth.clearAdminViewCookie(res);
    res.json({ ok: true });
  });

  app.get('/api/admin/analytics/overview', auth.requireAdmin, async (req, res) => {
    res.json(await usage.buildPlatformAnalytics(Number(req.query.days) || 30));
  });

  app.get('/api/admin/analytics/users/:id', auth.requireAdmin, async (req, res) => {
    const detail = await usage.buildUserDetailedAnalytics(
      Number(req.params.id),
      Number(req.query.days) || 30
    );
    if (!detail) return res.status(404).json({ error: 'Not found' });
    res.json(detail);
  });

  app.delete('/api/admin/users/:id', auth.requireAdmin, async (req, res) => {
    const id = Number(req.params.id);
    const actorId = req.actorUser?.id ?? req.user.id;
    if (id === actorId) return res.status(400).json({ error: 'Cannot delete self' });
    for (const tbl of [
      'usage_events',
      'usage_dimension_daily',
      'usage_daily_user_stats',
      'usage_sessions',
      'todos',
      'semesters',
    ]) {
      await db.runSql(`DELETE FROM ${tbl} WHERE user_id = ?`, [id]);
    }
    await db.runSql('DELETE FROM users WHERE id = ?', [id]);
    if (req.impersonating?.targetUser?.id === id) auth.clearAdminViewCookie(res);
    res.json({ ok: true });
  });

  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.on('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await usage.flushUsageTracker();
  await new Promise((resolve) => server.close(resolve));
  await db.closeDb();
  await fs.rm(scratch, { recursive: true, force: true });
});

test('non-admin users cannot access admin impersonation or analytics endpoints', async () => {
  const userJar = {};
  const login = await apiReq(userJar, 'POST', '/api/auth/login', {
    username: 'rohan',
    password: 'studentpass123',
  });
  assert.equal(login.status, 200);

  assert.equal(
    (await apiReq(userJar, 'POST', '/api/admin/impersonate', { userId: adminId })).status,
    403
  );
  assert.equal((await apiReq(userJar, 'GET', '/api/admin/analytics/overview')).status, 403);
  assert.equal(
    (await apiReq(userJar, 'GET', `/api/admin/analytics/users/${adminId}`)).status,
    403
  );
});

test('usage tracker records detailed sessions, per-page time, features, devices, and errors accurately', async () => {
  const userJar = {};
  await apiReq(userJar, 'POST', '/api/auth/login', {
    username: 'rohan',
    password: 'studentpass123',
  });

  const mobileUa =
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1';
  const sid = 'sess-rohan-1';

  const collect = await apiReq(
    userJar,
    'POST',
    '/api/usage/collect',
    {
      sessionKey: sid,
      page: 'college',
      activeSeconds: 75,
      idleSeconds: 10,
      pageTimes: { overview: 45, college: 30 },
      isPwa: true,
      viewport: '390x844',
      timezone: 'Asia/Kolkata',
      events: [
        { type: 'page_view', page: 'overview', ts: new Date().toISOString() },
        { type: 'page_view', page: 'college', ts: new Date().toISOString() },
        {
          type: 'ui_action',
          page: 'college',
          action: 'opened_timetable_modal',
          ts: new Date().toISOString(),
        },
      ],
    },
    { 'User-Agent': mobileUa }
  );
  assert.equal(collect.status, 200);

  // Create todo, update todo, and trigger a 400 error
  const created = await apiReq(
    userJar,
    'POST',
    '/api/todos',
    { title: 'Finish OS lab' },
    { 'X-DayOS-Session': sid, 'User-Agent': mobileUa }
  );
  assert.equal(created.status, 201);

  const updated = await apiReq(
    userJar,
    'PATCH',
    `/api/todos/${created.data.id}`,
    { completed: true },
    { 'X-DayOS-Session': sid, 'User-Agent': mobileUa }
  );
  assert.equal(updated.status, 200);

  const badReq = await apiReq(
    userJar,
    'POST',
    '/api/todos',
    { title: '' },
    { 'X-DayOS-Session': sid, 'User-Agent': mobileUa }
  );
  assert.equal(badReq.status, 400);

  // Admin queries detailed analytics for Rohan
  const adminJar = {};
  await apiReq(adminJar, 'POST', '/api/auth/login', {
    username: 'bossadmin',
    password: 'adminpass123',
  });

  const detailRes = await apiReq(adminJar, 'GET', `/api/admin/analytics/users/${userBId}?days=30`);
  assert.equal(detailRes.status, 200);
  const d = detailRes.data;

  assert.equal(d.summary.activeSeconds, 75);
  assert.equal(d.summary.idleSeconds, 10);
  assert.equal(d.summary.sessionsCount, 1);
  assert.equal(d.summary.pageViews, 2);
  // 1 failed 403 POST /api/admin/impersonate from test 1 + 3 todo requests from test 2
  assert.equal(d.summary.apiRequests, 4);
  assert.equal(d.summary.mutationsCount, 4);
  assert.equal(d.summary.errorsCount, 2);
  assert.ok(d.summary.currentStreak >= 1);
  assert.ok(d.summary.engagementScore > 0);

  const ovPage = d.pageBreakdown.find((p) => p.page === 'overview');
  const colPage = d.pageBreakdown.find((p) => p.page === 'college');
  assert.equal(ovPage?.activeSeconds, 45);
  assert.equal(colPage?.activeSeconds, 30);

  assert.ok(d.featureBreakdown.some((f) => f.feature === 'todo_created'));
  assert.ok(d.featureBreakdown.some((f) => f.feature === 'todo_updated'));
  assert.ok(d.featureBreakdown.some((f) => f.feature === 'opened_timetable_modal'));

  assert.equal(d.deviceBreakdown.devices[0]?.name, 'mobile');
  assert.equal(d.deviceBreakdown.oses[0]?.name, 'iOS');
  assert.equal(d.deviceBreakdown.browsers[0]?.name, 'Safari');
  assert.equal(d.deviceBreakdown.pwaSessions, 1);

  assert.equal(d.workspaceFootprint.todos.total, 1);
  assert.equal(d.workspaceFootprint.todos.completed, 1);
  assert.equal(d.recentSessions.length, 1);
  assert.equal(d.recentSessions[0].entryPage, 'overview');
  assert.equal(d.recentSessions[0].lastPage, 'college');
  assert.ok(d.recentEvents.some((e) => e.eventType === 'api_error' && e.statusCode === 400));

  const overviewRes = await apiReq(adminJar, 'GET', '/api/admin/analytics/overview?days=30');
  assert.equal(overviewRes.status, 200);
  assert.ok(overviewRes.data.kpis.onlineNow >= 1);
  assert.ok(overviewRes.data.kpis.totalActiveSeconds >= 75);
  const rohanRow = overviewRes.data.users.find((u) => u.id === userBId);
  assert.equal(rohanRow?.activeSeconds, 75);
  assert.equal(rohanRow?.footprint.todos, 1);
});

test('admin can anonymously access user profiles without leaving usage traces or altering user login/session', async () => {
  const adminJar = {};
  await apiReq(adminJar, 'POST', '/api/auth/login', {
    username: 'bossadmin',
    password: 'adminpass123',
  });

  // Snapshot Rohan's baseline before admin accesses profile
  const beforeUser = await db.queryGet(
    'SELECT last_login_at, token_version FROM users WHERE id = ?',
    [userBId]
  );
  const beforeDetail = (
    await apiReq(adminJar, 'GET', `/api/admin/analytics/users/${userBId}?days=30`)
  ).data;

  // Enter anonymous Read-Only view of Rohan
  const enter = await apiReq(adminJar, 'POST', '/api/admin/impersonate', {
    userId: userBId,
    readOnly: true,
  });
  assert.equal(enter.status, 200);
  assert.ok(adminJar.dayos_admin_view);

  const status = await apiReq(adminJar, 'GET', '/api/auth/status');
  assert.equal(status.data.user.id, userBId);
  assert.equal(status.data.actor.id, adminId);
  assert.equal(status.data.impersonating.active, true);
  assert.equal(status.data.impersonating.readOnly, true);

  // Admin can read Rohan's todos
  const todos = await apiReq(adminJar, 'GET', '/api/todos');
  assert.equal(todos.status, 200);
  assert.equal(todos.data.length, 1);
  assert.equal(todos.data[0].title, 'Finish OS lab');

  // Read-only mode blocks mutations
  const blockedPost = await apiReq(adminJar, 'POST', '/api/todos', { title: 'Should block' });
  assert.equal(blockedPost.status, 403);
  assert.equal(blockedPost.data.readOnlyBlocked, true);

  // Telemetry collect during impersonation is ignored and never pollutes Rohan's analytics
  const ignoredCollect = await apiReq(adminJar, 'POST', '/api/usage/collect', {
    sessionKey: 'admin-should-not-log',
    page: 'todos',
    activeSeconds: 99,
    events: [{ type: 'page_view', page: 'todos' }],
  });
  assert.equal(ignoredCollect.data.ignored, true);

  // Unlock Edit Mode, verify sensitive credential/Classroom links stay blocked even in Edit Mode
  const unlock = await apiReq(adminJar, 'PATCH', '/api/admin/impersonate', { readOnly: false });
  assert.equal(unlock.status, 200);
  assert.equal((await apiReq(adminJar, 'POST', '/api/auth/change-passcode', {})).status, 403);
  assert.equal(
    (await apiReq(adminJar, 'POST', '/api/integrations/classroom/connect', {})).status,
    403
  );

  // In Edit Mode, admin can intentionally create a todo in Rohan's workspace without polluting Rohan's usage tracker
  const editTodo = await apiReq(adminJar, 'POST', '/api/todos', { title: 'Admin assisted task' });
  assert.equal(editTodo.status, 201);
  assert.equal(editTodo.data.user_id, userBId);

  // Admin can still access admin endpoints (requireAdmin uses actorUser!)
  const afterDetail = (
    await apiReq(adminJar, 'GET', `/api/admin/analytics/users/${userBId}?days=30`)
  ).data;
  assert.equal(afterDetail.summary.activeSeconds, beforeDetail.summary.activeSeconds);
  assert.equal(afterDetail.summary.apiRequests, beforeDetail.summary.apiRequests);
  assert.equal(afterDetail.summary.pageViews, beforeDetail.summary.pageViews);
  assert.equal(afterDetail.recentSessions.length, beforeDetail.recentSessions.length);

  // Verify Rohan's last_login_at & token_version untouched
  const afterUser = await db.queryGet(
    'SELECT last_login_at, token_version FROM users WHERE id = ?',
    [userBId]
  );
  assert.equal(afterUser.last_login_at, beforeUser.last_login_at);
  assert.equal(afterUser.token_version, beforeUser.token_version);

  // Exit anonymous profile view
  const stop = await apiReq(adminJar, 'POST', '/api/admin/impersonate/stop', {});
  assert.equal(stop.status, 200);
  assert.equal(adminJar.dayos_admin_view, undefined);

  const postStopStatus = await apiReq(adminJar, 'GET', '/api/auth/status');
  assert.equal(postStopStatus.data.user.id, adminId);
  assert.equal(postStopStatus.data.impersonating, null);

  // Switch to Temp User C and delete User C while viewing User C
  await apiReq(adminJar, 'POST', '/api/admin/impersonate', { userId: userCId, readOnly: true });
  const delRes = await apiReq(adminJar, 'DELETE', `/api/admin/users/${userCId}`);
  assert.equal(delRes.status, 200);
  assert.equal(adminJar.dayos_admin_view, undefined);
});
