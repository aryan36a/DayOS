import crypto from 'node:crypto';
import { Router } from 'express';
import { queryAll, queryGet, runSql, withTransaction } from './db.mjs';
import { normalizeItem, classroomDue, safeUrl, cleanFolder, linkDocument, readLimitedBody, persistImportedFile, matchCourseToTimetable, MAX_FILE_BYTES } from './classroom-data.mjs';

const BASE_SCOPES = ['openid', 'email',
  'https://www.googleapis.com/auth/classroom.courses.readonly',
  'https://www.googleapis.com/auth/classroom.coursework.me.readonly',
  'https://www.googleapis.com/auth/classroom.courseworkmaterials.readonly',
  'https://www.googleapis.com/auth/classroom.announcements.readonly'];
// Google's OAuth server normalizes classroom.coursework.me.readonly to classroom.student-submissions.me.readonly.
const SCOPE_ALIASES = {
  'https://www.googleapis.com/auth/classroom.coursework.me.readonly': [
    'https://www.googleapis.com/auth/classroom.coursework.me.readonly',
    'https://www.googleapis.com/auth/classroom.student-submissions.me.readonly',
  ],
  'https://www.googleapis.com/auth/classroom.student-submissions.me.readonly': [
    'https://www.googleapis.com/auth/classroom.student-submissions.me.readonly',
    'https://www.googleapis.com/auth/classroom.coursework.me.readonly',
  ],
};
function hasRequiredScopes(scopeValue) {
  const granted = new Set(String(scopeValue || '').split(/\s+/).filter(Boolean));
  return BASE_SCOPES
    .filter((scope) => scope.startsWith('https://'))
    .every((scope) => (SCOPE_ALIASES[scope] || [scope]).some((candidate) => granted.has(candidate)));
}
const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.readonly';
const ROSTER_SCOPE = 'https://www.googleapis.com/auth/classroom.rosters.readonly';
const ROSTER_WRITE_SCOPE = 'https://www.googleapis.com/auth/classroom.rosters';
const COOKIE = 'dayos_classroom_oauth';
const COOKIE_PATH = '/api/integrations/classroom';
const RESOURCES = {
  coursework: { path: 'courseWork', field: 'courseWork' },
  materials: { path: 'courseWorkMaterials', field: 'courseWorkMaterial' },
  announcements: { path: 'announcements', field: 'announcements' },
};
class ClassroomError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}
const digest = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.length === b.length &&
  crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

export function classroomConfig() {
  const config = {
    clientId: process.env.GOOGLE_CLIENT_ID?.trim(), clientSecret: process.env.GOOGLE_CLIENT_SECRET?.trim(),
    redirectUri: process.env.GOOGLE_CLASSROOM_REDIRECT_URI?.trim(), appUrl: process.env.GOOGLE_CLASSROOM_APP_URL?.trim(),
    key: Buffer.from(process.env.GOOGLE_TOKEN_ENCRYPTION_KEY || '', 'base64'),
    timeZone: process.env.CLASSROOM_TIME_ZONE || 'Asia/Kolkata',
  };
  if (!config.clientId || !config.clientSecret || !config.redirectUri || !config.appUrl || config.key.length !== 32) return null;
  try {
    for (const value of [config.redirectUri, config.appUrl]) {
      const url = new URL(value);
      if (url.username || url.password || url.hash || url.search) return null;
      if (url.protocol !== 'https:' && !(process.env.NODE_ENV !== 'production' && url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) return null;
    }
    if (new URL(config.redirectUri).pathname !== `${COOKIE_PATH}/callback`) return null;
    new Intl.DateTimeFormat('en', { timeZone: config.timeZone }).format();
  } catch { return null; }
  return config;
}

export function encryptTokens(tokens, userId, key) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(`dayos-classroom:${userId}`));
  const body = Buffer.concat([cipher.update(JSON.stringify(tokens), 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), body].map((part) => part.toString('base64url')).join('.');
}

