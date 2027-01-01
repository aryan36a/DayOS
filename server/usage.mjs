import { queryAll, queryGet, runSql, withTransaction } from './db.mjs';
import { computeAttendanceStats } from './stats.mjs';

export const PAGE_LABELS = {
  overview: 'Today',
  college: 'Classes',
  assignments: 'Assignments',
  resources: 'Resources',
  classroom: 'Classroom',
  colab: 'Colab',
  spotify: 'Spotify',
  exams: 'Exams & Marks',
  sleep: 'Sleep',
  todos: 'To-Do',
  goals: 'Goals',
  expenses: 'Expenses',
  semesters: 'Semesters',
  settings: 'Settings',
  admin: 'Admin',
};

const VALID_PAGES = new Set(Object.keys(PAGE_LABELS));

const FEATURE_LABELS = {
  overview_loaded: { label: 'Viewed Today Dashboard', category: 'Cockpit' },
  college_loaded: { label: 'Viewed Classes & Attendance', category: 'Academic' },
  attendance_marked: { label: 'Marked Class Attendance', category: 'Academic' },
  attendance_day_marked: { label: 'Marked Holiday / Half-Day', category: 'Academic' },
  attendance_deleted: { label: 'Deleted Attendance Log', category: 'Academic' },
  missed_reasons_exported: { label: 'Exported Missed Reasons', category: 'Academic' },
  subject_created: { label: 'Created Subject', category: 'Academic' },
  subject_updated: { label: 'Updated Subject', category: 'Academic' },
  subject_deleted: { label: 'Deleted Subject', category: 'Academic' },
  timetable_slot_created: { label: 'Added Timetable Slot', category: 'Academic' },
  timetable_slot_updated: { label: 'Updated Timetable Slot', category: 'Academic' },
  timetable_slot_deleted: { label: 'Deleted Timetable Slot', category: 'Academic' },
  timetable_imported: { label: 'Imported Timetable', category: 'Academic' },
  day_override_saved: { label: 'Saved Day Override', category: 'Academic' },
  day_override_deleted: { label: 'Removed Day Override', category: 'Academic' },
  assignments_loaded: { label: 'Viewed Assignments', category: 'Academic' },
  assignment_created: { label: 'Created Assignment', category: 'Academic' },
  assignment_updated: { label: 'Updated Assignment', category: 'Academic' },
  assignments_bulk_selected: { label: 'Bulk Selected Assignments', category: 'Academic' },
  assignment_deleted: { label: 'Deleted Assignment', category: 'Academic' },
  resources_loaded: { label: 'Browsed Resources', category: 'Files' },
  file_uploaded: { label: 'Uploaded File', category: 'Files' },
  file_viewed_or_downloaded: { label: 'Previewed / Downloaded File', category: 'Files' },
  file_content_updated: { label: 'Saved File Content', category: 'Files' },
  file_updated: { label: 'Updated File Metadata', category: 'Files' },
  file_deleted: { label: 'Deleted File', category: 'Files' },
  folder_created: { label: 'Created Resource Folder', category: 'Files' },
  folder_deleted: { label: 'Deleted Resource Folder', category: 'Files' },
  classroom_courses_loaded: { label: 'Loaded Classroom Courses', category: 'Classroom' },
  classroom_items_viewed: { label: 'Browsed Classroom Posts', category: 'Classroom' },
  classroom_submission_checked: { label: 'Checked Classroom Submission', category: 'Classroom' },
  classroom_auto_matched: { label: 'Auto-Matched Classroom Courses', category: 'Classroom' },
  classroom_course_customized: { label: 'Edited Classroom Course', category: 'Classroom' },
  classroom_imported: { label: 'Imported from Classroom', category: 'Classroom' },
  classroom_connect_started: { label: 'Started Classroom OAuth', category: 'Classroom' },
  classroom_disconnected: { label: 'Disconnected Classroom', category: 'Classroom' },
  colab_connect_started: { label: 'Started Colab OAuth', category: 'Colab' },
  colab_disconnected: { label: 'Disconnected Colab', category: 'Colab' },
  colab_runtime_started: { label: 'Started Colab Runtime', category: 'Colab' },
  colab_runtime_stopped: { label: 'Stopped Colab Runtime', category: 'Colab' },
  colab_code_executed: { label: 'Executed Colab Code', category: 'Colab' },
  colab_kernel_interrupted: { label: 'Interrupted Colab Kernel', category: 'Colab' },
  colab_kernel_restarted: { label: 'Restarted Colab Kernel', category: 'Colab' },
  colab_drive_saved: { label: 'Saved Colab Notebook to Drive', category: 'Colab' },
  colab_pdf_exported: { label: 'Exported Colab Notebook PDF', category: 'Colab' },
  colab_runtime_file_downloaded: { label: 'Downloaded Colab VM File', category: 'Colab' },
  colab_settings_updated: { label: 'Updated Colab Auto-Stop Settings', category: 'Colab' },
  spotify_connect_started: { label: 'Started Spotify OAuth', category: 'Spotify' },
  spotify_disconnected: { label: 'Disconnected Spotify', category: 'Spotify' },
  spotify_playback_controlled: { label: 'Controlled Spotify Playback', category: 'Spotify' },
  spotify_playlist_created: { label: 'Created Spotify Playlist', category: 'Spotify' },
  spotify_playlist_edited: { label: 'Edited Spotify Playlist', category: 'Spotify' },
  spotify_library_updated: { label: 'Updated Spotify Liked Songs', category: 'Spotify' },
  exams_loaded: { label: 'Viewed Exams & Marks', category: 'Academic' },
  exam_created: { label: 'Created Exam', category: 'Academic' },
  exams_imported: { label: 'Imported Exams', category: 'Academic' },
  exam_updated: { label: 'Updated Exam / Marks', category: 'Academic' },
  exam_deleted: { label: 'Deleted Exam', category: 'Academic' },
  sleep_loaded: { label: 'Viewed Sleep Tracker', category: 'Wellness & Finance' },
  sleep_toggled: { label: 'Toggled Sleep Timer', category: 'Wellness & Finance' },
  sleep_logged: { label: 'Logged Sleep Manually', category: 'Wellness & Finance' },
  sleep_updated: { label: 'Updated Sleep Log', category: 'Wellness & Finance' },
  sleep_deleted: { label: 'Deleted Sleep Log', category: 'Wellness & Finance' },
  sleep_token_regenerated: { label: 'Regenerated Sleep Webhook', category: 'Wellness & Finance' },
  sleep_webhook_triggered: { label: 'Triggered Sleep Webhook', category: 'Wellness & Finance' },
  todos_loaded: { label: 'Viewed To-Do List', category: 'Productivity' },
  todo_created: { label: 'Created Task', category: 'Productivity' },
  todo_updated: { label: 'Updated / Completed Task', category: 'Productivity' },
  todo_deleted: { label: 'Deleted Task', category: 'Productivity' },
  habits_loaded: { label: 'Viewed Habits', category: 'Productivity' },
  habit_created: { label: 'Created Habit', category: 'Productivity' },
  habit_toggled: { label: 'Toggled Habit Check-in', category: 'Productivity' },
  habit_deleted: { label: 'Deleted Habit', category: 'Productivity' },
  goals_loaded: { label: 'Viewed Goals', category: 'Productivity' },
  goal_created: { label: 'Created Goal', category: 'Productivity' },
  goal_updated: { label: 'Updated Goal', category: 'Productivity' },
  goal_deleted: { label: 'Deleted Goal', category: 'Productivity' },
  milestone_created: { label: 'Added Goal Milestone', category: 'Productivity' },
  milestone_updated: { label: 'Updated Goal Milestone', category: 'Productivity' },
  milestone_deleted: { label: 'Deleted Goal Milestone', category: 'Productivity' },
  expenses_loaded: { label: 'Viewed Expenses', category: 'Wellness & Finance' },
  transaction_created: { label: 'Logged Transaction', category: 'Wellness & Finance' },
  transaction_updated: { label: 'Updated Transaction', category: 'Wellness & Finance' },
  transaction_deleted: { label: 'Deleted Transaction', category: 'Wellness & Finance' },
  semester_updated: { label: 'Updated Semester', category: 'Academic' },
  semester_activated: { label: 'Switched Active Semester', category: 'Academic' },
  semester_transitioned: { label: 'Transitioned Semester', category: 'Academic' },
  settings_updated: { label: 'Updated Settings', category: 'Account' },
  backup_exported: { label: 'Exported JSON Backup', category: 'Account' },
  backup_imported: { label: 'Imported JSON Backup', category: 'Account' },
  auth_login: { label: 'Signed In', category: 'Account' },
  auth_password_changed: { label: 'Changed Password', category: 'Account' },
  auth_logout_all: { label: 'Logged Out All Devices', category: 'Account' },
};

