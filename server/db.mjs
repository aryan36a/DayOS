import { createClient } from '@libsql/client';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const tursoUrl = process.env.TURSO_DATABASE_URL?.trim();
const tursoAuthToken = process.env.TURSO_AUTH_TOKEN?.trim();

export const isTurso = Boolean(tursoUrl);

const dataDir = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.resolve(process.cwd(), 'data');
export const FILES_ROOT = process.env.FILES_DIR
  ? path.resolve(process.env.FILES_DIR)
  : path.join(dataDir, 'files');
fs.mkdirSync(FILES_ROOT, { recursive: true });

let localDb = null;
let tursoClient = null;
export let DB_PATH = null;

if (isTurso) {
  tursoClient = createClient({
    url: tursoUrl,
    ...(tursoAuthToken ? { authToken: tursoAuthToken } : {}),
  });
} else {
  const { DatabaseSync } = await import('node:sqlite');
  fs.mkdirSync(dataDir, { recursive: true });
  DB_PATH = path.join(dataDir, 'tracker.db');
  localDb = new DatabaseSync(DB_PATH);
  localDb.exec('PRAGMA journal_mode = WAL;');
  localDb.exec('PRAGMA foreign_keys = ON;');
}

export const DEFAULT_CATEGORY_BUDGETS = {
  'Food & Mess': 4500,
  'Travel & Commute': 1500,
  'College & Books': 1500,
  'Subscriptions': 800,
  'Shopping': 1500,
  'Entertainment': 1000,
  'Health': 700,
  'Misc': 500,
};

function normalizeArgs(args) {
  return (Array.isArray(args) ? args : [args]).map((v) =>
    v === undefined ? null : v
  );
}

function toPlainRow(row) {
  if (!row) return undefined;
  return { ...row };
}

export async function queryAll(sql, args = [], tx = null) {
  const cleanArgs = normalizeArgs(args);
  if (isTurso) {
    const executor = tx || tursoClient;
    const res = await executor.execute({ sql, args: cleanArgs });
    return res.rows.map(toPlainRow);
  }
  return localDb.prepare(sql).all(...cleanArgs);
}

export async function queryGet(sql, args = [], tx = null) {
  const cleanArgs = normalizeArgs(args);
  if (isTurso) {
    const executor = tx || tursoClient;
    const res = await executor.execute({ sql, args: cleanArgs });
    return res.rows[0] ? toPlainRow(res.rows[0]) : undefined;
  }
  return localDb.prepare(sql).get(...cleanArgs);
}

export async function runSql(sql, args = [], tx = null) {
  const cleanArgs = normalizeArgs(args);
  if (isTurso) {
    const executor = tx || tursoClient;
    const res = await executor.execute({ sql, args: cleanArgs });
    return {
      lastInsertRowid: res.lastInsertRowid !== undefined ? Number(res.lastInsertRowid) : 0,
      changes: res.rowsAffected ?? 0,
    };
  }
  const info = localDb.prepare(sql).run(...cleanArgs);
  return {
    lastInsertRowid: Number(info.lastInsertRowid),
    changes: info.changes ?? 0,
  };
}

export async function execSql(sql) {
  if (isTurso) {
    await tursoClient.executeMultiple(sql);
    return;
  }
  localDb.exec(sql);
}

export async function withTransaction(fn) {
  if (isTurso) {
    const tx = await tursoClient.transaction('write');
    try {
      const result = await fn(tx);
      await tx.commit();
      return result;
    } catch (err) {
      try {
        await tx.rollback();
      } catch {}
      throw err;
    } finally {
      try {
        tx.close();
      } catch {}
    }
  }

  localDb.exec('BEGIN');
  try {
    const result = await fn(null);
    localDb.exec('COMMIT');
    return result;
  } catch (err) {
    localDb.exec('ROLLBACK');
    throw err;
  }
}

export async function getSetting(key, fallback = null) {
  const row = await queryGet('SELECT value FROM app_settings WHERE key = ?', [key]);
  return row ? row.value : fallback;
}

