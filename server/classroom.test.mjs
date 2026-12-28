import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import express from 'express';
import cookieParser from 'cookie-parser';

// The tests never load .env or contact Google, Turso, S3, or the user's database.
const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'dayos-classroom-test-'));
Object.assign(process.env, {
  DATA_DIR: scratch, FILES_DIR: path.join(scratch, 'files'), TURSO_DATABASE_URL: '', TURSO_AUTH_TOKEN: '', S3_BUCKET: '',
  NODE_ENV: 'test', GOOGLE_CLIENT_ID: 'test-client', GOOGLE_CLIENT_SECRET: 'test-secret',
  GOOGLE_CLASSROOM_APP_URL: 'http://localhost:5173', GOOGLE_CLASSROOM_REDIRECT_URI: 'http://localhost:3001/api/integrations/classroom/callback',
  GOOGLE_TOKEN_ENCRYPTION_KEY: crypto.randomBytes(32).toString('base64'), CLASSROOM_TIME_ZONE: 'Asia/Kolkata',
});
const db = await import('./db.mjs');
const { createClassroomRouter, decryptTokens, encryptTokens, classroomConfig } = await import('./classroom.mjs');
const { classroomDue, normalizeMaterials, linkDocument, readLimitedBody, matchCourseToTimetable } = await import('./classroom-data.mjs');
let server, base, subjectId, otherSubjectId;
let grantedScopes = '';
let tokenCalls = 0;
let fileCopies = 0;
let copyDenied = false;
let expiredRefresh = false;
const remoteRequests = [];
const item = {
  id: 'work-1', title: 'Feature engineering', description: 'Read the notes and solve the exercise.',
  alternateLink: 'https://classroom.google.com/c/course-1/a/work-1/details', maxPoints: 20,
  dueDate: { year: 2026, month: 12, day: 29 }, dueTime: { hours: 20, minutes: 30 },
  materials: [{ driveFile: { driveFile: { id: 'drive-1', title: 'Lecture notes', alternateLink: 'https://docs.google.com/document/d/drive-1/edit' } } },
    { link: { title: 'Reference', url: 'https://example.com/reference' } }],
};
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
async function googleMock(input, options = {}) {
  const url = new URL(input);
  remoteRequests.push(url);
  if (url.href === 'https://oauth2.googleapis.com/token') {
    tokenCalls++;
    if (expiredRefresh && options.body.get('grant_type') === 'refresh_token') return json({ error: 'invalid_grant' }, 400);
    return json({ access_token: 'fixture-access', refresh_token: 'fixture-refresh', expires_in: 3600, scope: grantedScopes });
  }
  if (url.href === 'https://openidconnect.googleapis.com/v1/userinfo') return json({ sub: 'google-account-1', email: 'student@example.com', email_verified: true });
  if (url.href === 'https://oauth2.googleapis.com/revoke') return json({});
  assert.equal(options.headers.Authorization, 'Bearer fixture-access');
  if (url.pathname === '/v1/courses') {
    const token = url.searchParams.get('pageToken');
    if (token === 'courses-page-2') return json({ courses: [], nextPageToken: '' });
    return json({ courses: [{ id: 'course-1', name: 'Machine Learning', courseState: 'ACTIVE', ownerId: 'teacher-1' }], nextPageToken: 'courses-page-2' });
  }
  if (url.pathname === '/v1/courses/course-1/teachers') return json({ teachers: [{ userId: 'teacher-1', profile: { name: { fullName: 'Mahadevi Namose' } } }] });
  if (url.pathname.endsWith('/studentSubmissions')) return json({ studentSubmissions: [{ state: 'RETURNED', assignedGrade: 17, late: false }] });
  if (url.pathname === '/v1/courses/course-1/courseWork') return json({ courseWork: [item], nextPageToken: 'posts-page-2' });
  if (url.pathname === '/v1/courses/course-1/courseWorkMaterials') return json({ courseWorkMaterial: [{ ...item, id: 'material-1' }] });
  if (url.pathname === '/v1/courses/course-1/announcements') return json({ announcements: [{ id: 'announcement-1', text: 'Bring your lab journal', materials: item.materials }] });
  if (url.pathname === '/v1/courses/course-1/courseWork/work-1') return json(item);
  if (url.pathname === '/v1/courses/course-1/courseWorkMaterials/material-1') return json({ ...item, id: 'material-1' });
  if (url.pathname === '/drive/v3/files/drive-1') return json({ name: 'Lecture notes', mimeType: 'application/vnd.google-apps.document', capabilities: { canDownload: !copyDenied } });
  if (url.pathname === '/drive/v3/files/drive-1/export') { fileCopies++; assert.equal(url.searchParams.get('mimeType'), 'application/pdf'); return new Response('%PDF-fixture'); }
  throw new Error(`Unexpected Google request: ${url.href}`);
}
async function request(route, body, userId = 1, headers = {}) {
  const response = await fetch(`${base}${route}`, { method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'http://localhost:5173', 'x-test-user': String(userId), ...headers },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}), redirect: 'manual' });
  return response;
}
async function connect(includeDrive = false) {
  const response = await request('/connect', { includeDrive });
  assert.equal(response.status, 200);
  const { url } = await response.json();
  const authorization = new URL(url);
  grantedScopes = authorization.searchParams.get('scope');
  const state = authorization.searchParams.get('state');
  const cookie = response.headers.get('set-cookie').split(';')[0];
  assert.equal(authorization.searchParams.get('access_type'), 'offline');
  assert.equal(authorization.searchParams.get('code_challenge_method'), 'S256');
  return { state, cookie };
}
async function completeAuth(flow, userId = 1) {
  return request(`/callback?state=${flow.state}&code=fixture-code`, undefined, userId, { Cookie: flow.cookie });
}
const importBody = (extra = {}) => ({ courseId: 'course-1', kind: 'coursework', itemId: 'work-1', semesterId: 1, subjectId, folderPath: 'Notes/Unit 1', ...extra });

