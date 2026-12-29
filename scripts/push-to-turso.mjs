import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

if (!process.env.TURSO_DATABASE_URL) {
  console.error('Missing TURSO_DATABASE_URL environment variable.');
  process.exit(1);
}

const localPath = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR, 'tracker.db')
  : path.resolve(process.cwd(), 'data', 'tracker.db');

if (!fs.existsSync(localPath)) {
  console.error(`Local database not found at ${localPath}`);
  process.exit(1);
}

const { initSchema, runSql, withTransaction } = await import('../server/db.mjs');

console.log('Initializing schema in Turso...');
await initSchema();

const local = new DatabaseSync(localPath, { readOnly: true });

const tables = [
  'app_settings',
  'users',
  'user_settings',
  'semesters',
  'subjects',
  'timetable_slots',
  'attendance_logs',
  'todos',
  'habits',
  'habit_logs',
  'goals',
  'goal_milestones',
  'transactions',
  'exams',
  'sleep_logs',
  'assignments',
  'subject_folders',
  'subject_files',
  'subject_file_chunks',
  'timetable_day_overrides',
  'timetable_slot_overrides',
  'classroom_connections',
  'classroom_course_settings',
  'usage_sessions',
  'usage_events',
  'usage_daily_user_stats',
  'usage_dimension_daily',
];

await withTransaction(async (tx) => {
  for (const tbl of [...tables].reverse()) {
    await runSql(`DELETE FROM ${tbl}`, [], tx);
  }

  for (const tbl of tables) {
    const rows = local.prepare(`SELECT * FROM ${tbl}`).all();
    if (rows.length === 0) continue;
    const cols = Object.keys(rows[0]);
    const placeholders = cols.map(() => '?').join(', ');
    const sql = `INSERT INTO ${tbl} (${cols.join(', ')}) VALUES (${placeholders})`;
    for (const r of rows) {
      await runSql(sql, cols.map((c) => r[c]), tx);
    }
    console.log(`Migrated ${rows.length} row(s) -> ${tbl}`);
  }
});

console.log('Done! Your local database is now synced to Turso.');
process.exit(0);