export async function setSetting(key, value) {
  await runSql(
    `INSERT INTO app_settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    [key, String(value)]
  );
}

export async function getUserSetting(userId, key, fallback = null) {
  const row = await queryGet(
    'SELECT value FROM user_settings WHERE user_id = ? AND key = ?',
    [Number(userId), key]
  );
  return row ? row.value : fallback;
}

export async function getUserSettingsMap(userId) {
  const rows = await queryAll(
    'SELECT key, value FROM user_settings WHERE user_id = ?',
    [Number(userId)]
  );
  const map = {};
  for (const r of rows) {
    map[r.key] = r.value;
  }
  return map;
}

export async function setUserSetting(userId, key, value, tx = null) {
  await runSql(
    `INSERT INTO user_settings (user_id, key, value) VALUES (?, ?, ?)
     ON CONFLICT(user_id, key) DO UPDATE SET value = excluded.value`,
    [Number(userId), key, String(value)],
    tx
  );
}

export async function seedUserDefaults(userId, displayName = 'Student', tx = null) {
  const existingRows = await queryAll(
    'SELECT key FROM user_settings WHERE user_id = ?',
    [Number(userId)],
    tx
  );
  const existingKeys = new Set(existingRows.map((r) => r.key));
  const defaults = {
    user_name: displayName || 'Student',
    active_semester: '1',
    total_semesters: '8',
    default_attendance_target: '75',
    monthly_budget: '12000',
    currency_symbol: '₹',
    category_budgets: JSON.stringify(DEFAULT_CATEGORY_BUDGETS),
    show_sunday: 'false',
    prior_cgpa: '',
    prior_cgpa_sems: '0',
    sleep_target_hours: '7.5',
    ...(existingKeys.has('sleep_webhook_token')
      ? {}
      : { sleep_webhook_token: crypto.randomBytes(18).toString('hex') }),
  };

  for (const [k, v] of Object.entries(defaults)) {
    if (!existingKeys.has(k)) {
      await setUserSetting(userId, k, v, tx);
    }
  }

  const semCountRow = await queryGet(
    'SELECT COUNT(*) as c FROM semesters WHERE user_id = ?',
    [Number(userId)],
    tx
  );
  if ((semCountRow?.c || 0) === 0) {
    for (let i = 1; i <= 8; i++) {
      const status = i === 1 ? 'active' : 'upcoming';
      const notes =
        i === 1
          ? 'Current semester — upload your timetable to begin tracking attendance.'
          : 'Upcoming semester.';
      await runSql(
        'INSERT INTO semesters (user_id, sem_number, name, status, start_date, end_date, sgpa, credits, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [Number(userId), i, `Semester ${i}`, status, '', '', null, null, notes],
        tx
      );
    }
  }
}

const SCHEMA_VERSION = '12';

export async function closeDb() {
  try {
    if (localDb) {
      localDb.exec('PRAGMA wal_checkpoint(TRUNCATE);');
      localDb.close();
    }
    if (tursoClient) {
      tursoClient.close();
    }
  } catch {}
}

export async function initSchema() {
  try {
    const ver = await getSetting('schema_version');
    if (ver === SCHEMA_VERSION) {
      if (isTurso) {
        await execSql('PRAGMA foreign_keys = ON;');
      }
      return;
    }
  } catch {
    // app_settings table does not exist yet on fresh database
  }

  if (isTurso) {
    await execSql('PRAGMA foreign_keys = ON;');
  }

  await execSql(`
    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      display_name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      password_salt TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'user' CHECK(role IN ('admin', 'user')),
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'approved', 'rejected', 'suspended')),
      token_version INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      approved_at TEXT DEFAULT '',
      last_login_at TEXT DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS user_settings (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      key TEXT NOT NULL,
      value TEXT NOT NULL,
      PRIMARY KEY (user_id, key)
    );

    CREATE TABLE IF NOT EXISTS semesters (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL DEFAULT 1 REFERENCES users(id) ON DELETE CASCADE,
      sem_number INTEGER NOT NULL DEFAULT 1,
      name TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('completed', 'active', 'upcoming')),
      start_date TEXT,
      end_date TEXT,
      sgpa REAL,
      credits REAL,
      notes TEXT DEFAULT '',
      UNIQUE(user_id, sem_number)
    );

    CREATE TABLE IF NOT EXISTS subjects (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      semester_id INTEGER NOT NULL REFERENCES semesters(id) ON DELETE CASCADE,
      code TEXT DEFAULT '',
      name TEXT NOT NULL,
      instructor TEXT DEFAULT '',
      color TEXT NOT NULL DEFAULT '#6366f1',
      target_pct INTEGER NOT NULL DEFAULT 75,
      credits REAL NOT NULL DEFAULT 4,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS timetable_slots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      semester_id INTEGER NOT NULL REFERENCES semesters(id) ON DELETE CASCADE,
      subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
      day_of_week INTEGER NOT NULL CHECK(day_of_week BETWEEN 0 AND 6),
      start_time TEXT NOT NULL,
      end_time TEXT NOT NULL,
      slot_type TEXT NOT NULL DEFAULT 'Lecture',
      room TEXT DEFAULT '',
      instructor TEXT DEFAULT '',
      effective_from TEXT NOT NULL DEFAULT '',
      effective_to TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS timetable_day_overrides (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL DEFAULT 1,
      semester_id INTEGER NOT NULL REFERENCES semesters(id) ON DELETE CASCADE,
      date TEXT NOT NULL,
      source_day_of_week INTEGER NOT NULL CHECK(source_day_of_week BETWEEN 0 AND 6),
      note TEXT DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(user_id, semester_id, date)
    );

    CREATE INDEX IF NOT EXISTS idx_day_overrides_lookup
      ON timetable_day_overrides(user_id, semester_id, date);

    CREATE TABLE IF NOT EXISTS timetable_slot_overrides (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL DEFAULT 1,
      semester_id INTEGER NOT NULL REFERENCES semesters(id) ON DELETE CASCADE,
      slot_id INTEGER NOT NULL REFERENCES timetable_slots(id) ON DELETE CASCADE,
      date TEXT NOT NULL,
      subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
      slot_type TEXT NOT NULL DEFAULT '',
      room TEXT NOT NULL DEFAULT '',
      instructor TEXT NOT NULL DEFAULT '',
      note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(user_id, semester_id, slot_id, date)
    );

    CREATE INDEX IF NOT EXISTS idx_slot_overrides_lookup
      ON timetable_slot_overrides(user_id, semester_id, date);

    CREATE TABLE IF NOT EXISTS attendance_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      semester_id INTEGER NOT NULL REFERENCES semesters(id) ON DELETE CASCADE,
      subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
      slot_id INTEGER REFERENCES timetable_slots(id) ON DELETE SET NULL,
      date TEXT NOT NULL,
      start_time TEXT DEFAULT '',
      end_time TEXT DEFAULT '',
      slot_type TEXT NOT NULL DEFAULT 'Lecture',
      room TEXT DEFAULT '',
      status TEXT NOT NULL CHECK(status IN ('scheduled', 'attended', 'missed', 'cancelled')),
      is_extra INTEGER NOT NULL DEFAULT 0,
      note TEXT DEFAULT '',
      updated_at TEXT NOT NULL
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_attendance_slot_date
      ON attendance_logs(slot_id, date)
      WHERE slot_id IS NOT NULL;

    CREATE INDEX IF NOT EXISTS idx_attendance_sem_date
      ON attendance_logs(semester_id, date);

    CREATE TABLE IF NOT EXISTS todos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      notes TEXT DEFAULT '',
      due_date TEXT DEFAULT '',
      due_time TEXT DEFAULT '',
      priority TEXT NOT NULL DEFAULT 'medium' CHECK(priority IN ('urgent', 'high', 'medium', 'low')),
      category TEXT NOT NULL DEFAULT 'College',
      semester_id INTEGER REFERENCES semesters(id) ON DELETE SET NULL,
      subject_id INTEGER REFERENCES subjects(id) ON DELETE SET NULL,
      assignment_id INTEGER REFERENCES assignments(id) ON DELETE SET NULL,
      resource_url TEXT DEFAULT '',
      completed INTEGER NOT NULL DEFAULT 0,
      completed_at TEXT DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS habits (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      color TEXT NOT NULL DEFAULT '#6366f1',
      target_per_week INTEGER NOT NULL DEFAULT 7,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS habit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      habit_id INTEGER NOT NULL REFERENCES habits(id) ON DELETE CASCADE,
      date TEXT NOT NULL,
      UNIQUE(habit_id, date)
    );

    CREATE TABLE IF NOT EXISTS goals (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      description TEXT DEFAULT '',
      horizon TEXT NOT NULL CHECK(horizon IN ('short', 'mid', 'long')),
      category TEXT NOT NULL DEFAULT 'Academic',
      semester_id INTEGER REFERENCES semesters(id) ON DELETE SET NULL,
      target_date TEXT DEFAULT '',
      progress INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'completed', 'paused')),
      pinned INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS goal_milestones (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      goal_id INTEGER NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      completed INTEGER NOT NULL DEFAULT 0,
      sort_order INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS transactions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      type TEXT NOT NULL DEFAULT 'expense' CHECK(type IN ('expense', 'income')),
      amount REAL NOT NULL,
      category TEXT NOT NULL,
      title TEXT NOT NULL,
      payment_mode TEXT NOT NULL DEFAULT 'UPI',
      date TEXT NOT NULL,
      notes TEXT DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_transactions_date
      ON transactions(date);

    CREATE TABLE IF NOT EXISTS exams (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      semester_id INTEGER NOT NULL REFERENCES semesters(id) ON DELETE CASCADE,
      subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
      exam_type TEXT NOT NULL DEFAULT 'CCE1',
      title TEXT DEFAULT '',
      date TEXT NOT NULL,
      start_time TEXT NOT NULL,
      end_time TEXT NOT NULL,
      room TEXT DEFAULT '',
      max_marks REAL NOT NULL DEFAULT 30,
      obtained_marks REAL,
      replace_mode TEXT NOT NULL DEFAULT 'overlap' CHECK(replace_mode IN ('overlap', 'full_day', 'none')),
      notes TEXT DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_exams_sem_date
      ON exams(semester_id, date);

    CREATE TABLE IF NOT EXISTS sleep_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sleep_at TEXT NOT NULL,
      wake_at TEXT DEFAULT '',
      duration_mins INTEGER NOT NULL DEFAULT 0,
      wake_date TEXT DEFAULT '',
      source TEXT NOT NULL DEFAULT 'manual',
      quality INTEGER,
      notes TEXT DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_sleep_wake_date
      ON sleep_logs(wake_date);

    CREATE TABLE IF NOT EXISTS assignments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      semester_id INTEGER NOT NULL REFERENCES semesters(id) ON DELETE CASCADE,
      subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      description TEXT DEFAULT '',
      assignment_type TEXT NOT NULL DEFAULT 'Assignment',
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'in_progress', 'submitted', 'graded')),
      priority TEXT NOT NULL DEFAULT 'medium' CHECK(priority IN ('urgent', 'high', 'medium', 'low')),
      due_date TEXT DEFAULT '',
      due_time TEXT DEFAULT '',
      max_marks REAL,
      obtained_marks REAL,
      submission_url TEXT DEFAULT '',
      submitted_at TEXT DEFAULT '',
      notes TEXT DEFAULT '',
      syllabus_ps TEXT DEFAULT '',
      is_selected INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_assignments_sem_sub
      ON assignments(semester_id, subject_id);

    CREATE TABLE IF NOT EXISTS subject_folders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      semester_id INTEGER NOT NULL REFERENCES semesters(id) ON DELETE CASCADE,
      subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
      folder_path TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE(semester_id, subject_id, folder_path)
    );

    CREATE TABLE IF NOT EXISTS subject_files (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      semester_id INTEGER NOT NULL REFERENCES semesters(id) ON DELETE CASCADE,
      subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
      assignment_id INTEGER REFERENCES assignments(id) ON DELETE SET NULL,
      folder_path TEXT NOT NULL DEFAULT '',
      original_name TEXT NOT NULL,
      stored_path TEXT NOT NULL,
      mime_type TEXT NOT NULL DEFAULT 'application/octet-stream',
      size_bytes INTEGER NOT NULL DEFAULT 0,
      kind TEXT NOT NULL DEFAULT 'resource',
      notes TEXT DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_subject_files_sem_sub
      ON subject_files(semester_id, subject_id);

    CREATE INDEX IF NOT EXISTS idx_subject_files_assignment
      ON subject_files(assignment_id);

    CREATE TABLE IF NOT EXISTS subject_file_chunks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      file_id INTEGER NOT NULL REFERENCES subject_files(id) ON DELETE CASCADE,
      chunk_index INTEGER NOT NULL,
      data BLOB NOT NULL,
      UNIQUE(file_id, chunk_index)
    );

    CREATE INDEX IF NOT EXISTS idx_subject_file_chunks_file
      ON subject_file_chunks(file_id, chunk_index);
  `);

  await migrateAttendanceLogs();
  await migrateToMultiUser();
  await migrateSlotInstructor();
  await migrateTimetableEffectiveDates();
  await migrateAssignmentsAndTodos();
  await migrateClassroom();
  await migrateColab();
  await migrateSpotify();
  await migrateUsageTracking();
  await setSetting('schema_version', SCHEMA_VERSION);
}

async function migrateUsageTracking() {
  await execSql(`
    CREATE TABLE IF NOT EXISTS usage_sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      session_key TEXT NOT NULL,
      started_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL,
      ended_at TEXT DEFAULT '',
      active_seconds INTEGER NOT NULL DEFAULT 0,
      idle_seconds INTEGER NOT NULL DEFAULT 0,
      page_views INTEGER NOT NULL DEFAULT 0,
      actions_count INTEGER NOT NULL DEFAULT 0,
      api_requests_count INTEGER NOT NULL DEFAULT 0,
      entry_page TEXT DEFAULT '',
      last_page TEXT DEFAULT '',
      device_type TEXT DEFAULT 'desktop',
      os_name TEXT DEFAULT '',
      browser_name TEXT DEFAULT '',
      is_pwa INTEGER NOT NULL DEFAULT 0,
      viewport TEXT DEFAULT '',
      timezone TEXT DEFAULT '',
      ip_address TEXT DEFAULT '',
      user_agent TEXT DEFAULT '',
      UNIQUE(user_id, session_key)
    );

    CREATE INDEX IF NOT EXISTS idx_usage_sessions_user_started
      ON usage_sessions(user_id, started_at DESC);

    CREATE INDEX IF NOT EXISTS idx_usage_sessions_last_seen
      ON usage_sessions(last_seen_at DESC);

    CREATE TABLE IF NOT EXISTS usage_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      session_key TEXT DEFAULT '',
      event_type TEXT NOT NULL,
      page TEXT DEFAULT '',
      action TEXT DEFAULT '',
      route TEXT DEFAULT '',
      method TEXT DEFAULT '',
      status_code INTEGER,
      latency_ms INTEGER,
      duration_seconds INTEGER NOT NULL DEFAULT 0,
      meta_json TEXT DEFAULT '{}',
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_usage_events_user_time
      ON usage_events(user_id, created_at DESC);

    CREATE INDEX IF NOT EXISTS idx_usage_events_time
      ON usage_events(created_at DESC);

    CREATE TABLE IF NOT EXISTS usage_daily_user_stats (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      date TEXT NOT NULL,
      sessions_count INTEGER NOT NULL DEFAULT 0,
      active_seconds INTEGER NOT NULL DEFAULT 0,
      idle_seconds INTEGER NOT NULL DEFAULT 0,
      page_views INTEGER NOT NULL DEFAULT 0,
      actions_count INTEGER NOT NULL DEFAULT 0,
      api_requests INTEGER NOT NULL DEFAULT 0,
      mutations_count INTEGER NOT NULL DEFAULT 0,
      errors_count INTEGER NOT NULL DEFAULT 0,
      total_latency_ms INTEGER NOT NULL DEFAULT 0,
      last_active_at TEXT DEFAULT '',
      PRIMARY KEY (user_id, date)
    );

    CREATE INDEX IF NOT EXISTS idx_usage_daily_date
      ON usage_daily_user_stats(date, user_id);

    CREATE TABLE IF NOT EXISTS usage_dimension_daily (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      date TEXT NOT NULL,
      dim_type TEXT NOT NULL,
      dim_key TEXT NOT NULL,
      hits INTEGER NOT NULL DEFAULT 0,
      seconds INTEGER NOT NULL DEFAULT 0,
      errors INTEGER NOT NULL DEFAULT 0,
      total_latency_ms INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (user_id, date, dim_type, dim_key)
    );

    CREATE INDEX IF NOT EXISTS idx_usage_dim_user_type_date
      ON usage_dimension_daily(user_id, dim_type, date);
  `);
}

async function migrateClassroom() {
  await execSql(`
    CREATE TABLE IF NOT EXISTS classroom_connections (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      account_id TEXT NOT NULL,
      email TEXT NOT NULL,
      tokens_encrypted TEXT NOT NULL,
      scopes TEXT NOT NULL,
      connected_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS classroom_oauth_states (
      state_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      browser_hash TEXT NOT NULL,
      verifier TEXT NOT NULL,
      requested_scopes TEXT NOT NULL,
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS classroom_course_settings (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      course_id TEXT NOT NULL,
      custom_name TEXT NOT NULL DEFAULT '',
      faculty TEXT NOT NULL DEFAULT '',
      subject_id INTEGER REFERENCES subjects(id) ON DELETE SET NULL,
      host_name TEXT NOT NULL DEFAULT '',
      raw_name TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL,
      PRIMARY KEY (user_id, course_id)
    );
  `);
  for (const table of ['assignments', 'todos', 'subject_files']) {
    if (!(await hasColumn(table, 'classroom_key'))) {
      await execSql(`ALTER TABLE ${table} ADD COLUMN classroom_key TEXT NOT NULL DEFAULT '';`);
    }
    if (!(await hasColumn(table, 'source_url'))) {
      await execSql(`ALTER TABLE ${table} ADD COLUMN source_url TEXT NOT NULL DEFAULT '';`);
    }
    const destination = table === 'subject_files' ? 'subject_id, folder_path' : 'subject_id';
    await execSql(`CREATE UNIQUE INDEX IF NOT EXISTS idx_${table}_classroom
      ON ${table}(user_id, ${destination}, classroom_key) WHERE classroom_key != '';`);
  }
}

async function migrateColab() {
  await execSql(`
    CREATE TABLE IF NOT EXISTS colab_connections (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      account_id TEXT NOT NULL,
      email TEXT NOT NULL,
      tokens_encrypted TEXT NOT NULL,
      scopes TEXT NOT NULL,
      connected_at TEXT NOT NULL,
      last_online_at INTEGER NOT NULL DEFAULT 0,
      auto_stop_offline_mins INTEGER NOT NULL DEFAULT 10,
      last_auto_stop_at TEXT NOT NULL DEFAULT '',
      last_auto_stop_reason TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS colab_oauth_states (
      state_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      browser_hash TEXT NOT NULL,
      verifier TEXT NOT NULL,
      requested_scopes TEXT NOT NULL,
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS colab_active_runtimes (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      runtime_id TEXT NOT NULL,
      variant TEXT NOT NULL DEFAULT '',
      accelerator TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      PRIMARY KEY (user_id, runtime_id)
    );
  `);
  const connectionColumns = [
    ['last_online_at', 'INTEGER NOT NULL DEFAULT 0'],
    ['auto_stop_offline_mins', 'INTEGER NOT NULL DEFAULT 10'],
    ['last_auto_stop_at', "TEXT NOT NULL DEFAULT ''"],
    ['last_auto_stop_reason', "TEXT NOT NULL DEFAULT ''"],
  ];
  for (const [col, def] of connectionColumns) {
    if (!(await hasColumn('colab_connections', col))) {
      await execSql(`ALTER TABLE colab_connections ADD COLUMN ${col} ${def};`);
    }
  }
}

async function migrateSpotify() {
  await execSql(`
    CREATE TABLE IF NOT EXISTS spotify_connections (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      account_id TEXT NOT NULL,
      display_name TEXT NOT NULL DEFAULT '',
      email TEXT NOT NULL DEFAULT '',
      product TEXT NOT NULL DEFAULT '',
      avatar_url TEXT NOT NULL DEFAULT '',
      tokens_encrypted TEXT NOT NULL,
      scopes TEXT NOT NULL,
      connected_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS spotify_oauth_states (
      state_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      browser_hash TEXT NOT NULL,
      verifier TEXT NOT NULL,
      requested_scopes TEXT NOT NULL,
      expires_at INTEGER NOT NULL
    );
  `);
}

async function migrateSlotInstructor() {
  if (!(await hasColumn('timetable_slots', 'instructor'))) {
    await execSql("ALTER TABLE timetable_slots ADD COLUMN instructor TEXT DEFAULT '';");
  }
}

async function migrateTimetableEffectiveDates() {
  if (!(await hasColumn('timetable_slots', 'effective_from'))) {
    await execSql("ALTER TABLE timetable_slots ADD COLUMN effective_from TEXT NOT NULL DEFAULT '';");
  }
  if (!(await hasColumn('timetable_slots', 'effective_to'))) {
    await execSql("ALTER TABLE timetable_slots ADD COLUMN effective_to TEXT NOT NULL DEFAULT '';");
  }
}

async function migrateAssignmentsAndTodos() {
  if (!(await hasColumn('assignments', 'syllabus_ps'))) {
    await execSql("ALTER TABLE assignments ADD COLUMN syllabus_ps TEXT DEFAULT '';");
  }
  if (!(await hasColumn('assignments', 'is_selected'))) {
    await execSql('ALTER TABLE assignments ADD COLUMN is_selected INTEGER NOT NULL DEFAULT 1;');
  }
  if (!(await hasColumn('todos', 'assignment_id'))) {
    await execSql('ALTER TABLE todos ADD COLUMN assignment_id INTEGER REFERENCES assignments(id) ON DELETE SET NULL;');
  }
  if (!(await hasColumn('todos', 'resource_url'))) {
    await execSql("ALTER TABLE todos ADD COLUMN resource_url TEXT DEFAULT '';");
  }
}

async function hasColumn(tableName, columnName) {
  const cols = await queryAll(`PRAGMA table_info(${tableName})`);
  return cols.some((c) => c.name === columnName);
}

async function migrateToMultiUser() {
  if (!(await getSetting('session_secret'))) {
    await setSetting('session_secret', crypto.randomBytes(32).toString('hex'));
  }

  // Migrate legacy single-user passcode + data into User #1 (admin, approved)
  const userCountRow = await queryGet('SELECT COUNT(*) as c FROM users');
  if ((userCountRow?.c || 0) === 0) {
    const legacyHash = await getSetting('passcode_hash');
    const legacySalt = await getSetting('passcode_salt');
    const legacySubjects = await queryGet('SELECT COUNT(*) as c FROM subjects');
    if (legacyHash && legacySalt) {
      const legacyName = (await getSetting('user_name', 'Admin')) || 'Admin';
      const cleaned = legacyName
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9._-]/g, '');
      const username = cleaned.length >= 3 ? cleaned.slice(0, 32) : 'admin';
      const now = new Date().toISOString();
      await runSql(
        `INSERT INTO users (id, username, display_name, password_hash, password_salt, role, status, token_version, created_at, approved_at)
         VALUES (1, ?, ?, ?, ?, 'admin', 'approved', 1, ?, ?)`,
        [username, legacyName, legacyHash, legacySalt, now, now]
      );
      const userSettingKeys = [
        'user_name',
        'active_semester',
        'total_semesters',
        'default_attendance_target',
        'monthly_budget',
        'currency_symbol',
        'category_budgets',
        'show_sunday',
        'prior_cgpa',
        'prior_cgpa_sems',
        'sleep_target_hours',
        'sleep_webhook_token',
      ];
      for (const k of userSettingKeys) {
        const val = await getSetting(k);
        if (val !== null) {
          await setUserSetting(1, k, val);
        }
      }
    } else if ((legacySubjects?.c || 0) > 0) {
      // Edge case: data existed without passcode; preserve under placeholder until setup sets password
    }
  }

  // Ensure semesters table has user_id and sem_number without dropping the table (avoids ON DELETE CASCADE over HTTP)
  if (!(await hasColumn('semesters', 'user_id'))) {
    await execSql('ALTER TABLE semesters ADD COLUMN user_id INTEGER NOT NULL DEFAULT 1;');
  }
  if (!(await hasColumn('semesters', 'sem_number'))) {
    await execSql(`
      ALTER TABLE semesters ADD COLUMN sem_number INTEGER NOT NULL DEFAULT 1;
      UPDATE semesters SET sem_number = id;
    `);
  }
  await execSql(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_semesters_user_semnum ON semesters(user_id, sem_number);
  `);

  // Add user_id column to all user-owned tables if missing
  const scopedTables = [
    'subjects',
    'timetable_slots',
    'attendance_logs',
    'todos',
    'habits',
    'goals',
    'transactions',
    'exams',
    'sleep_logs',
    'assignments',
    'subject_folders',
    'subject_files',
  ];

  const colChecks = await Promise.all(
    scopedTables.map(async (tbl) => ({
      tbl,
      hasUserCol: await hasColumn(tbl, 'user_id'),
    }))
  );

  const alterSqls = [];
  for (const { tbl, hasUserCol } of colChecks) {
    if (!hasUserCol) {
      alterSqls.push(`ALTER TABLE ${tbl} ADD COLUMN user_id INTEGER NOT NULL DEFAULT 1;`);
    }
    alterSqls.push(`CREATE INDEX IF NOT EXISTS idx_${tbl}_user ON ${tbl}(user_id);`);
  }
  if (alterSqls.length > 0) {
    await execSql(alterSqls.join('\n'));
  }

  const u1 = await queryGet('SELECT id, display_name FROM users WHERE id = 1');
  if (u1) {
    await seedUserDefaults(1, u1.display_name);
  }
}

async function migrateAttendanceLogs() {
  const row = await queryGet(
    "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'attendance_logs'"
  );
  if (!row || (row.sql.includes("'scheduled'") && row.sql.includes('end_time'))) return;

  await execSql('PRAGMA foreign_keys = OFF;');
  try {
    await execSql(`
      CREATE TABLE attendance_logs_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        semester_id INTEGER NOT NULL REFERENCES semesters(id) ON DELETE CASCADE,
        subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
        slot_id INTEGER REFERENCES timetable_slots(id) ON DELETE SET NULL,
        date TEXT NOT NULL,
        start_time TEXT DEFAULT '',
        end_time TEXT DEFAULT '',
        slot_type TEXT NOT NULL DEFAULT 'Lecture',
        room TEXT DEFAULT '',
        status TEXT NOT NULL CHECK(status IN ('scheduled', 'attended', 'missed', 'cancelled')),
        is_extra INTEGER NOT NULL DEFAULT 0,
        note TEXT DEFAULT '',
        updated_at TEXT NOT NULL
      );

      INSERT INTO attendance_logs_new
        (id, semester_id, subject_id, slot_id, date, start_time, end_time, slot_type, room, status, is_extra, note, updated_at)
      SELECT
        id, semester_id, subject_id, slot_id, date, start_time, '', slot_type, '', status, is_extra, note, updated_at
      FROM attendance_logs;

      DROP TABLE attendance_logs;
      ALTER TABLE attendance_logs_new RENAME TO attendance_logs;

      CREATE UNIQUE INDEX IF NOT EXISTS idx_attendance_slot_date
        ON attendance_logs(slot_id, date)
        WHERE slot_id IS NOT NULL;

      CREATE INDEX IF NOT EXISTS idx_attendance_sem_date
        ON attendance_logs(semester_id, date);
    `);
  } finally {
    await execSql('PRAGMA foreign_keys = ON;');
  }
}