const ROUTE_FEATURE_RULES = [
  ['GET', '/api/overview', 'overview_loaded'],
  ['GET', '/api/college', 'college_loaded'],
  ['POST', '/api/attendance/mark', 'attendance_marked'],
  ['POST', '/api/attendance/mark-day', 'attendance_day_marked'],
  ['DELETE', '/api/attendance/:id', 'attendance_deleted'],
  ['GET', '/api/attendance/reasons/export', 'missed_reasons_exported'],
  ['POST', '/api/subjects', 'subject_created'],
  ['PATCH', '/api/subjects/:id', 'subject_updated'],
  ['DELETE', '/api/subjects/:id', 'subject_deleted'],
  ['POST', '/api/timetable/slots', 'timetable_slot_created'],
  ['PATCH', '/api/timetable/slots/:id', 'timetable_slot_updated'],
  ['DELETE', '/api/timetable/slots/:id', 'timetable_slot_deleted'],
  ['POST', '/api/timetable/import', 'timetable_imported'],
  ['POST', '/api/timetable/day-overrides', 'day_override_saved'],
  ['DELETE', '/api/timetable/day-overrides/:date', 'day_override_deleted'],
  ['POST', '/api/timetable/slot-overrides', 'slot_override_saved'],
  ['DELETE', '/api/timetable/slot-overrides/:slotId', 'slot_override_deleted'],
  ['GET', '/api/assignments', 'assignments_loaded'],
  ['POST', '/api/assignments', 'assignment_created'],
  ['PATCH', '/api/assignments/:id', 'assignment_updated'],
  ['POST', '/api/assignments/bulk-select', 'assignments_bulk_selected'],
  ['DELETE', '/api/assignments/:id', 'assignment_deleted'],
  ['GET', '/api/files', 'resources_loaded'],
  ['POST', '/api/files/upload', 'file_uploaded'],
  ['GET', '/api/files/:id/content', 'file_viewed_or_downloaded'],
  ['PUT', '/api/files/:id/content', 'file_content_updated'],
  ['PATCH', '/api/files/:id', 'file_updated'],
  ['DELETE', '/api/files/:id', 'file_deleted'],
  ['POST', '/api/files/folders', 'folder_created'],
  ['DELETE', '/api/files/folders', 'folder_deleted'],
  ['GET', '/api/integrations/classroom/courses', 'classroom_courses_loaded'],
  ['GET', '/api/integrations/classroom/courses/:courseId/items', 'classroom_items_viewed'],
  ['GET', '/api/integrations/classroom/courses/:courseId/items/:itemId/submission', 'classroom_submission_checked'],
  ['POST', '/api/integrations/classroom/courses/auto-match', 'classroom_auto_matched'],
  ['PATCH', '/api/integrations/classroom/courses/:courseId', 'classroom_course_customized'],
  ['POST', '/api/integrations/classroom/import', 'classroom_imported'],
  ['POST', '/api/integrations/classroom/connect', 'classroom_connect_started'],
  ['POST', '/api/integrations/classroom/disconnect', 'classroom_disconnected'],
  ['POST', '/api/integrations/colab/connect', 'colab_connect_started'],
  ['POST', '/api/integrations/colab/disconnect', 'colab_disconnected'],
  ['POST', '/api/integrations/colab/runtimes', 'colab_runtime_started'],
  ['DELETE', '/api/integrations/colab/runtimes/:runtimeId', 'colab_runtime_stopped'],
  ['POST', '/api/integrations/colab/runtimes/:runtimeId/execute', 'colab_code_executed'],
  ['POST', '/api/integrations/colab/runtimes/:runtimeId/interrupt', 'colab_kernel_interrupted'],
  ['POST', '/api/integrations/colab/runtimes/:runtimeId/restart', 'colab_kernel_restarted'],
  ['POST', '/api/integrations/colab/drive/notebooks', 'colab_drive_saved'],
  ['POST', '/api/integrations/colab/export-pdf', 'colab_pdf_exported'],
  ['GET', '/api/integrations/colab/runtimes/:runtimeId/files/download', 'colab_runtime_file_downloaded'],
  ['PATCH', '/api/integrations/colab/settings', 'colab_settings_updated'],
  ['POST', '/api/integrations/spotify/connect', 'spotify_connect_started'],
  ['POST', '/api/integrations/spotify/disconnect', 'spotify_disconnected'],
  ['POST', '/api/integrations/spotify/player/play', 'spotify_playback_controlled'],
  ['POST', '/api/integrations/spotify/player/pause', 'spotify_playback_controlled'],
  ['POST', '/api/integrations/spotify/player/next', 'spotify_playback_controlled'],
  ['POST', '/api/integrations/spotify/player/previous', 'spotify_playback_controlled'],
  ['POST', '/api/integrations/spotify/player/transfer', 'spotify_playback_controlled'],
  ['POST', '/api/integrations/spotify/player/queue', 'spotify_playback_controlled'],
  ['POST', '/api/integrations/spotify/playlists', 'spotify_playlist_created'],
  ['POST', '/api/integrations/spotify/playlists/:id/items', 'spotify_playlist_edited'],
  ['DELETE', '/api/integrations/spotify/playlists/:id/items', 'spotify_playlist_edited'],
  ['PUT', '/api/integrations/spotify/library/save', 'spotify_library_updated'],
  ['DELETE', '/api/integrations/spotify/library/save', 'spotify_library_updated'],
  ['GET', '/api/exams', 'exams_loaded'],
  ['POST', '/api/exams', 'exam_created'],
  ['POST', '/api/exams/import', 'exams_imported'],
  ['PATCH', '/api/exams/:id', 'exam_updated'],
  ['DELETE', '/api/exams/:id', 'exam_deleted'],
  ['GET', '/api/sleep', 'sleep_loaded'],
  ['POST', '/api/sleep/toggle', 'sleep_toggled'],
  ['POST', '/api/sleep', 'sleep_logged'],
  ['PATCH', '/api/sleep/:id', 'sleep_updated'],
  ['DELETE', '/api/sleep/:id', 'sleep_deleted'],
  ['POST', '/api/sleep/regenerate-token', 'sleep_token_regenerated'],
  ['POST', '/api/sleep/webhook', 'sleep_webhook_triggered'],
  ['GET', '/api/todos', 'todos_loaded'],
  ['POST', '/api/todos', 'todo_created'],
  ['PATCH', '/api/todos/:id', 'todo_updated'],
  ['DELETE', '/api/todos/:id', 'todo_deleted'],
  ['GET', '/api/habits', 'habits_loaded'],
  ['POST', '/api/habits', 'habit_created'],
  ['POST', '/api/habits/:id/toggle', 'habit_toggled'],
  ['DELETE', '/api/habits/:id', 'habit_deleted'],
  ['GET', '/api/goals', 'goals_loaded'],
  ['POST', '/api/goals', 'goal_created'],
  ['PATCH', '/api/goals/:id', 'goal_updated'],
  ['DELETE', '/api/goals/:id', 'goal_deleted'],
  ['POST', '/api/goals/:id/milestones', 'milestone_created'],
  ['PATCH', '/api/milestones/:id', 'milestone_updated'],
  ['DELETE', '/api/milestones/:id', 'milestone_deleted'],
  ['GET', '/api/transactions', 'expenses_loaded'],
  ['GET', '/api/transactions/export/xlsx', 'expenses_xlsx_exported'],
  ['POST', '/api/transactions', 'transaction_created'],
  ['PATCH', '/api/transactions/:id', 'transaction_updated'],
  ['DELETE', '/api/transactions/:id', 'transaction_deleted'],
  ['PATCH', '/api/semesters/:id', 'semester_updated'],
  ['POST', '/api/semesters/:id/activate', 'semester_activated'],
  ['POST', '/api/semesters/:id/transition', 'semester_transitioned'],
  ['PATCH', '/api/settings', 'settings_updated'],
  ['GET', '/api/export', 'backup_exported'],
  ['POST', '/api/import', 'backup_imported'],
  ['POST', '/api/auth/login', 'auth_login'],
  ['POST', '/api/auth/change-passcode', 'auth_password_changed'],
  ['POST', '/api/auth/logout-all', 'auth_logout_all'],
];

const ROUTE_FEATURE_MAP = new Map(
  ROUTE_FEATURE_RULES.map(([method, route, feature]) => [`${method} ${route}`, feature])
);

const NOTABLE_GET_FEATURES = new Set([
  'file_viewed_or_downloaded',
  'missed_reasons_exported',
  'backup_exported',
  'classroom_courses_loaded',
  'classroom_items_viewed',
  'classroom_submission_checked',
]);

export function getFeatureInfo(featureKey) {
  const meta = FEATURE_LABELS[featureKey];
  if (meta) return meta;
  const cleaned = String(featureKey || 'action')
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
  return { label: cleaned, category: 'Other' };
}

export function getLocalDateParts(dt = new Date()) {
  const tzOffsetMs = process.env.USER_TZ_OFFSET_MINS
    ? Number(process.env.USER_TZ_OFFSET_MINS) * 60000
    : null;
  const target = tzOffsetMs !== null ? new Date(dt.getTime() + tzOffsetMs) : dt;
  const useUtc = tzOffsetMs !== null;
  const y = useUtc ? target.getUTCFullYear() : target.getFullYear();
  const m = (useUtc ? target.getUTCMonth() : target.getMonth()) + 1;
  const d = useUtc ? target.getUTCDate() : target.getDate();
  const h = useUtc ? target.getUTCHours() : target.getHours();
  const dow = useUtc ? target.getUTCDay() : target.getDay();
  return {
    date: `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`,
    hour: String(h).padStart(2, '0'),
    dayOfWeek: dow,
  };
}

export function shiftDateStr(dateStr, deltaDays) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}

export function buildDateRange(days, endDateStr = getLocalDateParts().date) {
  const count = Math.max(1, Math.min(365, Number(days) || 30));
  const out = [];
  for (let i = count - 1; i >= 0; i--) {
    out.push(shiftDateStr(endDateStr, -i));
  }
  return out;
}