export function decryptTokens(value, userId, key) {
  try {
    const [iv, tag, body] = value.split('.').map((part) => Buffer.from(part, 'base64url'));
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(Buffer.from(`dayos-classroom:${userId}`));
    decipher.setAuthTag(tag);
    return JSON.parse(Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8'));
  } catch { throw new ClassroomError('Reconnect Google Classroom to renew this connection.', 409); }
}

function configRequired() {
  const config = classroomConfig();
  if (!config) throw new ClassroomError('Google Classroom needs to be configured on the DayOS server.', 503);
  return config;
}

function checkedId(value) {
  const id = String(value || '');
  if (!/^[a-zA-Z0-9_-]{1,200}$/.test(id)) throw new ClassroomError('Invalid Classroom identifier.');
  return encodeURIComponent(id);
}

export function createClassroomRouter({ fetchImpl = globalThis.fetch } = {}) {
  const router = Router();
  const busy = new Set();
  const refreshing = new Map();
  router.use((_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });
  // Mutations originate from the configured DayOS frontend, including Vite in development.
  router.use((req, _res, next) => {
    if (['POST', 'DELETE', 'PATCH'].includes(req.method)) {
      const config = configRequired();
      if (req.get('origin') !== new URL(config.appUrl).origin) throw new ClassroomError('Open this action from DayOS.', 403);
    }
    next();
  });

  async function exclusive(userId, action) {
    if (busy.has(userId)) throw new ClassroomError('A Classroom operation is already running. Please wait.', 409);
    busy.add(userId);
    try { return await action(); } finally { busy.delete(userId); }
  }
  async function fetchRemote(url, options = {}, timeout = 20000) {
    try { return await fetchImpl(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(timeout) }); }
    catch { throw new ClassroomError('Google could not be reached. Please try again.', 502); }
  }
  async function tokenExchange(params) {
    const config = configRequired();
    const response = await fetchRemote('https://oauth2.googleapis.com/token', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: config.clientId, client_secret: config.clientSecret, ...params }),
    });
    const data = await response.json();
    if (!response.ok || !data.access_token) throw new ClassroomError('Google authorization expired or was revoked. Reconnect Classroom.', 401);
    return { ...data, expires_at: Date.now() + Number(data.expires_in || 3600) * 1000 };
  }
  async function connection(userId) {
    const row = await queryGet('SELECT * FROM classroom_connections WHERE user_id = ?', [userId]);
    if (!row) throw new ClassroomError('Connect Google Classroom first.', 409);
    return row;
  }
  async function accessToken(userId, force = false) {
    const row = await connection(userId);
    const config = configRequired();
    const tokens = decryptTokens(row.tokens_encrypted, userId, config.key);
    if (!force && tokens.expires_at > Date.now() + 60000) return tokens.access_token;
    if (refreshing.has(userId)) return refreshing.get(userId);
    if (!tokens.refresh_token) throw new ClassroomError('Reconnect Classroom to keep accessing your courses.', 401);
    const promise = (async () => {
      const fresh = await tokenExchange({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token });
      const merged = { ...tokens, ...fresh };
      const result = await runSql(`UPDATE classroom_connections SET tokens_encrypted = ? WHERE user_id = ? AND account_id = ? AND tokens_encrypted = ?`,
        [encryptTokens(merged, userId, config.key), userId, row.account_id, row.tokens_encrypted]);
      if (!result.changes) throw new ClassroomError('Your Google connection changed. Reload Classroom.', 409);
      return merged.access_token;
    })();
    refreshing.set(userId, promise);
    try { return await promise; } finally { refreshing.delete(userId); }
  }
  async function google(userId, path, params = {}, drive = false, binary = false) {
    const url = new URL(path, drive ? 'https://www.googleapis.com/drive/v3/' : 'https://classroom.googleapis.com/v1/');
    for (const [key, value] of Object.entries(params)) if (value !== undefined && value !== '') url.searchParams.set(key, String(value));
    let response;
    for (let attempt = 0; attempt < 2; attempt++) {
      const token = await accessToken(userId, attempt === 1);
      response = await fetchRemote(url.href, { headers: { Authorization: `Bearer ${token}` } }, binary ? 60000 : 20000);
      if (response.status !== 401) break;
    }
    if (!response.ok) {
      const messages = {
        401: 'Reconnect Classroom to renew Google access.',
        403: 'Google denied access. Check the granted permissions, enabled APIs, or your college account restrictions.',
        404: 'This Classroom item or attachment is no longer available.',
        429: 'Google is temporarily limiting requests. Try again shortly.',
      };
      throw new ClassroomError(messages[response.status] || 'Google could not complete this request.', response.status === 429 ? 429 : response.status === 404 ? 404 : response.status === 403 ? 403 : 502);
    }
    return binary ? response : response.json();
  }
  async function getItem(userId, courseId, kind, itemId) {
    const resource = RESOURCES[kind];
    if (!resource) throw new ClassroomError('Choose assignments, materials, or announcements.');
    return google(userId, `courses/${checkedId(courseId)}/${resource.path}/${checkedId(itemId)}`);
  }
  function hasRosterScope(scopesValue) {
    const scopes = new Set(String(scopesValue || '').split(/\s+/).filter(Boolean));
    return scopes.has(ROSTER_SCOPE) || scopes.has(ROSTER_WRITE_SCOPE);
  }
  async function loadTimetableContext(userId, semesterNumber = null) {
    let sem = null;
    if (Number.isFinite(semesterNumber) && semesterNumber > 0) {
      sem = await queryGet('SELECT id, sem_number FROM semesters WHERE user_id = ? AND sem_number = ?', [userId, semesterNumber]);
    }
    if (!sem) {
      const setting = await queryGet("SELECT value FROM user_settings WHERE user_id = ? AND key = 'active_semester'", [userId]);
      const activeNum = Number(setting?.value || 0);
      if (activeNum > 0) {
        sem = await queryGet('SELECT id, sem_number FROM semesters WHERE user_id = ? AND sem_number = ?', [userId, activeNum]);
      }
    }
    if (!sem) {
      sem = await queryGet("SELECT id, sem_number FROM semesters WHERE user_id = ? ORDER BY CASE WHEN status = 'active' THEN 0 ELSE 1 END, sem_number ASC LIMIT 1", [userId]);
    }
    const [allSubjects, semSubjects, semSlots] = await Promise.all([
      queryAll('SELECT id, semester_id, code, name, instructor FROM subjects WHERE user_id = ?', [userId]),
      sem ? queryAll('SELECT id, semester_id, code, name, instructor FROM subjects WHERE user_id = ? AND semester_id = ? ORDER BY name ASC', [userId, sem.id]) : Promise.resolve([]),
      sem ? queryAll('SELECT subject_id, slot_type, instructor FROM timetable_slots WHERE user_id = ? AND semester_id = ?', [userId, sem.id]) : Promise.resolve([]),
    ]);
    return { sem, allSubjectsMap: new Map(allSubjects.map((s) => [s.id, s])), semSubjects, semSlots };
  }
  async function resolveHostName(userId, course, rostersEnabled) {
    if (!rostersEnabled) return '';
    try {
      const data = await google(userId, `courses/${checkedId(course.id)}/teachers`, { pageSize: 20 });
      const teachers = Array.isArray(data?.teachers) ? data.teachers : [];
      const owner = teachers.find((t) => String(t.userId) === String(course.ownerId)) || teachers[0];
      return String(owner?.profile?.name?.fullName || '').trim();
    } catch { return ''; }
  }
  async function enrichCourses(userId, rawCourses = [], semesterNumber = null) {
    const [row, overrides, ctx] = await Promise.all([
      connection(userId),
      queryAll('SELECT * FROM classroom_course_settings WHERE user_id = ?', [userId]),
      loadTimetableContext(userId, semesterNumber),
    ]);
    const rostersEnabled = hasRosterScope(row.scopes);
    const overrideMap = new Map(overrides.map((entry) => [String(entry.course_id), entry]));
    const hostNames = await Promise.all(rawCourses.map((course) => {
      const saved = overrideMap.get(String(course.id));
      if (saved?.host_name) return Promise.resolve(saved.host_name);
      return resolveHostName(userId, course, rostersEnabled);
    }));
    return rawCourses.map((course, idx) => {
      const saved = overrideMap.get(String(course.id));
      const hostName = hostNames[idx] || '';
      const auto = matchCourseToTimetable({ course, hostName, subjects: ctx.semSubjects, slots: ctx.semSlots });
      const linkedId = saved?.subject_id ?? auto?.subjectId ?? null;
      const linked = linkedId ? ctx.allSubjectsMap.get(linkedId) : null;
      const name = saved?.custom_name || auto?.properName || course.name;
      const faculty = saved?.faculty || auto?.faculty || '';
      return {
        id: course.id,
        name,
        rawName: course.name,
        customName: saved?.custom_name || '',
        section: course.section || '',
        description: course.description || '',
        state: course.courseState,
        url: safeUrl(course.alternateLink),
        faculty,
        hostName,
        subjectId: linked ? linked.id : null,
        subjectCode: linked?.code || auto?.subjectCode || '',
        subjectName: linked?.name || auto?.subjectName || '',
        renamed: name !== course.name,
      };
    });
  }

  router.get('/status', async (req, res) => {
    const row = await queryGet('SELECT email, scopes, connected_at FROM classroom_connections WHERE user_id = ?', [req.user.id]);
    const granted = new Set(String(row?.scopes || '').split(/\s+/).filter(Boolean));
    res.json({ configured: Boolean(classroomConfig()), connected: Boolean(row), email: row?.email || '',
      driveEnabled: granted.has(DRIVE_SCOPE), rostersEnabled: hasRosterScope(row?.scopes), connectedAt: row?.connected_at || '' });
  });
  router.post('/connect', async (req, res) => {
    const config = configRequired();
    const state = crypto.randomBytes(32).toString('base64url');
    const browserToken = crypto.randomBytes(32).toString('base64url');
    const verifier = crypto.randomBytes(48).toString('base64url');
    const scopes = [
      ...BASE_SCOPES,
      ...(req.body?.includeDrive === true ? [DRIVE_SCOPE] : []),
      ...(req.body?.includeRosters === true ? [ROSTER_SCOPE] : []),
    ];
    await runSql('DELETE FROM classroom_oauth_states WHERE expires_at < ? OR user_id = ?', [Date.now(), req.user.id]);
    await runSql(`INSERT INTO classroom_oauth_states (state_hash, user_id, browser_hash, verifier, requested_scopes, expires_at) VALUES (?, ?, ?, ?, ?, ?)`,
      [digest(state), req.user.id, digest(browserToken), verifier, scopes.join(' '), Date.now() + 10 * 60 * 1000]);
    res.cookie(COOKIE, browserToken, { httpOnly: true, secure: new URL(config.redirectUri).protocol === 'https:', sameSite: 'lax', path: COOKIE_PATH, maxAge: 10 * 60 * 1000 });
    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    const params = { client_id: config.clientId, redirect_uri: config.redirectUri, response_type: 'code', access_type: 'offline',
      prompt: 'consent', include_granted_scopes: 'true', scope: scopes.join(' '), state,
      code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' };
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    res.json({ url: url.href });
  });
  router.get('/callback', async (req, res) => {
    const config = configRequired();
    const finish = (result) => { const url = new URL(config.appUrl); url.searchParams.set('classroom', result); return res.redirect(303, url.href); };
    const state = await queryGet('SELECT * FROM classroom_oauth_states WHERE state_hash = ? AND user_id = ?', [digest(req.query.state || ''), req.user.id]);
    if (!state || state.expires_at < Date.now() || !same(state.browser_hash, digest(req.cookies?.[COOKIE] || ''))) return finish('invalid_state');
    const consumed = await runSql('DELETE FROM classroom_oauth_states WHERE state_hash = ?', [state.state_hash]);
    res.clearCookie(COOKIE, { path: COOKIE_PATH });
    if (!consumed.changes) return finish('invalid_state');
    if (req.query.error) return finish('denied');
    if (typeof req.query.code !== 'string') return finish('error');
    try {
      await exclusive(req.user.id, async () => {
        const tokens = await tokenExchange({ grant_type: 'authorization_code', code: req.query.code, redirect_uri: config.redirectUri, code_verifier: state.verifier });
        const profileResponse = await fetchRemote('https://openidconnect.googleapis.com/v1/userinfo', { headers: { Authorization: `Bearer ${tokens.access_token}` } });
        if (!profileResponse.ok) throw new ClassroomError('Google account could not be verified.');
        const profile = await profileResponse.json();
        if (!profile.sub || !profile.email || !profile.email_verified) throw new ClassroomError('A verified Google email is required.');
        if (!hasRequiredScopes(tokens.scope)) {
          console.error('Classroom OAuth missing required scopes:', tokens.scope || '');
          return finish('permissions');
        }
        const previous = await queryGet('SELECT * FROM classroom_connections WHERE user_id = ?', [req.user.id]);
        if (!tokens.refresh_token && previous?.account_id === profile.sub) {
          tokens.refresh_token = decryptTokens(previous.tokens_encrypted, req.user.id, config.key).refresh_token;
        }
        if (!tokens.refresh_token) throw new ClassroomError('Offline access was not granted.');
        await runSql(`INSERT INTO classroom_connections (user_id, account_id, email, tokens_encrypted, scopes, connected_at)
          VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET account_id = excluded.account_id, email = excluded.email,
          tokens_encrypted = excluded.tokens_encrypted, scopes = excluded.scopes, connected_at = excluded.connected_at`,
        [req.user.id, profile.sub, profile.email, encryptTokens(tokens, req.user.id, config.key), tokens.scope, new Date().toISOString()]);
      });
      if (!res.headersSent) return finish('connected');
    } catch (error) {
      console.error('Classroom OAuth callback error:', error instanceof Error ? error.message : error);
      if (!res.headersSent) return finish('error');
    }
  });
  router.post('/disconnect', async (req, res) => exclusive(req.user.id, async () => {
    const row = await connection(req.user.id);
    let revoked = false;
    try {
      const tokens = decryptTokens(row.tokens_encrypted, req.user.id, configRequired().key);
      const response = await fetchRemote('https://oauth2.googleapis.com/revoke', { method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: tokens.refresh_token || tokens.access_token }) });
      revoked = response.ok;
    } catch {}
    await runSql('DELETE FROM classroom_connections WHERE user_id = ?', [req.user.id]);
    await runSql('DELETE FROM classroom_oauth_states WHERE user_id = ?', [req.user.id]);
    res.json({ ok: true, revoked });
  }));
  router.get('/courses', async (req, res) => {
    const semesterId = req.query.semesterId ? Number(req.query.semesterId) : null;
    const data = await google(req.user.id, 'courses', { studentId: 'me', pageSize: 50, pageToken: String(req.query.pageToken || '') });
    const courses = await enrichCourses(req.user.id, data.courses || [], semesterId);
    res.json({ courses, nextPageToken: data.nextPageToken || '' });
  });
  router.patch('/courses/:courseId', async (req, res) => {
    const userId = req.user.id;
    const courseId = String(req.params.courseId || '');
    checkedId(courseId);
    const { customName, faculty, subjectId, hostName, rawName } = req.body || {};
    const existing = await queryGet('SELECT * FROM classroom_course_settings WHERE user_id = ? AND course_id = ?', [userId, courseId]);
    let resolvedSubjectId = existing?.subject_id ?? null;
    if (subjectId !== undefined) {
      if (subjectId === null || subjectId === '') {
        resolvedSubjectId = null;
      } else {
        const sub = await queryGet('SELECT id FROM subjects WHERE id = ? AND user_id = ?', [Number(subjectId), userId]);
        if (!sub) throw new ClassroomError('Choose one of your subjects.', 404);
        resolvedSubjectId = sub.id;
      }
    }
    const cleanField = (val, prev = '') => (val === undefined ? prev : String(val || '').trim().slice(0, 200));
    const nextCustomName = cleanField(customName, existing?.custom_name || '');
    const nextFaculty = cleanField(faculty, existing?.faculty || '');
    const nextHostName = cleanField(hostName, existing?.host_name || '');
    const nextRawName = cleanField(rawName, existing?.raw_name || '');
    await runSql(`INSERT INTO classroom_course_settings (user_id, course_id, custom_name, faculty, subject_id, host_name, raw_name, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(user_id, course_id) DO UPDATE SET
        custom_name = excluded.custom_name, faculty = excluded.faculty, subject_id = excluded.subject_id,
        host_name = excluded.host_name, raw_name = excluded.raw_name, updated_at = excluded.updated_at`,
    [userId, courseId, nextCustomName, nextFaculty, resolvedSubjectId, nextHostName, nextRawName, new Date().toISOString()]);
    res.json({ ok: true, courseId, customName: nextCustomName, faculty: nextFaculty, subjectId: resolvedSubjectId, hostName: nextHostName, rawName: nextRawName });
  });
  router.post('/courses/auto-match', async (req, res) => exclusive(req.user.id, async () => {
    const userId = req.user.id;
    const semesterId = req.body?.semesterId ? Number(req.body.semesterId) : null;
    const overwrite = req.body?.overwrite === true;
    const rawCourses = [];
    const seenCourseIds = new Set();
    const seenTokens = new Set(['']);
    let pageToken = '';
    for (let page = 0; page < 10; page++) {
      const data = await google(userId, 'courses', { studentId: 'me', pageSize: 50, pageToken });
      for (const course of data.courses || []) {
        if (course?.id && !seenCourseIds.has(String(course.id))) {
          seenCourseIds.add(String(course.id));
          rawCourses.push(course);
        }
      }
      if (!data.nextPageToken || seenTokens.has(data.nextPageToken)) break;
      pageToken = data.nextPageToken;
      seenTokens.add(pageToken);
    }
    const [row, existingRows, ctx] = await Promise.all([
      connection(userId),
      queryAll('SELECT * FROM classroom_course_settings WHERE user_id = ?', [userId]),
      loadTimetableContext(userId, semesterId),
    ]);
    const rostersEnabled = hasRosterScope(row.scopes);
    const existingMap = new Map(existingRows.map((entry) => [String(entry.course_id), entry]));
    const hostNames = await Promise.all(rawCourses.map((course) => {
      const saved = existingMap.get(String(course.id));
      return resolveHostName(userId, course, rostersEnabled).then((resolved) => resolved || saved?.host_name || '');
    }));
    let updated = 0;
    const now = new Date().toISOString();
    await withTransaction(async (tx) => {
      for (let i = 0; i < rawCourses.length; i++) {
        const course = rawCourses[i];
        const hostName = hostNames[i] || '';
        const existing = existingMap.get(String(course.id));
        const auto = matchCourseToTimetable({ course, hostName, subjects: ctx.semSubjects, slots: ctx.semSlots });
        if (!auto && !hostName) continue;
        const customName = overwrite ? (auto?.properName || '') : (existing?.custom_name || auto?.properName || '');
        const faculty = overwrite ? (auto?.faculty || '') : (existing?.faculty || auto?.faculty || '');
        const subjectId = overwrite ? (auto?.subjectId ?? null) : (existing?.subject_id ?? auto?.subjectId ?? null);
        await runSql(`INSERT INTO classroom_course_settings (user_id, course_id, custom_name, faculty, subject_id, host_name, raw_name, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(user_id, course_id) DO UPDATE SET
            custom_name = excluded.custom_name, faculty = excluded.faculty, subject_id = excluded.subject_id,
            host_name = excluded.host_name, raw_name = excluded.raw_name, updated_at = excluded.updated_at`,
        [userId, String(course.id), customName, faculty, subjectId, hostName, String(course.name || ''), now], tx);
        updated++;
      }
    });
    const courses = await enrichCourses(userId, rawCourses, semesterId);
    res.json({ updated, courses });
  }));
  router.get('/courses/:courseId/items', async (req, res) => {
    const kind = String(req.query.kind || 'coursework');
    const resource = RESOURCES[kind];
    if (!resource) throw new ClassroomError('Invalid Classroom view.');
    const data = await google(req.user.id, `courses/${checkedId(req.params.courseId)}/${resource.path}`, { pageSize: 30, pageToken: String(req.query.pageToken || '') });
    res.json({ items: (data[resource.field] || []).map((item) => normalizeItem(item, kind, configRequired().timeZone)), nextPageToken: data.nextPageToken || '' });
  });
  router.get('/courses/:courseId/items/:itemId/submission', async (req, res) => {
    const data = await google(req.user.id, `courses/${checkedId(req.params.courseId)}/courseWork/${checkedId(req.params.itemId)}/studentSubmissions`, { userId: 'me', pageSize: 10 });
    const submission = data.studentSubmissions?.[0];
    res.json({ submission: submission ? { state: submission.state, late: Boolean(submission.late), grade: submission.assignedGrade ?? null,
      url: safeUrl(submission.alternateLink) } : null });
  });

  async function downloadDrive(userId, driveId) {
    const row = await connection(userId);
    if (!row.scopes.split(' ').includes(DRIVE_SCOPE)) throw new ClassroomError('Enable file imports to copy Drive attachments, or choose Save links.', 403);
    const id = checkedId(driveId);
    const metadata = await google(userId, `files/${id}`, { fields: 'id,name,mimeType,size,capabilities(canDownload)', supportsAllDrives: true }, true);
    if (metadata.capabilities?.canDownload === false) throw new ClassroomError('The owner has disabled downloads. Save this attachment as a link instead.');
    if (Number(metadata.size) > MAX_FILE_BYTES) throw new ClassroomError('This file exceeds the 25 MB import limit. Save it as a link instead.');
    const exports = {
      'application/vnd.google-apps.document': ['application/pdf', '.pdf'],
      'application/vnd.google-apps.presentation': ['application/vnd.openxmlformats-officedocument.presentationml.presentation', '.pptx'],
      'application/vnd.google-apps.spreadsheet': ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '.xlsx'],
      'application/vnd.google-apps.drawing': ['application/pdf', '.pdf'],
    };
    const format = exports[metadata.mimeType];
    if (metadata.mimeType?.startsWith('application/vnd.google-apps.') && !format) throw new ClassroomError('This Google file cannot be copied here. Save it as a link instead.');
    const response = format
      ? await google(userId, `files/${id}/export`, { mimeType: format[0] }, true, true)
      : await google(userId, `files/${id}`, { alt: 'media', supportsAllDrives: true }, true, true);
    return { title: `${metadata.name || 'Classroom file'}${format?.[1] || ''}`, mime: format?.[0] || metadata.mimeType || 'application/octet-stream', bytes: await readLimitedBody(response) };
  }

  router.post('/import', async (req, res) => exclusive(req.user.id, async () => {
    const userId = req.user.id;
    const { courseId, itemId, kind, subjectId, semesterId, createTodo = false, createAssignment = false,
      includePost = false, attachmentKeys = [], fileMode = 'links' } = req.body || {};
    if (!Array.isArray(attachmentKeys) || attachmentKeys.length > 20 || !['links', 'copy'].includes(fileMode)) throw new ClassroomError('Choose up to 20 attachments and a valid import mode.');
    if (![createTodo, createAssignment, includePost].every((value) => typeof value === 'boolean')) throw new ClassroomError('Invalid import options.');
    if (!createTodo && !createAssignment && !includePost && !attachmentKeys.length) throw new ClassroomError('Select something to import.');
    const subject = await queryGet(`SELECT s.* FROM subjects s JOIN semesters sem ON sem.id = s.semester_id
      WHERE s.id = ? AND s.user_id = ? AND sem.user_id = ? AND sem.sem_number = ?`, [Number(subjectId), userId, userId, Number(semesterId)]);
    if (!subject) throw new ClassroomError('Choose one of your subjects in the selected semester.', 404);
    const row = await connection(userId);
    // Re-fetch from Google: titles, links and attachment IDs are never trusted from the client.
    const remote = await getItem(userId, courseId, kind, itemId);
    const item = normalizeItem(remote, kind, configRequired().timeZone);
    const selected = [...new Set(attachmentKeys.map(String))].map((key) => item.materials.find((m) => m.key === key));
    if (selected.some((m) => !m)) throw new ClassroomError('The attachment list changed. Refresh the post and select again.');
    const folder = cleanFolder(req.body.folderPath);
    const baseKey = `${row.account_id}:${courseId}:${kind}:${itemId}`;
    const result = { created: { todos: 0, assignments: 0, files: 0 }, skipped: 0, errors: [] };
    const now = new Date().toISOString();
    let assignmentId = null;
    await withTransaction(async (tx) => {
      const linkedAssignment = await queryGet('SELECT id FROM assignments WHERE user_id = ? AND subject_id = ? AND classroom_key = ?', [userId, subject.id, baseKey], tx);
      assignmentId = linkedAssignment?.id || null;
      if (createAssignment) {
        const existing = linkedAssignment;
        if (existing) { assignmentId = existing.id; result.skipped++; }
        else {
          const created = await runSql(`INSERT INTO assignments (user_id, semester_id, subject_id, title, description, assignment_type, status, priority, due_date, due_time, max_marks, source_url, classroom_key, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, 'Assignment', 'pending', 'medium', ?, ?, ?, ?, ?, ?, ?)`,
          [userId, subject.semester_id, subject.id, item.title, item.description, item.dueDate, item.dueTime, item.maxPoints, item.url, baseKey, now, now], tx);
          assignmentId = created.lastInsertRowid;
          result.created.assignments++;
        }
      }
      if (createTodo) {
        const existing = await queryGet('SELECT id FROM todos WHERE user_id = ? AND subject_id = ? AND classroom_key = ?', [userId, subject.id, baseKey], tx);
        if (existing) result.skipped++;
        else {
          await runSql(`INSERT INTO todos (user_id, title, notes, due_date, due_time, priority, category, semester_id, subject_id, assignment_id, resource_url, source_url, classroom_key, created_at)
            VALUES (?, ?, ?, ?, ?, 'medium', 'Assignments', ?, ?, ?, ?, ?, ?, ?)`,
          [userId, item.title, item.description, item.dueDate, item.dueTime, subject.semester_id, subject.id, assignmentId, item.url, item.url, baseKey, now], tx);
          result.created.todos++;
        }
      }
      if (assignmentId) {
        // Imports can happen on separate visits; connect earlier local copies without resetting progress.
        await runSql('UPDATE todos SET assignment_id = ? WHERE user_id = ? AND subject_id = ? AND classroom_key = ? AND assignment_id IS NULL',
          [assignmentId, userId, subject.id, baseKey], tx);
      }
    });
    const toImport = [...(includePost ? [{ key: 'post', title: item.title, url: item.url, description: item.description, type: 'link' }] : []), ...selected];
    for (const material of toImport) {
      const key = `${baseKey}:${material.key}:${fileMode === 'copy' && material.type === 'drive' ? 'copy' : 'link'}`;
      try {
        const exists = await queryGet('SELECT id FROM subject_files WHERE user_id = ? AND subject_id = ? AND folder_path = ? AND classroom_key = ?', [userId, subject.id, folder, key]);
        if (exists) { result.skipped++; continue; }
        const file = fileMode === 'copy' && material.type === 'drive' ? await downloadDrive(userId, material.driveId)
          : { title: `${material.title}.html`, mime: 'text/html', bytes: linkDocument(material.title, material.url, material.description || '') };
        const saved = await persistImportedFile({ userId, subject, folder, key, ...file, sourceUrl: material.url, assignmentId });
        if (saved.skipped) result.skipped++; else result.created.files++;
      } catch (error) {
        result.errors.push({ title: material.title, message: error instanceof ClassroomError || /25 MB/.test(error.message) ? error.message : 'This attachment could not be imported. Try again.' });
      }
    }
    res.json(result);
  }));
  router.use((error, _req, res, _next) => {
    res.status(error instanceof ClassroomError ? error.status : 500).json({ error: error instanceof ClassroomError ? error.message : 'Classroom could not complete this action. Please try again.' });
  });
  return router;
}
