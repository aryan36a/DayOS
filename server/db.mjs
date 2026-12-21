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

export async function initSchema() {
  if (isTurso) {
    await execSql('PRAGMA foreign_keys = ON;');
  }

  await execSql(`
    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS semesters (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('completed', 'active', 'upcoming')),
      start_date TEXT,
      end_date TEXT,
      sgpa REAL,
      credits REAL,
      notes TEXT DEFAULT ''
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
      room TEXT DEFAULT ''
    );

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
  await seedInitialDefaults();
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

async function seedInitialDefaults() {
  const secret = await getSetting('session_secret');
  if (!secret) {
    await setSetting('session_secret', crypto.randomBytes(32).toString('hex'));
  }
  if (!(await getSetting('sleep_webhook_token'))) {
    await setSetting('sleep_webhook_token', crypto.randomBytes(18).toString('hex'));
  }

  const defaults = {
    user_name: 'Student',
    active_semester: '6',
    total_semesters: '8',
    default_attendance_target: '75',
    monthly_budget: '12000',
    currency_symbol: '₹',
    category_budgets: JSON.stringify(DEFAULT_CATEGORY_BUDGETS),
    show_sunday: 'false',
    prior_cgpa: '7.03',
    prior_cgpa_sems: '4',
    sleep_target_hours: '7.5',
  };

  for (const [k, v] of Object.entries(defaults)) {
    if ((await getSetting(k)) === null) {
      await setSetting(k, v);
    }
  }

  const semCountRow = await queryGet('SELECT COUNT(*) as c FROM semesters');
  if ((semCountRow?.c || 0) === 0) {
    for (let i = 1; i <= 8; i++) {
      const status = i < 6 ? 'completed' : i === 6 ? 'active' : 'upcoming';
      const notes =
        i === 6
          ? 'Current semester — upload your timetable to begin tracking attendance.'
          : i === 5
          ? 'Results yet to be declared.'
          : i <= 4
          ? 'Combined Sem 1–4 CGPA: 7.03'
          : 'Upcoming semester.';
      await runSql(
        'INSERT INTO semesters (id, name, status, start_date, end_date, sgpa, credits, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        [i, `Semester ${i}`, status, '', '', null, null, notes]
      );
    }
  } else {
    await runSql(
      `UPDATE semesters SET notes = 'Combined Sem 1–4 CGPA: 7.03'
       WHERE id <= 4 AND sgpa IS NULL AND notes = 'Completed semester — optionally add your SGPA & credits.'`
    );
    await runSql(
      `UPDATE semesters SET notes = 'Results yet to be declared.'
       WHERE id = 5 AND sgpa IS NULL AND notes = 'Completed semester — optionally add your SGPA & credits.'`
    );
  }
}