export function parseUserAgent(uaRaw = '', viewport = '') {
  const ua = String(uaRaw || '');
  const lower = ua.toLowerCase();

  let deviceType = 'desktop';
  if (/ipad|tablet|playbook|silk|(android(?!.*mobi))/i.test(ua)) {
    deviceType = 'tablet';
  } else if (/mobile|iphone|ipod|android.*mobi|windows phone|blackberry/i.test(ua)) {
    deviceType = 'mobile';
  } else if (viewport) {
    const w = Number(String(viewport).split('x')[0]);
    if (Number.isFinite(w) && w > 0 && w < 768) deviceType = 'mobile';
    else if (Number.isFinite(w) && w >= 768 && w <= 1024 && lower.includes('touch')) deviceType = 'tablet';
  }

  let osName = 'Unknown';
  if (/iphone|ipad|ipod/i.test(ua)) osName = 'iOS';
  else if (/android/i.test(ua)) osName = 'Android';
  else if (/windows/i.test(ua)) osName = 'Windows';
  else if (/mac os x|macintosh/i.test(ua)) osName = 'macOS';
  else if (/cros/i.test(ua)) osName = 'ChromeOS';
  else if (/linux/i.test(ua)) osName = 'Linux';

  let browserName = 'Unknown';
  if (/edg\//i.test(ua)) browserName = 'Edge';
  else if (/opr\/|opera/i.test(ua)) browserName = 'Opera';
  else if (/firefox|fxios/i.test(ua)) browserName = 'Firefox';
  else if (/crios|chrome/i.test(ua) && !/edg\//i.test(ua)) browserName = 'Chrome';
  else if (/safari/i.test(ua) && !/chrome|crios|android/i.test(ua)) browserName = 'Safari';
  else if (/node|curl|macrodroid|okhttp|python/i.test(ua)) browserName = 'Automation / API';

  return { deviceType, osName, browserName };
}

function normalizeRoutePath(req) {
  const matched = (req.baseUrl || '') + (req.route?.path || '');
  if (matched && matched.startsWith('/api')) {
    return matched.replace(/\/+$/, '') || '/';
  }
  const raw = String(req.originalUrl || req.url || '').split('?')[0];
  return (raw.replace(/\/\d+(?=\/|$)/g, '/:id').replace(/\/+$/, '') || '/').slice(0, 140);
}

// ---------------- IN-MEMORY TELEMETRY BUFFER ----------------
const dailyBuffer = new Map();
const dimBuffer = new Map();
const sessionBuffer = new Map();
const eventsBuffer = [];

let flushTimer = null;
let activeFlushPromise = null;
let lastPruneAt = 0;

function bufferCount() {
  return dailyBuffer.size + dimBuffer.size + sessionBuffer.size + eventsBuffer.length;
}

function addDailyDelta(userId, date, delta) {
  const uid = Number(userId);
  const key = `${uid}|${date}`;
  const cur = dailyBuffer.get(key) || {
    userId: uid,
    date,
    sessionsCount: 0,
    activeSeconds: 0,
    idleSeconds: 0,
    pageViews: 0,
    actionsCount: 0,
    apiRequests: 0,
    mutationsCount: 0,
    errorsCount: 0,
    totalLatencyMs: 0,
    lastActiveAt: '',
  };
  cur.sessionsCount += delta.sessionsCount || 0;
  cur.activeSeconds += delta.activeSeconds || 0;
  cur.idleSeconds += delta.idleSeconds || 0;
  cur.pageViews += delta.pageViews || 0;
  cur.actionsCount += delta.actionsCount || 0;
  cur.apiRequests += delta.apiRequests || 0;
  cur.mutationsCount += delta.mutationsCount || 0;
  cur.errorsCount += delta.errorsCount || 0;
  cur.totalLatencyMs += delta.totalLatencyMs || 0;
  if (delta.lastActiveAt && delta.lastActiveAt > cur.lastActiveAt) {
    cur.lastActiveAt = delta.lastActiveAt;
  }
  dailyBuffer.set(key, cur);
}

function addDimensionDelta(userId, date, dimType, dimKey, delta) {
  if (!dimKey) return;
  const uid = Number(userId);
  const cleanKey = String(dimKey).slice(0, 140);
  const mapKey = `${uid}|${date}|${dimType}|${cleanKey}`;
  const cur = dimBuffer.get(mapKey) || {
    userId: uid,
    date,
    dimType,
    dimKey: cleanKey,
    hits: 0,
    seconds: 0,
    errors: 0,
    totalLatencyMs: 0,
  };
  cur.hits += delta.hits || 0;
  cur.seconds += delta.seconds || 0;
  cur.errors += delta.errors || 0;
  cur.totalLatencyMs += delta.totalLatencyMs || 0;
  dimBuffer.set(mapKey, cur);
}

function addSessionDelta(userId, sessionKey, patch) {
  if (!sessionKey) return;
  const uid = Number(userId);
  const cleanSk = String(sessionKey).slice(0, 80);
  const mapKey = `${uid}|${cleanSk}`;
  const cur = sessionBuffer.get(mapKey) || {
    userId: uid,
    sessionKey: cleanSk,
    date: patch.date || getLocalDateParts().date,
    startedAt: patch.timestamp,
    lastSeenAt: patch.timestamp,
    endedAt: '',
    activeSeconds: 0,
    idleSeconds: 0,
    pageViews: 0,
    actionsCount: 0,
    apiRequestsCount: 0,
    entryPage: '',
    lastPage: '',
    deviceType: '',
    osName: '',
    browserName: '',
    isPwa: 0,
    viewport: '',
    timezone: '',
    ipAddress: '',
    userAgent: '',
  };
  if (patch.timestamp && (!cur.startedAt || patch.timestamp < cur.startedAt)) {
    cur.startedAt = patch.timestamp;
  }
  if (patch.timestamp && (!cur.lastSeenAt || patch.timestamp > cur.lastSeenAt)) {
    cur.lastSeenAt = patch.timestamp;
  }
  if (patch.ended) cur.endedAt = patch.timestamp || cur.lastSeenAt;
  cur.activeSeconds += patch.activeSeconds || 0;
  cur.idleSeconds += patch.idleSeconds || 0;
  cur.pageViews += patch.pageViews || 0;
  cur.actionsCount += patch.actionsCount || 0;
  cur.apiRequestsCount += patch.apiRequestsCount || 0;
  if (!cur.entryPage && patch.entryPage) cur.entryPage = patch.entryPage;
  if (patch.lastPage) cur.lastPage = patch.lastPage;
  if (patch.deviceType) cur.deviceType = patch.deviceType;
  if (patch.osName) cur.osName = patch.osName;
  if (patch.browserName) cur.browserName = patch.browserName;
  if (patch.isPwa) cur.isPwa = 1;
  if (patch.viewport) cur.viewport = patch.viewport;
  if (patch.timezone) cur.timezone = patch.timezone;
  if (patch.ipAddress) cur.ipAddress = patch.ipAddress;
  if (patch.userAgent) cur.userAgent = patch.userAgent;
  sessionBuffer.set(mapKey, cur);
}

function scheduleFlush() {
  if (bufferCount() >= 30) {
    flushUsageTracker().catch(() => {});
    return;
  }
  if (!flushTimer) {
    flushTimer = setTimeout(() => {
      flushTimer = null;
      flushUsageTracker().catch(() => {});
    }, 2000);
    if (typeof flushTimer.unref === 'function') flushTimer.unref();
  }
}

export async function flushUsageTracker() {
  if (activeFlushPromise) {
    await activeFlushPromise;
    if (bufferCount() === 0) return;
  }

  if (bufferCount() === 0) return;

  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }

  const sessions = Array.from(sessionBuffer.values());
  const dailies = Array.from(dailyBuffer.values());
  const dims = Array.from(dimBuffer.values());
  const events = eventsBuffer.splice(0, eventsBuffer.length);
  sessionBuffer.clear();
  dailyBuffer.clear();
  dimBuffer.clear();

  const run = async () => {
    await withTransaction(async (tx) => {
      const existingUsersRows = await queryAll('SELECT id FROM users', [], tx);
      const validUsers = new Set(existingUsersRows.map((u) => Number(u.id)));
      const sessionDateIncrements = [];

      for (const s of sessions) {
        if (!validUsers.has(s.userId)) continue;
        const existing = await queryGet(
          'SELECT id FROM usage_sessions WHERE user_id = ? AND session_key = ?',
          [s.userId, s.sessionKey],
          tx
        );
        if (!existing) {
          await runSql(
            `INSERT INTO usage_sessions
             (user_id, session_key, started_at, last_seen_at, ended_at, active_seconds, idle_seconds,
              page_views, actions_count, api_requests_count, entry_page, last_page, device_type, os_name,
              browser_name, is_pwa, viewport, timezone, ip_address, user_agent)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              s.userId,
              s.sessionKey,
              s.startedAt,
              s.lastSeenAt,
              s.endedAt || '',
              s.activeSeconds,
              s.idleSeconds,
              s.pageViews,
              s.actionsCount,
              s.apiRequestsCount,
              s.entryPage || s.lastPage || '',
              s.lastPage || '',
              s.deviceType || 'desktop',
              s.osName || '',
              s.browserName || '',
              s.isPwa ? 1 : 0,
              s.viewport || '',
              s.timezone || '',
              s.ipAddress || '',
              s.userAgent || '',
            ],
            tx
          );
          sessionDateIncrements.push({
            userId: s.userId,
            date: s.date,
            sessionsCount: 1,
            activeSeconds: 0,
            idleSeconds: 0,
            pageViews: 0,
            actionsCount: 0,
            apiRequests: 0,
            mutationsCount: 0,
            errorsCount: 0,
            totalLatencyMs: 0,
            lastActiveAt: s.lastSeenAt || '',
          });
        } else {
          await runSql(
            `UPDATE usage_sessions
             SET last_seen_at = CASE WHEN ? > last_seen_at THEN ? ELSE last_seen_at END,
                 ended_at = CASE WHEN ? != '' THEN ? ELSE ended_at END,
                 active_seconds = active_seconds + ?,
                 idle_seconds = idle_seconds + ?,
                 page_views = page_views + ?,
                 actions_count = actions_count + ?,
                 api_requests_count = api_requests_count + ?,
                 entry_page = CASE WHEN entry_page = '' AND ? != '' THEN ? ELSE entry_page END,
                 last_page = CASE WHEN ? != '' THEN ? ELSE last_page END,
                 device_type = CASE WHEN ? != '' THEN ? ELSE device_type END,
                 os_name = CASE WHEN ? != '' THEN ? ELSE os_name END,
                 browser_name = CASE WHEN ? != '' THEN ? ELSE browser_name END,
                 is_pwa = CASE WHEN ? = 1 THEN 1 ELSE is_pwa END,
                 viewport = CASE WHEN ? != '' THEN ? ELSE viewport END,
                 timezone = CASE WHEN ? != '' THEN ? ELSE timezone END,
                 ip_address = CASE WHEN ? != '' THEN ? ELSE ip_address END
             WHERE id = ?`,
            [
              s.lastSeenAt,
              s.lastSeenAt,
              s.endedAt || '',
              s.endedAt || '',
              s.activeSeconds,
              s.idleSeconds,
              s.pageViews,
              s.actionsCount,
              s.apiRequestsCount,
              s.entryPage || '',
              s.entryPage || '',
              s.lastPage || '',
              s.lastPage || '',
              s.deviceType || '',
              s.deviceType || '',
              s.osName || '',
              s.osName || '',
              s.browserName || '',
              s.browserName || '',
              s.isPwa ? 1 : 0,
              s.viewport || '',
              s.viewport || '',
              s.timezone || '',
              s.timezone || '',
              s.ipAddress || '',
              s.ipAddress || '',
              existing.id,
            ],
            tx
          );
        }
      }

      const mergedDailyMap = new Map();
      for (const d of [...dailies, ...sessionDateIncrements]) {
        if (!validUsers.has(d.userId)) continue;
        const k = `${d.userId}|${d.date}`;
        const prev = mergedDailyMap.get(k);
        if (!prev) {
          mergedDailyMap.set(k, { ...d });
        } else {
          prev.sessionsCount += d.sessionsCount;
          prev.activeSeconds += d.activeSeconds;
          prev.idleSeconds += d.idleSeconds;
          prev.pageViews += d.pageViews;
          prev.actionsCount += d.actionsCount;
          prev.apiRequests += d.apiRequests;
          prev.mutationsCount += d.mutationsCount;
          prev.errorsCount += d.errorsCount;
          prev.totalLatencyMs += d.totalLatencyMs;
          if (d.lastActiveAt > prev.lastActiveAt) prev.lastActiveAt = d.lastActiveAt;
        }
      }

      for (const d of mergedDailyMap.values()) {
        await runSql(
          `INSERT INTO usage_daily_user_stats
           (user_id, date, sessions_count, active_seconds, idle_seconds, page_views, actions_count,
            api_requests, mutations_count, errors_count, total_latency_ms, last_active_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(user_id, date) DO UPDATE SET
             sessions_count = sessions_count + excluded.sessions_count,
             active_seconds = active_seconds + excluded.active_seconds,
             idle_seconds = idle_seconds + excluded.idle_seconds,
             page_views = page_views + excluded.page_views,
             actions_count = actions_count + excluded.actions_count,
             api_requests = api_requests + excluded.api_requests,
             mutations_count = mutations_count + excluded.mutations_count,
             errors_count = errors_count + excluded.errors_count,
             total_latency_ms = total_latency_ms + excluded.total_latency_ms,
             last_active_at = CASE WHEN excluded.last_active_at > last_active_at THEN excluded.last_active_at ELSE last_active_at END`,
          [
            d.userId,
            d.date,
            d.sessionsCount,
            d.activeSeconds,
            d.idleSeconds,
            d.pageViews,
            d.actionsCount,
            d.apiRequests,
            d.mutationsCount,
            d.errorsCount,
            d.totalLatencyMs,
            d.lastActiveAt,
          ],
          tx
        );
      }

      for (const dim of dims) {
        if (!validUsers.has(dim.userId)) continue;
        await runSql(
          `INSERT INTO usage_dimension_daily
           (user_id, date, dim_type, dim_key, hits, seconds, errors, total_latency_ms)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(user_id, date, dim_type, dim_key) DO UPDATE SET
             hits = hits + excluded.hits,
             seconds = seconds + excluded.seconds,
             errors = errors + excluded.errors,
             total_latency_ms = total_latency_ms + excluded.total_latency_ms`,
          [
            dim.userId,
            dim.date,
            dim.dimType,
            dim.dimKey,
            dim.hits,
            dim.seconds,
            dim.errors,
            dim.totalLatencyMs,
          ],
          tx
        );
      }

      for (const ev of events) {
        if (!validUsers.has(ev.userId)) continue;
        await runSql(
          `INSERT INTO usage_events
           (user_id, session_key, event_type, page, action, route, method, status_code, latency_ms, duration_seconds, meta_json, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            ev.userId,
            ev.sessionKey || '',
            ev.eventType,
            ev.page || '',
            ev.action || '',
            ev.route || '',
            ev.method || '',
            ev.statusCode ?? null,
            ev.latencyMs ?? null,
            ev.durationSeconds || 0,
            ev.metaJson || '{}',
            ev.createdAt,
          ],
          tx
        );
      }

      const nowMs = Date.now();
      if (nowMs - lastPruneAt > 60 * 60 * 1000) {
        lastPruneAt = nowMs;
        const cutoffIso = new Date(nowMs - 90 * 24 * 60 * 60 * 1000).toISOString();
        await runSql('DELETE FROM usage_events WHERE created_at < ?', [cutoffIso], tx);
      }
    });
  };

  activeFlushPromise = run().finally(() => {
    activeFlushPromise = null;
  });
  await activeFlushPromise;
}

// ---------------- EVENT RECORDING APIs ----------------

export function recordServerAuthOrWebhookEvent({
  userId,
  eventType = 'auth',
  action,
  route = '',
  method = 'POST',
  statusCode = 200,
  ipAddress = '',
  userAgent = '',
  meta = null,
}) {
  if (!userId) return;
  const now = new Date();
  const nowIso = now.toISOString();
  const { date, hour } = getLocalDateParts(now);

  addDailyDelta(userId, date, {
    apiRequests: 1,
    actionsCount: 1,
    lastActiveAt: nowIso,
  });
  if (action) {
    addDimensionDelta(userId, date, 'feature', action, { hits: 1 });
  }
  if (route) {
    addDimensionDelta(userId, date, 'endpoint', `${method} ${route}`, { hits: 1 });
  }
  addDimensionDelta(userId, date, 'hour', hour, { hits: 1 });

  eventsBuffer.push({
    userId: Number(userId),
    sessionKey: '',
    eventType,
    page: '',
    action: action || '',
    route,
    method,
    statusCode,
    latencyMs: 0,
    durationSeconds: 0,
    metaJson: JSON.stringify({
      ...(meta || {}),
      ...(ipAddress ? { ip: ipAddress } : {}),
      ...(userAgent ? { device: parseUserAgent(userAgent).deviceType } : {}),
    }),
    createdAt: nowIso,
  });

  scheduleFlush();
}

export function usageTrackingMiddleware(req, res, next) {
  if (req.method === 'OPTIONS') return next();
  const pathOnly = String(req.originalUrl || req.url || '').split('?')[0];
  if (
    pathOnly === '/api/health' ||
    pathOnly === '/api/auth/status' ||
    pathOnly === '/api/usage/collect' ||
    pathOnly === '/api/integrations/colab/heartbeat' ||
    pathOnly.startsWith('/api/admin/analytics')
  ) {
    return next();
  }

  const startNs = process.hrtime.bigint();
  res.on('finish', () => {
    if (!req.user || req.isImpersonating) return;
    const now = new Date();
    const nowIso = now.toISOString();
    const { date, hour } = getLocalDateParts(now);
    const latencyMs = Math.max(0, Math.round(Number(process.hrtime.bigint() - startNs) / 1e6));
    const route = normalizeRoutePath(req);
    const method = String(req.method || 'GET').toUpperCase();
    const statusCode = Number(res.statusCode || 200);
    const isMutation = ['POST', 'PATCH', 'PUT', 'DELETE'].includes(method);
    const isError = statusCode >= 400;
    const featureKey = ROUTE_FEATURE_MAP.get(`${method} ${route}`) || '';
    const sessionKey = String(req.headers['x-dayos-session'] || '').trim().slice(0, 80);

    addDailyDelta(req.user.id, date, {
      apiRequests: 1,
      mutationsCount: isMutation ? 1 : 0,
      actionsCount: isMutation || NOTABLE_GET_FEATURES.has(featureKey) ? 1 : 0,
      errorsCount: isError ? 1 : 0,
      totalLatencyMs: latencyMs,
      lastActiveAt: nowIso,
    });

    addDimensionDelta(req.user.id, date, 'endpoint', `${method} ${route}`, {
      hits: 1,
      errors: isError ? 1 : 0,
      totalLatencyMs: latencyMs,
    });

    if (featureKey) {
      addDimensionDelta(req.user.id, date, 'feature', featureKey, {
        hits: 1,
        errors: isError ? 1 : 0,
      });
    }

    addDimensionDelta(req.user.id, date, 'hour', hour, { hits: 1 });

    if (sessionKey) {
      const ua = String(req.headers['user-agent'] || '');
      const parsedUa = parseUserAgent(ua);
      addSessionDelta(req.user.id, sessionKey, {
        date,
        timestamp: nowIso,
        apiRequestsCount: 1,
        actionsCount: isMutation || NOTABLE_GET_FEATURES.has(featureKey) ? 1 : 0,
        deviceType: parsedUa.deviceType,
        osName: parsedUa.osName,
        browserName: parsedUa.browserName,
        userAgent: ua.slice(0, 280),
      });
    }

    if (isMutation || isError || NOTABLE_GET_FEATURES.has(featureKey)) {
      eventsBuffer.push({
        userId: Number(req.user.id),
        sessionKey,
        eventType: isError ? 'api_error' : isMutation ? 'api_mutation' : 'api_action',
        page: '',
        action: featureKey || `${method} ${route}`,
        route,
        method,
        statusCode,
        latencyMs,
        durationSeconds: 0,
        metaJson: '{}',
        createdAt: nowIso,
      });
    }

    scheduleFlush();
  });

  next();
}

export async function collectClientUsage({ userId, body, userAgent = '', ipAddress = '' }) {
  const payload = body && typeof body === 'object' ? body : {};
  const sessionKey = String(payload.sessionKey || '').trim().slice(0, 80);
  if (!sessionKey) return { ok: false, reason: 'missing_session_key' };

  const now = new Date();
  const nowIso = now.toISOString();
  const { date, hour } = getLocalDateParts(now);

  const viewport = String(payload.viewport || '').slice(0, 32);
  const timezone = String(payload.timezone || '').slice(0, 64);
  const isPwa = Boolean(payload.isPwa);
  const parsed = parseUserAgent(userAgent, viewport);
  const ended = Boolean(payload.ended);

  const events = Array.isArray(payload.events) ? payload.events.slice(0, 40) : [];
  const rawIdleSecs = Math.max(0, Math.min(600, Math.round(Number(payload.idleSeconds) || 0)));
  const currentPage = VALID_PAGES.has(payload.page) ? String(payload.page) : '';

  let rawActiveSecs = Math.max(0, Math.min(600, Math.round(Number(payload.activeSeconds) || 0)));
  let attributedPageSecs = 0;

  if (payload.pageTimes && typeof payload.pageTimes === 'object' && !Array.isArray(payload.pageTimes)) {
    for (const [pg, secsRaw] of Object.entries(payload.pageTimes)) {
      if (!VALID_PAGES.has(pg)) continue;
      const secs = Math.max(0, Math.min(600, Math.round(Number(secsRaw) || 0)));
      if (secs > 0) {
        addDimensionDelta(userId, date, 'page', pg, { seconds: secs });
        attributedPageSecs += secs;
      }
    }
  }

  if (attributedPageSecs > 0) {
    rawActiveSecs = Math.min(600, attributedPageSecs);
    addDimensionDelta(userId, date, 'hour', hour, { seconds: rawActiveSecs });
  } else if (rawActiveSecs > 0) {
    if (currentPage) {
      addDimensionDelta(userId, date, 'page', currentPage, { seconds: rawActiveSecs });
    }
    addDimensionDelta(userId, date, 'hour', hour, { seconds: rawActiveSecs });
  }

  let pageViewsInBatch = 0;
  let actionsInBatch = 0;
  let entryPage = '';
  let lastPage = currentPage;

  for (const ev of events) {
    if (!ev || typeof ev !== 'object') continue;
    const type = String(ev.type || '').slice(0, 32);
    const evPage = VALID_PAGES.has(ev.page) ? String(ev.page) : currentPage;
    const evAction = String(ev.action || '').slice(0, 80);
    const evSecs = Math.max(0, Math.min(600, Math.round(Number(ev.durationSeconds) || 0)));
    const evTs = typeof ev.ts === 'string' && ev.ts ? ev.ts : nowIso;

    if (type === 'page_view' && evPage) {
      pageViewsInBatch++;
      if (!entryPage) entryPage = evPage;
      lastPage = evPage;
      addDimensionDelta(userId, date, 'page', evPage, { hits: 1 });
      eventsBuffer.push({
        userId: Number(userId),
        sessionKey,
        eventType: 'page_view',
        page: evPage,
        action: `view_${evPage}`,
        route: '',
        method: '',
        statusCode: null,
        latencyMs: null,
        durationSeconds: evSecs,
        metaJson: '{}',
        createdAt: evTs,
      });
    } else if (type === 'ui_action' && evAction) {
      actionsInBatch++;
      addDimensionDelta(userId, date, 'feature', evAction, { hits: 1 });
      eventsBuffer.push({
        userId: Number(userId),
        sessionKey,
        eventType: 'ui_action',
        page: evPage,
        action: evAction,
        route: '',
        method: '',
        statusCode: null,
        latencyMs: null,
        durationSeconds: evSecs,
        metaJson: ev.meta && typeof ev.meta === 'object' ? JSON.stringify(ev.meta).slice(0, 500) : '{}',
        createdAt: evTs,
      });
    }
  }

  addDailyDelta(userId, date, {
    activeSeconds: rawActiveSecs,
    idleSeconds: rawIdleSecs,
    pageViews: pageViewsInBatch,
    actionsCount: actionsInBatch,
    lastActiveAt: nowIso,
  });

  addSessionDelta(userId, sessionKey, {
    date,
    timestamp: nowIso,
    ended,
    activeSeconds: rawActiveSecs,
    idleSeconds: rawIdleSecs,
    pageViews: pageViewsInBatch,
    actionsCount: actionsInBatch,
    entryPage: entryPage || currentPage,
    lastPage,
    deviceType: parsed.deviceType,
    osName: parsed.osName,
    browserName: parsed.browserName,
    isPwa,
    viewport,
    timezone,
    ipAddress: String(ipAddress || '').slice(0, 64),
    userAgent: String(userAgent || '').slice(0, 280),
  });

  await flushUsageTracker();
  return { ok: true };
}

// ---------------- ANALYTICS QUERIES (ADMIN) ----------------

function computeStreaks(activeDatesInput, todayStr) {
  const uniqueDates = Array.from(new Set(activeDatesInput)).sort();
  if (uniqueDates.length === 0) return { currentStreak: 0, longestStreak: 0 };

  const activeSet = new Set(uniqueDates);
  let currentStreak = 0;
  let cursor = activeSet.has(todayStr) ? todayStr : shiftDateStr(todayStr, -1);
  while (activeSet.has(cursor)) {
    currentStreak++;
    cursor = shiftDateStr(cursor, -1);
  }

  let longestStreak = 1;
  let run = 1;
  for (let i = 1; i < uniqueDates.length; i++) {
    if (shiftDateStr(uniqueDates[i - 1], 1) === uniqueDates[i]) {
      run++;
      if (run > longestStreak) longestStreak = run;
    } else {
      run = 1;
    }
  }
  return { currentStreak, longestStreak };
}

function computeEngagementScore({
  activeDays,
  rangeDays,
  activeSeconds,
  distinctPages,
  distinctFeatures,
  lastActiveAt,
  todayStr,
}) {
  const denomDays = Math.max(1, Math.min(rangeDays, 30));
  const freqPts = Math.min(25, (activeDays / denomDays) * 25);

  const avgActiveMinsPerActiveDay = activeDays > 0 ? activeSeconds / 60 / activeDays : 0;
  const depthPts = Math.min(25, (avgActiveMinsPerActiveDay / 30) * 25);

  const breadthPts = Math.min(
    25,
    Math.min(15, (distinctPages / 6) * 15) + Math.min(10, (distinctFeatures / 8) * 10)
  );

  let recencyPts = 0;
  if (lastActiveAt) {
    const lastDate = getLocalDateParts(new Date(lastActiveAt)).date;
    const diffMs =
      new Date(`${todayStr}T00:00:00Z`).getTime() - new Date(`${lastDate}T00:00:00Z`).getTime();
    const diffDays = Math.max(0, Math.round(diffMs / 86400000));
    if (diffDays === 0) recencyPts = 25;
    else if (diffDays <= 2) recencyPts = 20;
    else if (diffDays <= 7) recencyPts = 14;
    else if (diffDays <= 14) recencyPts = 8;
    else if (diffDays <= 30) recencyPts = 3;
  }

  return Math.round(freqPts + depthPts + breadthPts + recencyPts);
}

function buildHeatmapGrid(dailyRows, hourDimRows) {
  // Attribute hourly activity per date to weekday (0=Sun..6=Sat) + hour (0..23)
  const grid = new Map();
  for (const r of hourDimRows) {
    const [y, m, d] = String(r.date).split('-').map(Number);
    const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
    const hour = Number(r.dim_key);
    if (!Number.isInteger(hour) || hour < 0 || hour > 23) continue;
    const k = `${dow}|${hour}`;
    const cur = grid.get(k) || { dayOfWeek: dow, hour, hits: 0, activeSeconds: 0 };
    cur.hits += Number(r.hits) || 0;
    cur.activeSeconds += Number(r.seconds) || 0;
    grid.set(k, cur);
  }
  // Ensure deterministic 7*24 entries or compact non-zero + full summary
  const cells = [];
  for (let dow = 0; dow < 7; dow++) {
    for (let h = 0; h < 24; h++) {
      const found = grid.get(`${dow}|${h}`);
      cells.push(found || { dayOfWeek: dow, hour: h, hits: 0, activeSeconds: 0 });
    }
  }
  return cells;
}

export async function buildPlatformAnalytics(daysParam = 30) {
  await flushUsageTracker();
  const rangeDays = Math.max(1, Math.min(365, Number(daysParam) || 30));
  const todayStr = getLocalDateParts().date;
  const dateList = buildDateRange(rangeDays, todayStr);
  const startDate = dateList[0];
  const onlineCutoffIso = new Date(Date.now() - 3 * 60 * 1000).toISOString();
  const d7Start = shiftDateStr(todayStr, -6);
  const d30Start = shiftDateStr(todayStr, -29);

  const [
    users,
    dailyRangeRows,
    allActiveDatesRows,
    lifetimeTotalsRows,
    dimRangeRows,
    sessionRangeRows,
    onlineRows,
    subjectCounts,
    attendanceCounts,
    assignmentCounts,
    fileCounts,
    todoCounts,
    habitCounts,
    goalCounts,
    txCounts,
    examCounts,
    sleepCounts,
    classroomRows,
  ] = await Promise.all([
    queryAll(
      `SELECT id, username, display_name, role, status, created_at, approved_at, last_login_at
       FROM users ORDER BY id ASC`
    ),
    queryAll(
      `SELECT * FROM usage_daily_user_stats WHERE date >= ? AND date <= ? ORDER BY date ASC`,
      [startDate, todayStr]
    ),
    queryAll(
      `SELECT user_id, date FROM usage_daily_user_stats
       WHERE active_seconds > 0 OR api_requests > 0 OR page_views > 0
       ORDER BY date ASC`
    ),
    queryAll(
      `SELECT user_id,
              SUM(active_seconds) as lifetime_active_seconds,
              SUM(sessions_count) as lifetime_sessions,
              SUM(page_views) as lifetime_page_views,
              SUM(api_requests) as lifetime_api_requests,
              MAX(last_active_at) as last_active_at
       FROM usage_daily_user_stats
       GROUP BY user_id`
    ),
    queryAll(
      `SELECT user_id, date, dim_type, dim_key, hits, seconds, errors, total_latency_ms
       FROM usage_dimension_daily
       WHERE date >= ? AND date <= ?`,
      [startDate, todayStr]
    ),
    queryAll(
      `SELECT user_id, started_at, last_seen_at, active_seconds, device_type, os_name, browser_name, is_pwa
       FROM usage_sessions
       WHERE last_seen_at >= ?`,
      [new Date(Date.now() - rangeDays * 86400000).toISOString()]
    ),
    queryAll(
      `SELECT DISTINCT user_id FROM usage_sessions WHERE last_seen_at >= ? AND ended_at = ''`,
      [onlineCutoffIso]
    ),
    queryAll('SELECT user_id, COUNT(*) as c FROM subjects GROUP BY user_id'),
    queryAll('SELECT user_id, COUNT(*) as c FROM attendance_logs GROUP BY user_id'),
    queryAll('SELECT user_id, COUNT(*) as c FROM assignments GROUP BY user_id'),
    queryAll(
      'SELECT user_id, COUNT(*) as c, COALESCE(SUM(size_bytes), 0) as bytes FROM subject_files GROUP BY user_id'
    ),
    queryAll('SELECT user_id, COUNT(*) as c FROM todos GROUP BY user_id'),
    queryAll('SELECT user_id, COUNT(*) as c FROM habits GROUP BY user_id'),
    queryAll('SELECT user_id, COUNT(*) as c FROM goals GROUP BY user_id'),
    queryAll('SELECT user_id, COUNT(*) as c FROM transactions GROUP BY user_id'),
    queryAll('SELECT user_id, COUNT(*) as c FROM exams GROUP BY user_id'),
    queryAll('SELECT user_id, COUNT(*) as c FROM sleep_logs GROUP BY user_id'),
    queryAll('SELECT user_id, email FROM classroom_connections'),
  ]);

  const onlineSet = new Set(onlineRows.map((r) => Number(r.user_id)));
  const lifetimeMap = new Map(lifetimeTotalsRows.map((r) => [Number(r.user_id), r]));

  const toMap = (rows, key = 'c') =>
    new Map(rows.map((r) => [Number(r.user_id), Number(r[key]) || 0]));
  const subMap = toMap(subjectCounts);
  const attMap = toMap(attendanceCounts);
  const asgMap = toMap(assignmentCounts);
  const fileCountMap = toMap(fileCounts);
  const fileBytesMap = toMap(fileCounts, 'bytes');
  const todoMap = toMap(todoCounts);
  const habitMap = toMap(habitCounts);
  const goalMap = toMap(goalCounts);
  const txMap = toMap(txCounts);
  const examMap = toMap(examCounts);
  const sleepMap = toMap(sleepCounts);
  const classroomSet = new Set(classroomRows.map((r) => Number(r.user_id)));

  // Active dates across all history per user (for streaks + WAU/MAU)
  const userAllDates = new Map();
  const wauSet = new Set();
  const mauSet = new Set();
  for (const r of allActiveDatesRows) {
    const uid = Number(r.user_id);
    if (!userAllDates.has(uid)) userAllDates.set(uid, []);
    userAllDates.get(uid).push(r.date);
    if (r.date >= d7Start && r.date <= todayStr) wauSet.add(uid);
    if (r.date >= d30Start && r.date <= todayStr) mauSet.add(uid);
  }

  // Daily trend across platform
  const dailyTrendMap = new Map(
    dateList.map((date) => [
      date,
      {
        date,
        dauSet: new Set(),
        sessions: 0,
        activeSeconds: 0,
        pageViews: 0,
        apiRequests: 0,
        mutations: 0,
        errors: 0,
      },
    ])
  );

  const userRangeTotals = new Map();
  let totalActiveSeconds = 0;
  let totalSessions = 0;
  let totalPageViews = 0;
  let totalApiRequests = 0;
  let totalMutations = 0;
  let totalErrors = 0;
  let totalLatencyMs = 0;

  for (const r of dailyRangeRows) {
    const uid = Number(r.user_id);
    const t = dailyTrendMap.get(r.date);
    const isActive = (r.active_seconds || 0) > 0 || (r.api_requests || 0) > 0 || (r.page_views || 0) > 0;
    if (t) {
      if (isActive) t.dauSet.add(uid);
      t.sessions += Number(r.sessions_count) || 0;
      t.activeSeconds += Number(r.active_seconds) || 0;
      t.pageViews += Number(r.page_views) || 0;
      t.apiRequests += Number(r.api_requests) || 0;
      t.mutations += Number(r.mutations_count) || 0;
      t.errors += Number(r.errors_count) || 0;
    }

    const u = userRangeTotals.get(uid) || {
      activeSeconds: 0,
      sessionsCount: 0,
      pageViews: 0,
      actionsCount: 0,
      apiRequests: 0,
      mutationsCount: 0,
      errorsCount: 0,
      totalLatencyMs: 0,
      activeDays: 0,
      lastActiveAt: '',
    };
    if (isActive) u.activeDays++;
    u.activeSeconds += Number(r.active_seconds) || 0;
    u.sessionsCount += Number(r.sessions_count) || 0;
    u.pageViews += Number(r.page_views) || 0;
    u.actionsCount += Number(r.actions_count) || 0;
    u.apiRequests += Number(r.api_requests) || 0;
    u.mutationsCount += Number(r.mutations_count) || 0;
    u.errorsCount += Number(r.errors_count) || 0;
    u.totalLatencyMs += Number(r.total_latency_ms) || 0;
    if (r.last_active_at && r.last_active_at > u.lastActiveAt) u.lastActiveAt = r.last_active_at;
    userRangeTotals.set(uid, u);

    totalActiveSeconds += Number(r.active_seconds) || 0;
    totalSessions += Number(r.sessions_count) || 0;
    totalPageViews += Number(r.page_views) || 0;
    totalApiRequests += Number(r.api_requests) || 0;
    totalMutations += Number(r.mutations_count) || 0;
    totalErrors += Number(r.errors_count) || 0;
    totalLatencyMs += Number(r.total_latency_ms) || 0;
  }

  // Dimensions aggregation (global + per-user)
  const pageAgg = new Map();
  const featureAgg = new Map();
  const endpointAgg = new Map();
  const hourRows = [];
  const userPageMap = new Map();
  const userFeatureMap = new Map();

  for (const r of dimRangeRows) {
    const uid = Number(r.user_id);
    const hits = Number(r.hits) || 0;
    const seconds = Number(r.seconds) || 0;
    const errors = Number(r.errors) || 0;
    const lat = Number(r.total_latency_ms) || 0;

    if (r.dim_type === 'page') {
      const p = pageAgg.get(r.dim_key) || { page: r.dim_key, views: 0, activeSeconds: 0, users: new Set() };
      p.views += hits;
      p.activeSeconds += seconds;
      if (hits > 0 || seconds > 0) p.users.add(uid);
      pageAgg.set(r.dim_key, p);

      if (!userPageMap.has(uid)) userPageMap.set(uid, new Map());
      const up = userPageMap.get(uid);
      const prev = up.get(r.dim_key) || { hits: 0, seconds: 0 };
      prev.hits += hits;
      prev.seconds += seconds;
      up.set(r.dim_key, prev);
    } else if (r.dim_type === 'feature') {
      const f = featureAgg.get(r.dim_key) || { feature: r.dim_key, hits: 0, users: new Set() };
      f.hits += hits;
      if (hits > 0) f.users.add(uid);
      featureAgg.set(r.dim_key, f);

      if (!userFeatureMap.has(uid)) userFeatureMap.set(uid, new Map());
      const uf = userFeatureMap.get(uid);
      uf.set(r.dim_key, (uf.get(r.dim_key) || 0) + hits);
    } else if (r.dim_type === 'endpoint') {
      const e = endpointAgg.get(r.dim_key) || { endpoint: r.dim_key, hits: 0, errors: 0, totalLatencyMs: 0 };
      e.hits += hits;
      e.errors += errors;
      e.totalLatencyMs += lat;
      endpointAgg.set(r.dim_key, e);
    } else if (r.dim_type === 'hour') {
      hourRows.push(r);
    }
  }

  // Devices / OS / Browsers
  const deviceCounts = new Map();
  const osCounts = new Map();
  const browserCounts = new Map();
  let pwaCount = 0;
  let webCount = 0;
  const userDeviceMap = new Map();
  const userBrowserMap = new Map();
  let sessionDurSum = 0;

  for (const s of sessionRangeRows) {
    const uid = Number(s.user_id);
    const dev = s.device_type || 'desktop';
    const os = s.os_name || 'Unknown';
    const br = s.browser_name || 'Unknown';
    deviceCounts.set(dev, (deviceCounts.get(dev) || 0) + 1);
    osCounts.set(os, (osCounts.get(os) || 0) + 1);
    browserCounts.set(br, (browserCounts.get(br) || 0) + 1);
    if (s.is_pwa) pwaCount++;
    else webCount++;
    sessionDurSum += Number(s.active_seconds) || 0;

    if (!userDeviceMap.has(uid)) userDeviceMap.set(uid, new Map());
    userDeviceMap.get(uid).set(dev, (userDeviceMap.get(uid).get(dev) || 0) + 1);
    if (!userBrowserMap.has(uid)) userBrowserMap.set(uid, new Map());
    userBrowserMap.get(uid).set(br, (userBrowserMap.get(uid).get(br) || 0) + 1);
  }

  const topKeyFromMap = (m) => {
    if (!m || m.size === 0) return '';
    return Array.from(m.entries()).sort((a, b) => b[1] - a[1])[0][0];
  };

  let totalStorageBytes = 0;
  const enrichedUsers = users.map((u) => {
    const uid = Number(u.id);
    const range = userRangeTotals.get(uid) || {
      activeSeconds: 0,
      sessionsCount: 0,
      pageViews: 0,
      actionsCount: 0,
      apiRequests: 0,
      mutationsCount: 0,
      errorsCount: 0,
      totalLatencyMs: 0,
      activeDays: 0,
      lastActiveAt: '',
    };
    const life = lifetimeMap.get(uid);
    const lastActiveAt = range.lastActiveAt || life?.last_active_at || u.last_login_at || '';
    const { currentStreak, longestStreak } = computeStreaks(userAllDates.get(uid) || [], todayStr);

    const up = userPageMap.get(uid);
    let topPage = '';
    if (up && up.size > 0) {
      topPage = Array.from(up.entries()).sort(
        (a, b) => b[1].seconds - a[1].seconds || b[1].hits - a[1].hits
      )[0][0];
    }
    const uf = userFeatureMap.get(uid);
    const topFeature = topKeyFromMap(uf);
    const storageBytes = fileBytesMap.get(uid) || 0;
    totalStorageBytes += storageBytes;

    const engagementScore = computeEngagementScore({
      activeDays: range.activeDays,
      rangeDays,
      activeSeconds: range.activeSeconds,
      distinctPages: up ? up.size : 0,
      distinctFeatures: uf ? uf.size : 0,
      lastActiveAt,
      todayStr,
    });

    return {
      id: uid,
      username: u.username,
      displayName: u.display_name,
      role: u.role,
      status: u.status,
      createdAt: u.created_at,
      lastLoginAt: u.last_login_at || '',
      onlineNow: onlineSet.has(uid),
      lastActiveAt,
      activeSeconds: range.activeSeconds,
      lifetimeActiveSeconds: Number(life?.lifetime_active_seconds) || 0,
      sessionsCount: range.sessionsCount,
      avgSessionSeconds:
        range.sessionsCount > 0 ? Math.round(range.activeSeconds / range.sessionsCount) : 0,
      pageViews: range.pageViews,
      actionsCount: range.actionsCount,
      apiRequests: range.apiRequests,
      mutationsCount: range.mutationsCount,
      errorsCount: range.errorsCount,
      activeDays: range.activeDays,
      currentStreak,
      longestStreak,
      topPage,
      topFeature,
      primaryDevice: topKeyFromMap(userDeviceMap.get(uid)),
      primaryBrowser: topKeyFromMap(userBrowserMap.get(uid)),
      engagementScore,
      footprint: {
        subjects: subMap.get(uid) || 0,
        attendanceLogs: attMap.get(uid) || 0,
        assignments: asgMap.get(uid) || 0,
        filesCount: fileCountMap.get(uid) || 0,
        storageBytes,
        todos: todoMap.get(uid) || 0,
        habits: habitMap.get(uid) || 0,
        goals: goalMap.get(uid) || 0,
        transactions: txMap.get(uid) || 0,
        exams: examMap.get(uid) || 0,
        sleepLogs: sleepMap.get(uid) || 0,
        classroomConnected: classroomSet.has(uid),
      },
    };
  });

  enrichedUsers.sort(
    (a, b) =>
      Number(b.onlineNow) - Number(a.onlineNow) ||
      b.activeSeconds - a.activeSeconds ||
      b.apiRequests - a.apiRequests ||
      a.id - b.id
  );

  const dailyTrend = Array.from(dailyTrendMap.values()).map((d) => ({
    date: d.date,
    dau: d.dauSet.size,
    sessions: d.sessions,
    activeSeconds: d.activeSeconds,
    pageViews: d.pageViews,
    apiRequests: d.apiRequests,
    mutations: d.mutations,
    errors: d.errors,
  }));

  const dauToday = dailyTrend[dailyTrend.length - 1]?.dau || 0;
  const activeUsersInRange = enrichedUsers.filter(
    (u) => u.activeSeconds > 0 || u.apiRequests > 0 || u.pageViews > 0
  ).length;

  const sortCounts = (m) =>
    Array.from(m.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count);

  return {
    rangeDays,
    startDate,
    endDate: todayStr,
    generatedAt: new Date().toISOString(),
    kpis: {
      totalUsers: users.length,
      approvedUsers: users.filter((u) => u.status === 'approved').length,
      onlineNow: onlineSet.size,
      dauToday,
      wau7d: wauSet.size,
      mau30d: mauSet.size,
      activeUsersInRange,
      totalActiveSeconds,
      avgActiveSecondsPerActiveUser:
        activeUsersInRange > 0 ? Math.round(totalActiveSeconds / activeUsersInRange) : 0,
      totalSessions,
      avgSessionDurationSeconds:
        sessionRangeRows.length > 0 ? Math.round(sessionDurSum / sessionRangeRows.length) : 0,
      totalPageViews,
      totalApiRequests,
      totalMutations,
      totalErrors,
      errorRatePct:
        totalApiRequests > 0 ? Math.round((totalErrors / totalApiRequests) * 1000) / 10 : 0,
      avgApiLatencyMs:
        totalApiRequests > 0 ? Math.round(totalLatencyMs / totalApiRequests) : 0,
      totalStorageBytes,
    },
    dailyTrend,
    hourlyHeatmap: buildHeatmapGrid(dailyRangeRows, hourRows),
    topPages: Array.from(pageAgg.values())
      .map((p) => ({
        page: p.page,
        label: PAGE_LABELS[p.page] || p.page,
        views: p.views,
        activeSeconds: p.activeSeconds,
        uniqueUsers: p.users.size,
      }))
      .sort((a, b) => b.activeSeconds - a.activeSeconds || b.views - a.views),
    topFeatures: Array.from(featureAgg.values())
      .map((f) => {
        const info = getFeatureInfo(f.feature);
        return {
          feature: f.feature,
          label: info.label,
          category: info.category,
          hits: f.hits,
          uniqueUsers: f.users.size,
        };
      })
      .sort((a, b) => b.hits - a.hits)
      .slice(0, 25),
    topEndpoints: Array.from(endpointAgg.values())
      .map((e) => ({
        endpoint: e.endpoint,
        hits: e.hits,
        errors: e.errors,
        avgLatencyMs: e.hits > 0 ? Math.round(e.totalLatencyMs / e.hits) : 0,
      }))
      .sort((a, b) => b.hits - a.hits)
      .slice(0, 20),
    deviceBreakdown: {
      devices: sortCounts(deviceCounts),
      browsers: sortCounts(browserCounts),
      oses: sortCounts(osCounts),
      pwaCount,
      webCount,
    },
    users: enrichedUsers,
  };
}

export async function buildUserDetailedAnalytics(targetUserId, daysParam = 30) {
  await flushUsageTracker();
  const uid = Number(targetUserId);
  const user = await queryGet(
    `SELECT id, username, display_name, role, status, created_at, approved_at, last_login_at
     FROM users WHERE id = ?`,
    [uid]
  );
  if (!user) return null;

  const rangeDays = Math.max(1, Math.min(365, Number(daysParam) || 30));
  const todayStr = getLocalDateParts().date;
  const dateList = buildDateRange(rangeDays, todayStr);
  const startDate = dateList[0];
  const onlineCutoffIso = new Date(Date.now() - 3 * 60 * 1000).toISOString();

  const [
    dailyRangeRows,
    allActiveDatesRows,
    lifetimeRow,
    dimRangeRows,
    recentSessions,
    allRangeSessions,
    onlineRow,
    recentEvents,
    settingsRows,
    semesters,
    subjectsCountRow,
    slotsCountRow,
    attAggRows,
    asgAggRows,
    fileAggRow,
    folderCountRow,
    todoAggRow,
    habitCountRow,
    habitLogCountRow,
    goalAggRow,
    txAggRows,
    examAggRow,
    sleepAggRow,
    classroomConn,
    classroomCourseCountRow,
  ] = await Promise.all([
    queryAll(
      `SELECT * FROM usage_daily_user_stats WHERE user_id = ? AND date >= ? AND date <= ? ORDER BY date ASC`,
      [uid, startDate, todayStr]
    ),
    queryAll(
      `SELECT date FROM usage_daily_user_stats
       WHERE user_id = ? AND (active_seconds > 0 OR api_requests > 0 OR page_views > 0)
       ORDER BY date ASC`,
      [uid]
    ),
    queryGet(
      `SELECT SUM(active_seconds) as active_seconds,
              SUM(sessions_count) as sessions_count,
              SUM(page_views) as page_views,
              SUM(api_requests) as api_requests,
              MAX(last_active_at) as last_active_at
       FROM usage_daily_user_stats WHERE user_id = ?`,
      [uid]
    ),
    queryAll(
      `SELECT date, dim_type, dim_key, hits, seconds, errors, total_latency_ms
       FROM usage_dimension_daily
       WHERE user_id = ? AND date >= ? AND date <= ?`,
      [uid, startDate, todayStr]
    ),
    queryAll(
      `SELECT * FROM usage_sessions WHERE user_id = ? ORDER BY last_seen_at DESC LIMIT 30`,
      [uid]
    ),
    queryAll(
      `SELECT active_seconds, device_type, os_name, browser_name, is_pwa, viewport, timezone
       FROM usage_sessions WHERE user_id = ? AND last_seen_at >= ?`,
      [uid, new Date(Date.now() - rangeDays * 86400000).toISOString()]
    ),
    queryGet(
      `SELECT id FROM usage_sessions WHERE user_id = ? AND last_seen_at >= ? AND ended_at = '' LIMIT 1`,
      [uid, onlineCutoffIso]
    ),
    queryAll(
      `SELECT id, session_key, event_type, page, action, route, method, status_code, latency_ms, duration_seconds, meta_json, created_at
       FROM usage_events WHERE user_id = ? ORDER BY id DESC LIMIT 120`,
      [uid]
    ),
    queryAll('SELECT key, value FROM user_settings WHERE user_id = ?', [uid]),
    queryAll('SELECT sem_number, status, sgpa, credits FROM semesters WHERE user_id = ?', [uid]),
    queryGet('SELECT COUNT(*) as c FROM subjects WHERE user_id = ?', [uid]),
    queryGet('SELECT COUNT(*) as c FROM timetable_slots WHERE user_id = ?', [uid]),
    queryAll('SELECT status, COUNT(*) as c FROM attendance_logs WHERE user_id = ? GROUP BY status', [uid]),
    queryAll('SELECT status, COUNT(*) as c FROM assignments WHERE user_id = ? GROUP BY status', [uid]),
    queryGet(
      'SELECT COUNT(*) as c, COALESCE(SUM(size_bytes), 0) as bytes FROM subject_files WHERE user_id = ?',
      [uid]
    ),
    queryGet('SELECT COUNT(*) as c FROM subject_folders WHERE user_id = ?', [uid]),
    queryGet(
      'SELECT COUNT(*) as total, COALESCE(SUM(CASE WHEN completed = 1 THEN 1 ELSE 0 END), 0) as completed FROM todos WHERE user_id = ?',
      [uid]
    ),
    queryGet('SELECT COUNT(*) as c FROM habits WHERE user_id = ?', [uid]),
    queryGet(
      'SELECT COUNT(*) as c FROM habit_logs hl JOIN habits h ON h.id = hl.habit_id WHERE h.user_id = ?',
      [uid]
    ),
    queryGet(
      `SELECT COUNT(*) as total, COALESCE(SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END), 0) as completed FROM goals WHERE user_id = ?`,
      [uid]
    ),
    queryAll(
      'SELECT type, COUNT(*) as c, COALESCE(SUM(amount), 0) as total FROM transactions WHERE user_id = ? GROUP BY type',
      [uid]
    ),
    queryGet(
      'SELECT COUNT(*) as total, COALESCE(SUM(CASE WHEN obtained_marks IS NOT NULL THEN 1 ELSE 0 END), 0) as graded FROM exams WHERE user_id = ?',
      [uid]
    ),
    queryGet(
      `SELECT COUNT(*) as c, COALESCE(AVG(CASE WHEN wake_at != '' AND duration_mins > 0 THEN duration_mins END), 0) as avg_mins
       FROM sleep_logs WHERE user_id = ?`,
      [uid]
    ),
    queryGet('SELECT email, connected_at FROM classroom_connections WHERE user_id = ?', [uid]),
    queryGet('SELECT COUNT(*) as c FROM classroom_course_settings WHERE user_id = ?', [uid]),
  ]);

  const dailyMap = new Map(dailyRangeRows.map((r) => [r.date, r]));
  let activeSeconds = 0;
  let idleSeconds = 0;
  let sessionsCount = 0;
  let pageViews = 0;
  let actionsCount = 0;
  let apiRequests = 0;
  let mutationsCount = 0;
  let errorsCount = 0;
  let totalLatencyMs = 0;
  let activeDaysInRange = 0;
  let lastActiveAt = lifetimeRow?.last_active_at || user.last_login_at || '';

  const dailyActivity = dateList.map((date) => {
    const r = dailyMap.get(date);
    const actSecs = Number(r?.active_seconds) || 0;
    const reqs = Number(r?.api_requests) || 0;
    const views = Number(r?.page_views) || 0;
    const sess = Number(r?.sessions_count) || 0;
    const muts = Number(r?.mutations_count) || 0;
    const errs = Number(r?.errors_count) || 0;
    if (actSecs > 0 || reqs > 0 || views > 0) activeDaysInRange++;
    activeSeconds += actSecs;
    idleSeconds += Number(r?.idle_seconds) || 0;
    sessionsCount += sess;
    pageViews += views;
    actionsCount += Number(r?.actions_count) || 0;
    apiRequests += reqs;
    mutationsCount += muts;
    errorsCount += errs;
    totalLatencyMs += Number(r?.total_latency_ms) || 0;
    return {
      date,
      sessions: sess,
      activeSeconds: actSecs,
      pageViews: views,
      apiRequests: reqs,
      mutations: muts,
      errors: errs,
    };
  });

  const pageMap = new Map();
  const featureMap = new Map();
  const endpointMap = new Map();
  const hourRows = [];

  for (const r of dimRangeRows) {
    const hits = Number(r.hits) || 0;
    const seconds = Number(r.seconds) || 0;
    const errors = Number(r.errors) || 0;
    const lat = Number(r.total_latency_ms) || 0;

    if (r.dim_type === 'page') {
      const cur = pageMap.get(r.dim_key) || { page: r.dim_key, views: 0, activeSeconds: 0 };
      cur.views += hits;
      cur.activeSeconds += seconds;
      pageMap.set(r.dim_key, cur);
    } else if (r.dim_type === 'feature') {
      featureMap.set(r.dim_key, (featureMap.get(r.dim_key) || 0) + hits);
    } else if (r.dim_type === 'endpoint') {
      const cur = endpointMap.get(r.dim_key) || { endpoint: r.dim_key, hits: 0, errors: 0, totalLatencyMs: 0 };
      cur.hits += hits;
      cur.errors += errors;
      cur.totalLatencyMs += lat;
      endpointMap.set(r.dim_key, cur);
    } else if (r.dim_type === 'hour') {
      hourRows.push(r);
    }
  }

  const totalPageTime = Array.from(pageMap.values()).reduce((a, b) => a + b.activeSeconds, 0);
  const pageBreakdown = Array.from(pageMap.values())
    .map((p) => ({
      page: p.page,
      label: PAGE_LABELS[p.page] || p.page,
      views: p.views,
      activeSeconds: p.activeSeconds,
      sharePct:
        totalPageTime > 0
          ? Math.round((p.activeSeconds / totalPageTime) * 1000) / 10
          : pageViews > 0
          ? Math.round((p.views / pageViews) * 1000) / 10
          : 0,
    }))
    .sort((a, b) => b.activeSeconds - a.activeSeconds || b.views - a.views);

  const totalFeatureHits = Array.from(featureMap.values()).reduce((a, b) => a + b, 0);
  const featureBreakdown = Array.from(featureMap.entries())
    .map(([feature, hits]) => {
      const info = getFeatureInfo(feature);
      return {
        feature,
        label: info.label,
        category: info.category,
        hits,
        sharePct: totalFeatureHits > 0 ? Math.round((hits / totalFeatureHits) * 1000) / 10 : 0,
      };
    })
    .sort((a, b) => b.hits - a.hits);

  const endpointBreakdown = Array.from(endpointMap.values())
    .map((e) => ({
      endpoint: e.endpoint,
      hits: e.hits,
      errors: e.errors,
      avgLatencyMs: e.hits > 0 ? Math.round(e.totalLatencyMs / e.hits) : 0,
    }))
    .sort((a, b) => b.hits - a.hits);

  const hourlyHeatmap = buildHeatmapGrid(dailyRangeRows, hourRows);
  const byHourTotals = new Array(24).fill(0);
  const byDowTotals = new Array(7).fill(0);
  for (const c of hourlyHeatmap) {
    byHourTotals[c.hour] += c.hits + Math.round(c.activeSeconds / 60);
    byDowTotals[c.dayOfWeek] += c.hits + Math.round(c.activeSeconds / 60);
  }
  const peakHour = byHourTotals.some((v) => v > 0)
    ? byHourTotals.indexOf(Math.max(...byHourTotals))
    : null;
  const peakWeekday = byDowTotals.some((v) => v > 0)
    ? byDowTotals.indexOf(Math.max(...byDowTotals))
    : null;

  const deviceCounts = new Map();
  const osCounts = new Map();
  const browserCounts = new Map();
  const viewportCounts = new Map();
  const tzCounts = new Map();
  let pwaSessions = 0;
  let webSessions = 0;
  let longestSessionSeconds = 0;
  let sessionDurSum = 0;

  for (const s of allRangeSessions) {
    const dur = Number(s.active_seconds) || 0;
    if (dur > longestSessionSeconds) longestSessionSeconds = dur;
    sessionDurSum += dur;
    const inc = (m, k) => {
      if (k) m.set(k, (m.get(k) || 0) + 1);
    };
    inc(deviceCounts, s.device_type || 'desktop');
    inc(osCounts, s.os_name || 'Unknown');
    inc(browserCounts, s.browser_name || 'Unknown');
    inc(viewportCounts, s.viewport);
    inc(tzCounts, s.timezone);
    if (s.is_pwa) pwaSessions++;
    else webSessions++;
  }

  const sortCounts = (m) =>
    Array.from(m.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count);

  const { currentStreak, longestStreak } = computeStreaks(
    allActiveDatesRows.map((r) => r.date),
    todayStr
  );

  const engagementScore = computeEngagementScore({
    activeDays: activeDaysInRange,
    rangeDays,
    activeSeconds,
    distinctPages: pageBreakdown.length,
    distinctFeatures: featureBreakdown.length,
    lastActiveAt,
    todayStr,
  });

  // Workspace footprint formatting
  const settingsMap = Object.fromEntries(settingsRows.map((r) => [r.key, r.value]));
  const totalSemesters = Number(settingsMap.total_semesters ?? '8');
  const activeSemester = Number(settingsMap.active_semester ?? '1');
  const gradedSems = semesters.filter(
    (s) => s.sem_number <= totalSemesters && s.sgpa !== null && Number(s.sgpa) > 0
  );
  let cgpa = null;
  if (gradedSems.length > 0) {
    const creds = gradedSems.reduce((a, s) => a + (Number(s.credits) || 1), 0);
    const weighted = gradedSems.reduce((a, s) => a + Number(s.sgpa) * (Number(s.credits) || 1), 0);
    cgpa = Math.round((weighted / creds) * 100) / 100;
  }

  const attMap = Object.fromEntries(attAggRows.map((r) => [r.status, Number(r.c) || 0]));
  const attStats = computeAttendanceStats(
    attMap.attended || 0,
    attMap.missed || 0,
    attMap.cancelled || 0,
    Number(settingsMap.default_attendance_target ?? '75')
  );

  const asgMap = Object.fromEntries(asgAggRows.map((r) => [r.status, Number(r.c) || 0]));
  const txMap = Object.fromEntries(txAggRows.map((r) => [r.type, r]));

  return {
    rangeDays,
    startDate,
    endDate: todayStr,
    generatedAt: new Date().toISOString(),
    user: {
      id: user.id,
      username: user.username,
      displayName: user.display_name,
      role: user.role,
      status: user.status,
      createdAt: user.created_at,
      approvedAt: user.approved_at || '',
      lastLoginAt: user.last_login_at || '',
      onlineNow: Boolean(onlineRow),
      lastActiveAt,
    },
    summary: {
      activeSeconds,
      idleSeconds,
      lifetimeActiveSeconds: Number(lifetimeRow?.active_seconds) || 0,
      lifetimeSessions: Number(lifetimeRow?.sessions_count) || 0,
      lifetimePageViews: Number(lifetimeRow?.page_views) || 0,
      lifetimeApiRequests: Number(lifetimeRow?.api_requests) || 0,
      sessionsCount,
      avgSessionSeconds:
        allRangeSessions.length > 0 ? Math.round(sessionDurSum / allRangeSessions.length) : 0,
      longestSessionSeconds,
      pageViews,
      actionsCount,
      apiRequests,
      mutationsCount,
      errorsCount,
      errorRatePct: apiRequests > 0 ? Math.round((errorsCount / apiRequests) * 1000) / 10 : 0,
      avgApiLatencyMs: apiRequests > 0 ? Math.round(totalLatencyMs / apiRequests) : 0,
      activeDaysInRange,
      activeRatioPct: Math.round((activeDaysInRange / rangeDays) * 1000) / 10,
      currentStreak,
      longestStreak,
      engagementScore,
      peakHour,
      peakWeekday,
      topPage: pageBreakdown[0]?.page || '',
      topFeature: featureBreakdown[0]?.feature || '',
    },
    dailyActivity,
    hourlyHeatmap,
    pageBreakdown,
    featureBreakdown,
    endpointBreakdown,
    deviceBreakdown: {
      devices: sortCounts(deviceCounts),
      browsers: sortCounts(browserCounts),
      oses: sortCounts(osCounts),
      viewports: sortCounts(viewportCounts).slice(0, 6),
      timezones: sortCounts(tzCounts).slice(0, 4),
      pwaSessions,
      webSessions,
    },
    workspaceFootprint: {
      activeSemester,
      totalSemesters,
      completedSemesters: semesters.filter((s) => s.status === 'completed').length,
      cgpa,
      currencySymbol: settingsMap.currency_symbol ?? '₹',
      subjectsCount: subjectsCountRow?.c || 0,
      timetableSlotsCount: slotsCountRow?.c || 0,
      attendance: {
        attended: attStats.attended,
        missed: attStats.missed,
        cancelled: attStats.cancelled,
        overallPct: attStats.percentage,
      },
      assignments: {
        total:
          (asgMap.pending || 0) +
          (asgMap.in_progress || 0) +
          (asgMap.submitted || 0) +
          (asgMap.graded || 0),
        pending: asgMap.pending || 0,
        inProgress: asgMap.in_progress || 0,
        submitted: asgMap.submitted || 0,
        graded: asgMap.graded || 0,
      },
      files: {
        count: fileAggRow?.c || 0,
        totalBytes: Number(fileAggRow?.bytes) || 0,
        foldersCount: folderCountRow?.c || 0,
      },
      todos: {
        total: todoAggRow?.total || 0,
        completed: todoAggRow?.completed || 0,
        pending: (todoAggRow?.total || 0) - (todoAggRow?.completed || 0),
      },
      habits: {
        count: habitCountRow?.c || 0,
        totalLogs: habitLogCountRow?.c || 0,
      },
      goals: {
        total: goalAggRow?.total || 0,
        completed: goalAggRow?.completed || 0,
      },
      transactions: {
        count: (txMap.expense?.c || 0) + (txMap.income?.c || 0),
        totalExpense: Math.round((Number(txMap.expense?.total) || 0) * 100) / 100,
        totalIncome: Math.round((Number(txMap.income?.total) || 0) * 100) / 100,
      },
      exams: {
        count: examAggRow?.total || 0,
        gradedCount: examAggRow?.graded || 0,
      },
      sleep: {
        logsCount: sleepAggRow?.c || 0,
        avgDurationMins: Math.round(Number(sleepAggRow?.avg_mins) || 0),
      },
      classroom: {
        connected: Boolean(classroomConn),
        email: classroomConn?.email || '',
        linkedCourses: classroomCourseCountRow?.c || 0,
      },
    },
    recentSessions: recentSessions.map((s) => ({
      id: s.id,
      sessionKey: s.session_key,
      startedAt: s.started_at,
      lastSeenAt: s.last_seen_at,
      endedAt: s.ended_at || '',
      activeSeconds: Number(s.active_seconds) || 0,
      idleSeconds: Number(s.idle_seconds) || 0,
      pageViews: Number(s.page_views) || 0,
      actionsCount: Number(s.actions_count) || 0,
      apiRequestsCount: Number(s.api_requests_count) || 0,
      entryPage: s.entry_page || '',
      lastPage: s.last_page || '',
      deviceType: s.device_type || 'desktop',
      osName: s.os_name || '',
      browserName: s.browser_name || '',
      isPwa: Boolean(s.is_pwa),
      viewport: s.viewport || '',
      timezone: s.timezone || '',
      ipAddress: s.ip_address || '',
    })),
    recentEvents: recentEvents.map((e) => {
      let meta = {};
      try {
        meta = e.meta_json ? JSON.parse(e.meta_json) : {};
      } catch {
        meta = {};
      }
      const featureInfo = e.action ? getFeatureInfo(e.action) : null;
      return {
        id: e.id,
        createdAt: e.created_at,
        eventType: e.event_type,
        page: e.page || '',
        pageLabel: e.page ? PAGE_LABELS[e.page] || e.page : '',
        action: e.action || '',
        actionLabel: featureInfo ? featureInfo.label : e.action || '',
        route: e.route || '',
        method: e.method || '',
        statusCode: e.status_code,
        latencyMs: e.latency_ms,
        durationSeconds: Number(e.duration_seconds) || 0,
        meta,
      };
    }),
  };
}
