import React, { useState } from 'react';
import { Save, Download, Upload, Shield, CheckCircle2, AlertCircle, EyeOff } from 'lucide-react';
import { api, type UploadProgress } from '../lib/api';
import { UploadProgressBar } from './UploadProgressBar';
import type { AppSettings, AuthUser, ImpersonationState } from '../types';

interface SettingsPageProps {
  settings: AppSettings;
  currentUser?: AuthUser | null;
  impersonating?: ImpersonationState | null;
  onUpdated: () => void;
  onLoggedOutAll?: () => void;
  authDisabled: boolean;
}

export function SettingsPage({
  settings,
  currentUser,
  impersonating,
  onUpdated,
  onLoggedOutAll,
  authDisabled,
}: SettingsPageProps) {
  const [form, setForm] = useState({
    userName: settings.userName,
    activeSemester: settings.activeSemester,
    totalSemesters: settings.totalSemesters,
    defaultAttendanceTarget: settings.defaultAttendanceTarget,
    monthlyBudget: settings.monthlyBudget,
    currencySymbol: settings.currencySymbol,
    showSunday: settings.showSunday,
    categoryBudgets: { ...settings.categoryBudgets },
  });

  const [pinForm, setPinForm] = useState({ currentPasscode: '', newPasscode: '' });
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const [restoreProgress, setRestoreProgress] = useState<UploadProgress | null>(null);
  const [restoreFileName, setRestoreFileName] = useState('');

  async function saveSettings(e: React.FormEvent) {
    e.preventDefault();
    setMsg('');
    setErr('');
    try {
      await api.patch('/api/settings', form);
      setMsg('Settings saved.');
      onUpdated();
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Failed to save');
    }
  }

  async function changePin(e: React.FormEvent) {
    e.preventDefault();
    setMsg('');
    setErr('');
    try {
      await api.post('/api/auth/change-passcode', pinForm);
      setPinForm({ currentPasscode: '', newPasscode: '' });
      setMsg('PIN / Password updated.');
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Failed to update PIN');
    }
  }

  async function exportBackup() {
    const data = await api.get<Record<string, unknown>>('/api/export');
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `dayos-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function exportReasons() {
    const data = await api.get<Record<string, unknown>>('/api/attendance/reasons/export?semesterId=all');
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `missed-reasons-all-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function importBackup(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';
    setMsg('');
    setErr('');
    setRestoreFileName(file.name);
    setRestoreProgress({ loaded: 0, total: file.size || 1, percent: 0 });
    const reader = new FileReader();
    reader.onprogress = (ev) => {
      if (ev.lengthComputable && ev.total > 0) {
        setRestoreProgress({
          loaded: ev.loaded,
          total: ev.total,
          percent: Math.min(90, Math.round((ev.loaded / ev.total) * 90)),
        });
      }
    };
    reader.onload = async () => {
      try {
        setRestoreProgress({ loaded: file.size || 1, total: file.size || 1, percent: 100 });
        const parsed = JSON.parse(String(reader.result || '{}'));
        await api.post('/api/import', parsed);
        setMsg('Full backup restored.');
        onUpdated();
      } catch (error) {
        setErr(error instanceof Error ? error.message : 'Invalid backup file');
      } finally {
        setRestoreProgress(null);
        setRestoreFileName('');
      }
    };
    reader.onerror = () => {
      setErr('Failed to read backup file');
      setRestoreProgress(null);
      setRestoreFileName('');
    };
    reader.readAsText(file);
  }

  return (
    <div className="mx-auto max-w-4xl space-y-5">
      {msg && (
        <div className="flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-4 py-2 text-xs text-emerald-300">
          <CheckCircle2 className="h-4 w-4" />
          {msg}
        </div>
      )}
      {err && (
        <div className="flex items-center gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-4 py-2 text-xs text-rose-300">
          <AlertCircle className="h-4 w-4" />
          {err}
        </div>
      )}

      <form
        onSubmit={saveSettings}
        className="space-y-4 rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-5"
      >
        <h2 className="text-sm font-semibold text-zinc-100">Workspace, Semester & Budget</h2>

        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-[11px] font-medium text-zinc-400">Name</label>
            <input
              type="text"
              value={form.userName}
              onChange={(e) => setForm({ ...form, userName: e.target.value })}
              className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 text-sm text-zinc-100"
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] font-medium text-zinc-400">
              Aggregate Attendance Target %
            </label>
            <input
              type="number"
              min={1}
              max={99}
              value={form.defaultAttendanceTarget}
              onChange={(e) =>
                setForm({ ...form, defaultAttendanceTarget: Number(e.target.value) })
              }
              className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 text-sm text-zinc-100"
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] font-medium text-zinc-400">
              Current Semester
            </label>
            <input
              type="number"
              min={1}
              max={form.totalSemesters}
              value={form.activeSemester}
              onChange={(e) => setForm({ ...form, activeSemester: Number(e.target.value) })}
              className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 text-sm text-zinc-100"
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] font-medium text-zinc-400">
              Total Semesters
            </label>
            <input
              type="number"
              min={1}
              max={12}
              value={form.totalSemesters}
              onChange={(e) => setForm({ ...form, totalSemesters: Number(e.target.value) })}
              className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 text-sm text-zinc-100"
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] font-medium text-zinc-400">
              Monthly Budget ({form.currencySymbol})
            </label>
            <input
              type="number"
              min={0}
              value={form.monthlyBudget}
              onChange={(e) => setForm({ ...form, monthlyBudget: Number(e.target.value) })}
              className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 text-sm text-zinc-100"
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] font-medium text-zinc-400">Currency</label>
            <input
              type="text"
              value={form.currencySymbol}
              onChange={(e) => setForm({ ...form, currencySymbol: e.target.value })}
              className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 text-sm text-zinc-100"
            />
          </div>
        </div>

        <label className="flex cursor-pointer items-center gap-2 text-xs text-zinc-400">
          <input
            type="checkbox"
            checked={form.showSunday}
            onChange={(e) => setForm({ ...form, showSunday: e.target.checked })}
            className="h-3.5 w-3.5 rounded border-white/20 bg-[#111115] accent-white"
          />
          Show Sunday column in weekly timetable
        </label>

        <div>
          <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
            Category Monthly Caps ({form.currencySymbol})
          </h3>
          <div className="grid gap-2.5 sm:grid-cols-2 md:grid-cols-4">
            {Object.entries(form.categoryBudgets).map(([cat, cap]) => (
              <div key={cat}>
                <label className="mb-1 block text-[11px] text-zinc-500">{cat}</label>
                <input
                  type="number"
                  min={0}
                  value={cap}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      categoryBudgets: {
                        ...form.categoryBudgets,
                        [cat]: Number(e.target.value),
                      },
                    })
                  }
                  className="w-full rounded-lg border border-white/[0.08] bg-[#111115] px-2.5 py-1.5 font-mono text-xs text-zinc-100"
                />
              </div>
            ))}
          </div>
        </div>

        <button
          type="submit"
          className="inline-flex items-center gap-1.5 rounded-lg bg-zinc-100 px-4 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-white"
        >
          <Save className="h-3.5 w-3.5" />
          Save Settings
        </button>
      </form>

      {!authDisabled && impersonating?.active && (
        <div className="flex items-start gap-3 rounded-xl border border-amber-500/25 bg-amber-500/[0.06] p-4 text-xs text-zinc-300">
          <EyeOff className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
          <div>
            <p className="font-semibold text-amber-200">
              Account &amp; Security controls hidden in Anonymous View
            </p>
            <p className="mt-0.5 text-zinc-400">
              To reset @{currentUser?.username}&apos;s password or manage their sessions without
              affecting your own session, use the Admin Console.
            </p>
          </div>
        </div>
      )}

      {!authDisabled && !impersonating?.active && (
        <form
          onSubmit={changePin}
          className="space-y-3.5 rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Shield className="h-4 w-4 text-zinc-300" />
              <div>
                <h2 className="text-sm font-semibold text-zinc-100">Account & Security</h2>
                {currentUser && (
                  <p className="font-mono text-[11px] text-zinc-500">
                    Signed in as @{currentUser.username} ({currentUser.role})
                  </p>
                )}
              </div>
            </div>
            {onLoggedOutAll && (
              <button
                type="button"
                onClick={async () => {
                  await api.post('/api/auth/logout-all');
                  onLoggedOutAll();
                }}
                className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-1.5 text-xs font-medium text-rose-300 hover:bg-rose-500/20"
              >
                Sign Out All Devices
              </button>
            )}
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <input
              type="password"
              required
              placeholder="Current Password / PIN"
              value={pinForm.currentPasscode}
              onChange={(e) => setPinForm({ ...pinForm, currentPasscode: e.target.value })}
              className="rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 text-xs text-zinc-100"
            />
            <input
              type="password"
              required
              minLength={6}
              placeholder="New Password (min 6 chars)"
              value={pinForm.newPasscode}
              onChange={(e) => setPinForm({ ...pinForm, newPasscode: e.target.value })}
              className="rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 text-xs text-zinc-100"
            />
          </div>
          <button
            type="submit"
            className="rounded-lg border border-white/[0.1] bg-[#111115] px-3.5 py-1.5 text-xs font-medium text-zinc-200 hover:border-white/25"
          >
            Update Password
          </button>
        </form>
      )}

      <div className="space-y-3 rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-sm font-semibold text-zinc-100">Backup & Restore</h2>
            <p className="text-xs text-zinc-500">
              Export or restore all semesters, timetable, attendance, tasks, goals, and expenses.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              onClick={exportReasons}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.1] bg-[#111115] px-3.5 py-1.5 text-xs font-medium text-zinc-200 hover:border-white/25"
            >
              <Download className="h-3.5 w-3.5" />
              Export Reasons JSON
            </button>
            <button
              onClick={exportBackup}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.1] bg-[#111115] px-3.5 py-1.5 text-xs font-medium text-zinc-200 hover:border-white/25"
            >
              <Download className="h-3.5 w-3.5" />
              Export JSON
            </button>
            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-zinc-100 px-3.5 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-white">
              <Upload className="h-3.5 w-3.5" />
              {restoreProgress ? 'Restoring...' : 'Restore JSON'}
              <input
                type="file"
                accept=".json"
                disabled={Boolean(restoreProgress)}
                onChange={importBackup}
                className="hidden"
              />
            </label>
          </div>
        </div>
        {restoreProgress && (
          <UploadProgressBar
            compact
            progress={restoreProgress}
            label={`Restoring ${restoreFileName || 'backup'}...`}
          />
        )}
      </div>
    </div>
  );
}