before(async () => {
  await db.initSchema();
  await db.initSchema();
  for (const id of [1, 2]) {
    await db.runSql(`INSERT INTO users (id, username, display_name, password_hash, password_salt, role, status, created_at) VALUES (?, ?, 'Test', 'unused', 'unused', 'user', 'approved', ?)`, [id, `fixture-${id}`, new Date().toISOString()]);
    await db.seedUserDefaults(id, 'Test');
    const semester = await db.queryGet('SELECT id FROM semesters WHERE user_id = ? AND sem_number = 1', [id]);
    const sub = await db.runSql(`INSERT INTO subjects (user_id, semester_id, name, created_at) VALUES (?, ?, 'Machine Learning', ?)`, [id, semester.id, new Date().toISOString()]);
    if (id === 1) subjectId = sub.lastInsertRowid; else otherSubjectId = sub.lastInsertRowid;
  }
  const app = express();
  app.use(express.json()); app.use(cookieParser());
  app.use((req, res, next) => { if (!req.get('x-test-user')) return res.sendStatus(401); req.user = { id: Number(req.get('x-test-user')) }; next(); });
  app.use('/api/integrations/classroom', createClassroomRouter({ fetchImpl: googleMock }));
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.on('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}/api/integrations/classroom`;
});
after(async () => {
  await new Promise((resolve) => server.close(resolve));
  await db.closeDb();
  // This exact directory was created by mkdtemp above, never a user-controlled path.
  await fs.rm(scratch, { recursive: true, force: true });
});

test('dates convert from UTC to IST, including midnight rollover; links are escaped', () => {
  assert.deepEqual(classroomDue(item), { date: '2026-12-30', time: '02:00' });
  assert.deepEqual(classroomDue({ dueDate: { year: 2026, month: 12, day: 29 } }), { date: '2026-12-29', time: '' });
  assert.deepEqual(normalizeMaterials([{ link: { url: 'javascript:alert(1)' } }]), []);
  assert.ok(linkDocument('<script>bad</script>', 'https://example.com').toString().includes('&lt;script&gt;'));
});

test('attachment identity survives reordering and changes when a file is replaced', () => {
  const original = normalizeMaterials(item.materials);
  const reordered = normalizeMaterials([...item.materials].reverse());
  assert.equal(original[0].key, reordered[1].key);
  assert.equal(original[1].key, reordered[0].key);
  const replaced = normalizeMaterials([{ driveFile: { driveFile: { id: 'replacement', title: 'Lecture notes' } } }]);
  assert.notEqual(original[0].key, replaced[0].key);
});
test('unauthenticated requests and foreign-origin mutations are refused', async () => {
  assert.equal((await fetch(`${base}/status`)).status, 401);
  assert.equal((await request('/connect', {}, 1, { Origin: 'https://unrelated.example' })).status, 403);
});
test('OAuth callback is bound to both the initiating browser and DayOS user and is single-use', async () => {
  const flow = await connect();
  const wrongBrowser = await request(`/callback?state=${flow.state}&code=fixture-code`);
  assert.match(wrongBrowser.headers.get('location'), /invalid_state/);
  assert.match((await completeAuth(flow, 2)).headers.get('location'), /invalid_state/);
  const response = await completeAuth(flow);
  assert.match(response.headers.get('location'), /classroom=connected/);
  assert.match((await completeAuth(flow)).headers.get('location'), /invalid_state/);
  const status = await (await request('/status')).json();
  assert.equal(status.email, 'student@example.com');
  assert.equal(status.driveEnabled, false);
  assert.ok(!JSON.stringify(status).includes('fixture-access'));
  const row = await db.queryGet('SELECT * FROM classroom_connections WHERE user_id = 1');
  assert.ok(!row.tokens_encrypted.includes('fixture-refresh'));
  assert.equal((await (await request('/status', undefined, 2)).json()).connected, false);
});
test('pagination and student-only submission filters reach the official API', async () => {
  const response = await (await request('/courses?pageToken=page-2')).json();
  assert.equal(response.nextPageToken, 'courses-page-2');
  assert.equal(remoteRequests.at(-1).searchParams.get('pageToken'), 'page-2');
  assert.equal(remoteRequests.at(-1).searchParams.get('studentId'), 'me');
  const posts = await (await request('/courses/course-1/items?kind=coursework&pageToken=work-2')).json();
  assert.equal(posts.items[0].dueDate, '2026-12-30');
  assert.equal(remoteRequests.at(-1).searchParams.get('pageToken'), 'work-2');
  const submission = await (await request('/courses/course-1/items/work-1/submission')).json();
  assert.equal(submission.submission.grade, 17);
  assert.equal(remoteRequests.at(-1).searchParams.get('userId'), 'me');
});

test('materials and announcements are available independently from assignments', async () => {
  const materials = await (await request('/courses/course-1/items?kind=materials')).json();
  assert.equal(materials.items[0].id, 'material-1');
  assert.equal(materials.items[0].kind, 'materials');
  const announcements = await (await request('/courses/course-1/items?kind=announcements')).json();
  assert.equal(announcements.items[0].title, 'Bring your lab journal');
  assert.equal(announcements.items[0].materials.length, 2);
});
test('selective imports use Google metadata and the chosen destination; duplicate retries preserve local progress', async () => {
  const body = importBody({ createTodo: true, createAssignment: true, attachmentKeys: [normalizeMaterials(item.materials)[1].key], title: 'Untrusted title' });
  const first = await (await request('/import', body)).json();
  assert.deepEqual(first.created, { todos: 1, assignments: 1, files: 1 });
  const todo = await db.queryGet('SELECT * FROM todos WHERE user_id = 1');
  assert.equal(todo.title, item.title);
  assert.equal(todo.due_date, '2026-12-30');
  assert.ok(todo.assignment_id);
  const files = await db.queryAll('SELECT * FROM subject_files WHERE user_id = 1');
  assert.equal(files.length, 1);
  assert.equal(files[0].folder_path, 'Notes/Unit 1');
  assert.equal(files[0].source_url, 'https://example.com/reference');
  await db.runSql('UPDATE todos SET completed = 1 WHERE id = ?', [todo.id]);
  const second = await (await request('/import', body)).json();
  assert.deepEqual(second.created, { todos: 0, assignments: 0, files: 0 });
  assert.equal(second.skipped, 3);
  assert.equal((await db.queryGet('SELECT completed FROM todos WHERE id = ?', [todo.id])).completed, 1);
});
test('imports reject another user’s subject, wrong semester, unknown attachments, and empty selections', async () => {
  assert.equal((await request('/import', importBody({ subjectId: otherSubjectId, createTodo: true }))).status, 404);
  assert.equal((await request('/import', importBody({ semesterId: 2, createTodo: true }))).status, 404);
  assert.equal((await request('/import', importBody({ attachmentKeys: ['unknown'] }))).status, 400);
  assert.equal((await request('/import', importBody())).status, 400);
  assert.equal((await request('/courses', undefined, 2)).status, 409);
});
test('Drive copying is optional; denied copies report partial success and retry safely', async () => {
  let response = await (await request('/import', importBody({ includePost: true, attachmentKeys: [normalizeMaterials(item.materials)[0].key], fileMode: 'copy' }))).json();
  assert.equal(response.created.files, 1);
  assert.equal(response.errors.length, 1);
  assert.equal(fileCopies, 0);
  await completeAuth(await connect(true));
  copyDenied = true;
  response = await (await request('/import', importBody({ attachmentKeys: [normalizeMaterials(item.materials)[0].key], fileMode: 'copy' }))).json();
  assert.match(response.errors[0].message, /disabled downloads/);
  copyDenied = false;
  response = await (await request('/import', importBody({ attachmentKeys: [normalizeMaterials(item.materials)[0].key], fileMode: 'copy' }))).json();
  assert.equal(response.created.files, 1);
  assert.equal(response.errors.length, 0);
  const copied = await db.queryGet("SELECT * FROM subject_files WHERE mime_type = 'application/pdf'");
  assert.equal(copied.original_name, 'Lecture notes.pdf');
  const chunk = await db.queryGet('SELECT data FROM subject_file_chunks WHERE file_id = ?', [copied.id]);
  assert.equal(Buffer.from(chunk.data).toString(), '%PDF-fixture');
});

test('a changed attachment list cannot silently import the wrong selection', async () => {
  const originalMaterials = item.materials;
  const selectedKey = normalizeMaterials(originalMaterials)[0].key;
  try {
    item.materials = [originalMaterials[1]];
    assert.equal((await request('/import', importBody({ attachmentKeys: [selectedKey] }))).status, 400);
    item.materials = [...originalMaterials].reverse();
    const response = await (await request('/import', importBody({ attachmentKeys: [selectedKey], folderPath: 'Notes/Reordered' }))).json();
    assert.equal(response.created.files, 1);
    const saved = await db.queryGet("SELECT source_url FROM subject_files WHERE folder_path = 'Notes/Reordered'");
    assert.equal(saved.source_url, originalMaterials[0].driveFile.driveFile.alternateLink);
  } finally { item.materials = originalMaterials; }
});

test('imports on separate visits link tasks and assignments without resetting local edits', async () => {
  const body = importBody({ kind: 'materials', itemId: 'material-1' });
  await request('/import', { ...body, createTodo: true });
  const todo = await db.queryGet('SELECT * FROM todos WHERE classroom_key LIKE ?', ['%:materials:material-1']);
  assert.equal(todo.assignment_id, null);
  await db.runSql('UPDATE todos SET completed = 1, title = ? WHERE id = ?', ['Local title', todo.id]);
  await request('/import', { ...body, createAssignment: true });
  const linked = await db.queryGet('SELECT * FROM todos WHERE id = ?', [todo.id]);
  assert.ok(linked.assignment_id);
  assert.equal(linked.completed, 1);
  assert.equal(linked.title, 'Local title');
  await db.runSql('DELETE FROM todos WHERE id = ?', [todo.id]);
  await request('/import', { ...body, createTodo: true });
  const recreated = await db.queryGet('SELECT * FROM todos WHERE classroom_key LIKE ?', ['%:materials:material-1']);
  assert.equal(recreated.assignment_id, linked.assignment_id);
});
test('download limits apply even when a content-length header is absent', async () => {
  await assert.rejects(() => readLimitedBody(new Response('too large'), 4), /25 MB/);
});
test('expired access tokens refresh server-side; revoked grants request reconnection', async () => {
  let row = await db.queryGet('SELECT * FROM classroom_connections WHERE user_id = 1');
  let tokens = decryptTokens(row.tokens_encrypted, 1, classroomConfig().key);
  tokens.expires_at = 0;
  await db.runSql('UPDATE classroom_connections SET tokens_encrypted = ? WHERE user_id = 1', [encryptTokens(tokens, 1, classroomConfig().key)]);
  const previousCalls = tokenCalls;
  assert.equal((await request('/courses')).status, 200);
  assert.equal(tokenCalls, previousCalls + 1);
  row = await db.queryGet('SELECT * FROM classroom_connections WHERE user_id = 1');
  tokens = decryptTokens(row.tokens_encrypted, 1, classroomConfig().key);
  assert.ok(tokens.expires_at > Date.now());
  tokens.expires_at = 0;
  await db.runSql('UPDATE classroom_connections SET tokens_encrypted = ? WHERE user_id = 1', [encryptTokens(tokens, 1, classroomConfig().key)]);
  expiredRefresh = true;
  assert.equal((await request('/courses')).status, 401);
  expiredRefresh = false;
});
test('disconnect removes credentials but preserves imported content', async () => {
  const count = await db.queryGet('SELECT COUNT(*) AS count FROM subject_files');
  assert.equal((await request('/disconnect', {})).status, 200);
  assert.equal((await (await request('/status')).json()).connected, false);
  assert.equal((await db.queryGet('SELECT COUNT(*) AS count FROM subject_files')).count, count.count);
});
test('Google canonical student-submissions scope alias satisfies coursework.me.readonly and missing scopes fail cleanly', async () => {
  const missingFlow = await connect();
  grantedScopes = 'openid email https://www.googleapis.com/auth/classroom.courses.readonly';
  assert.match((await completeAuth(missingFlow)).headers.get('location'), /classroom=permissions/);
  const aliasFlow = await connect();
  grantedScopes = [
    'email',
    'https://www.googleapis.com/auth/classroom.courseworkmaterials.readonly',
    'https://www.googleapis.com/auth/classroom.announcements.readonly',
    'https://www.googleapis.com/auth/classroom.student-submissions.me.readonly',
    'https://www.googleapis.com/auth/classroom.courses.readonly',
    'https://www.googleapis.com/auth/userinfo.email',
    'openid',
  ].join(' ');
  assert.match((await completeAuth(aliasFlow)).headers.get('location'), /classroom=connected/);
  assert.equal((await request('/disconnect', {})).status, 200);
});
test('timetable matching distinguishes lab hosts, maps abbreviations, and respects manual overrides', async () => {
  const sem = await db.queryGet('SELECT id FROM semesters WHERE user_id = 1 AND sem_number = 1');
  const mll = (await db.runSql(`INSERT INTO subjects (user_id, semester_id, code, name, instructor, created_at) VALUES (1, ?, 'MLL', 'Machine Learning Lab', 'Dr. Mahadevi Namose', ?)`, [sem.id, new Date().toISOString()])).lastInsertRowid;
  const gc = (await db.runSql(`INSERT INTO subjects (user_id, semester_id, code, name, instructor, created_at) VALUES (1, ?, 'GC', 'Green Computing', 'Prof. Karan Khedkar', ?)`, [sem.id, new Date().toISOString()])).lastInsertRowid;
  const semSub = (await db.runSql(`INSERT INTO subjects (user_id, semester_id, code, name, instructor, created_at) VALUES (1, ?, 'SEM', 'Software Engineering and Modelling', 'Prof. Trupti Sonkusare', ?)`, [sem.id, new Date().toISOString()])).lastInsertRowid;
  const el = (await db.runSql(`INSERT INTO subjects (user_id, semester_id, code, name, instructor, created_at) VALUES (1, ?, 'EL', 'Elective III Lab: Data Visualization and Analytics', 'Prof. Rohini Pitake', ?)`, [sem.id, new Date().toISOString()])).lastInsertRowid;
  await db.runSql(`INSERT INTO timetable_slots (user_id, semester_id, subject_id, day_of_week, start_time, end_time, slot_type, room, instructor) VALUES (1, ?, ?, 5, '14:15', '16:15', 'Lab', 'A-203', 'Prof. Shital Wadaganve')`, [sem.id, mll]);
  await db.runSql(`INSERT INTO timetable_slots (user_id, semester_id, subject_id, day_of_week, start_time, end_time, slot_type, room, instructor) VALUES (1, ?, ?, 2, '08:15', '10:15', 'Lab', 'A-210', 'Dr. Mahadevi Namose')`, [sem.id, mll]);

  const subs = await db.queryAll('SELECT id, code, name, instructor FROM subjects WHERE user_id = 1 AND semester_id = ?', [sem.id]);
  const sl = await db.queryAll('SELECT subject_id, slot_type, instructor FROM timetable_slots WHERE user_id = 1 AND semester_id = ?', [sem.id]);

  const shitalLab = matchCourseToTimetable({ course: { id: '1', name: 'TE-B_26-27_Sem-II_ML_Lab', section: 'TE-B' }, hostName: 'Shital Wadaganve', subjects: subs, slots: sl });
  assert.equal(shitalLab.subjectId, mll);
  assert.equal(shitalLab.properName, 'Machine Learning Lab');
  assert.equal(shitalLab.faculty, 'Prof. Shital Wadaganve');

  const namoseLab = matchCourseToTimetable({ course: { id: '2', name: 'TE 2026-27 SEM-II_ML lab', section: '' }, hostName: 'Mahadevi Namose', subjects: subs, slots: sl });
  assert.equal(namoseLab.subjectId, mll);
  assert.equal(namoseLab.faculty, 'Dr. Mahadevi Namose');

  const mlTheory = matchCourseToTimetable({ course: { id: '3', name: 'TE 2026-27 SEM-II ML', section: '' }, hostName: 'Mahadevi Namose', subjects: subs, slots: sl });
  assert.equal(mlTheory.subjectId, subjectId);
  assert.equal(mlTheory.properName, 'Machine Learning');

  const gcMatch = matchCourseToTimetable({ course: { id: '4', name: 'TE Green Computing', section: 'B' }, hostName: 'Karan Khedkar', subjects: subs, slots: sl });
  assert.equal(gcMatch.subjectId, gc);
  assert.equal(gcMatch.faculty, 'Prof. Karan Khedkar');

  const semMatch = matchCourseToTimetable({ course: { id: '5', name: 'Software Engineering and Modelling', section: 'TE B Div' }, hostName: 'Trupti Sonkusare', subjects: subs, slots: sl });
  assert.equal(semMatch.subjectId, semSub);
  assert.equal(semMatch.faculty, 'Prof. Trupti Sonkusare');

  const dvaLab = matchCourseToTimetable({ course: { id: '6', name: 'DVA Lab', section: '' }, hostName: 'Rohini Pitake', subjects: subs, slots: sl });
  assert.equal(dvaLab.subjectId, el);

  const flowRes = await request('/connect', { includeDrive: false, includeRosters: true });
  const flowUrl = new URL((await flowRes.json()).url);
  grantedScopes = flowUrl.searchParams.get('scope');
  await request(`/callback?state=${flowUrl.searchParams.get('state')}&code=fixture-code`, undefined, 1, { Cookie: flowRes.headers.get('set-cookie').split(';')[0] });
  assert.equal((await (await request('/status')).json()).rostersEnabled, true);

  const autoRes = await (await request('/courses/auto-match', { semesterId: 1 })).json();
  assert.equal(autoRes.updated, 1);
  assert.equal(autoRes.courses[0].hostName, 'Mahadevi Namose');
  assert.equal(autoRes.courses[0].faculty, 'Dr. Mahadevi Namose');

  const badPatch = await fetch(`${base}/courses/course-1`, { method: 'PATCH', headers: { 'Content-Type': 'application/json', Origin: 'http://localhost:5173', 'x-test-user': '1' }, body: JSON.stringify({ subjectId: otherSubjectId }) });
  assert.equal(badPatch.status, 404);

  const patchRes = await fetch(`${base}/courses/course-1`, { method: 'PATCH', headers: { 'Content-Type': 'application/json', Origin: 'http://localhost:5173', 'x-test-user': '1' }, body: JSON.stringify({ customName: 'ML (Custom)', faculty: 'Dr. Mahadevi Namose', subjectId }) });
  assert.equal(patchRes.status, 200);
  const preserved = await (await request('/courses/auto-match', { semesterId: 1 })).json();
  assert.equal(preserved.courses[0].name, 'ML (Custom)');
  assert.equal(preserved.courses[0].faculty, 'Dr. Mahadevi Namose');
});
