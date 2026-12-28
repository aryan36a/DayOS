# DayOS — Personal College, Goals, Sleep & INR Expense Tracker

A personal minimal productivity cockpit built with React, TypeScript, Tailwind CSS, Express, and SQLite (`node:sqlite` locally or **Turso** cloud SQLite for free hosting).

## Features
- **Google Classroom**: Browse enrolled courses, assignments, materials and announcements. Select individual attachments to copy or save as links, import a post into a chosen subject/resource folder, or create a local to-do/assignment with its deadline. Google connection setup: [docs/google-classroom.md](docs/google-classroom.md).
- **PIN / Password Gate**: First-time setup screen, signed HttpOnly session cookies, and passcode change in Settings.
- **8-Semester Tracker (Starting Sem 6)**: Sem 1–4 baseline CGPA (`7.03`), Sem 5 results pending, Sem 6 active by default, Sem 7–8 upcoming.
- **College Timetable, Weekly Attendance & Holiday/Half-Day**:
  - Upload CSV/TSV/JSON timetables, paste from Excel/Sheets, or view a timetable image/PDF side-by-side.
  - Full-week proportional Time × Day matrix + Weekly Attendance Card showing **Attended**, **Not Attended**, **Not Updated**, **Holiday / Cancelled**, and **Upcoming**.
  - Mark **Full Day Holiday** or **Half Day**, log **Extra Lectures**, track **Missed Reasons** with JSON export.
- **Exams & Marks Tracker**: CCE1 / CCE2 / CCE3 / Endsem timetable that automatically replaces overlapping lectures, plus inline marks matrix.
- **Sleep & Wakeup Tracker**: 1-tap toggle, 14-day timeline, morning class correlation, and a **Nothing Phone (2a)** MacroDroid webhook (`POST /api/sleep/webhook`).
- **To-Do, Habits, Goals & INR (`₹`) Expense Tracker**: Priorities, streaks, Short/Mid/Long-Term goals, monthly budget & category caps.

## Local Development
```bash
npm install
npm run dev
```
Production build & run locally:
```bash
npm run build
npm start
```

---

## Free Cloud Hosting Guide (Render / Koyeb + Turso)

Because free container hosts wipe local files on sleep/redeploy, DayOS supports **Turso** (permanent free hosted SQLite) automatically whenever `TURSO_DATABASE_URL` is set.

### Step 1 — Create Free Turso Database
1. Sign up free at [turso.tech](https://turso.tech) (no credit card required).
2. Create a database (e.g. `dayos`) and copy:
   - `TURSO_DATABASE_URL` (`libsql://...`)
   - `TURSO_AUTH_TOKEN`
3. *(Optional)* Push your existing local `data/tracker.db` (PIN, Sem 6 timetable, CGPA, etc.) up to Turso:
   ```powershell
   $env:TURSO_DATABASE_URL="libsql://your-db.turso.io"
   $env:TURSO_AUTH_TOKEN="your-token"
   npm run migrate:turso
   ```

### Step 2 — Deploy Free Web Service on Render (or Koyeb)
1. Push this folder to a **private GitHub repo**.
2. On [render.com](https://render.com), click **New → Blueprint** (uses `render.yaml`) or **New → Web Service**:
   - **Build Command**: `npm install && npm run build`
   - **Start Command**: `npm start`
   - **Environment Variables**:
     - `NODE_ENV=production`
     - `COOKIE_SECURE=true`
     - `USER_TZ_OFFSET_MINS=330` (IST `+05:30`)
     - `TURSO_DATABASE_URL=...`
     - `TURSO_AUTH_TOKEN=...`
3. *(Optional for Nothing Phone 2a sleep webhook)*: On [cron-job.org](https://cron-job.org), add a free `GET` ping every 14 minutes to `https://your-app.onrender.com/api/health` so Render stays warm (or set MacroDroid's HTTP timeout to 60s).
