import React, { useState } from 'react';
import { Lock, ArrowRight, Eye, EyeOff } from 'lucide-react';
import { api } from '../lib/api';

interface AuthGateProps {
  setupRequired: boolean;
  onAuthenticated: () => void;
}

export function AuthGate({ setupRequired, onAuthenticated }: AuthGateProps) {
  const [passcode, setPasscode] = useState('');
  const [confirmPasscode, setConfirmPasscode] = useState('');
  const [userName, setUserName] = useState('');
  const [remember, setRemember] = useState(true);
  const [showPass, setShowPass] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');

    if (passcode.trim().length < 4) {
      setError('PIN / Password must be at least 4 characters.');
      return;
    }

    if (setupRequired && passcode !== confirmPasscode) {
      setError('Passcodes do not match.');
      return;
    }

    setLoading(true);
    try {
      if (setupRequired) {
        await api.post('/api/auth/setup', {
          passcode: passcode.trim(),
          userName: userName.trim() || 'Student',
        });
      } else {
        await api.post('/api/auth/login', {
          passcode: passcode.trim(),
          remember,
        });
      }
      onAuthenticated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="bg-dot-grid relative flex min-h-screen items-center justify-center bg-[#050506] px-4 py-10">
      <div className="pointer-events-none absolute inset-x-0 top-0 h-72 bg-gradient-to-b from-white/[0.03] to-transparent" />

      <div className="relative w-full max-w-sm rounded-xl border border-white/[0.1] bg-[#0b0b0e] p-6 shadow-2xl">
        <div className="mb-5 flex items-center justify-between border-b border-white/[0.07] pb-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-white/[0.12] bg-white/[0.04] text-zinc-100">
              <Lock className="h-4 w-4" />
            </div>
            <div>
              <h1 className="text-sm font-semibold tracking-tight text-zinc-100">DayOS</h1>
              <p className="text-[11px] text-zinc-500">Personal Tracker</p>
            </div>
          </div>
          <span className="rounded-md border border-white/[0.09] bg-white/[0.03] px-2 py-0.5 font-mono text-[10px] font-medium text-zinc-300">
            SEM 6 / 8
          </span>
        </div>

        <p className="mb-4 text-xs text-zinc-400">
          {setupRequired
            ? 'First-time setup — set a private PIN or password for your workspace.'
            : 'Enter your PIN or password to continue.'}
        </p>

        <form onSubmit={handleSubmit} className="space-y-3.5">
          {setupRequired && (
            <div>
              <label className="mb-1 block text-[11px] font-medium text-zinc-400">
                Name
              </label>
              <input
                type="text"
                value={userName}
                onChange={(e) => setUserName(e.target.value)}
                placeholder="e.g. Aryan"
                className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 text-sm text-zinc-100 placeholder-zinc-600 outline-none transition focus:border-white/30"
              />
            </div>
          )}

          <div>
            <label className="mb-1 block text-[11px] font-medium text-zinc-400">
              {setupRequired ? 'Create PIN / Password (min 4 chars)' : 'PIN / Password'}
            </label>
            <div className="relative">
              <input
                type={showPass ? 'text' : 'password'}
                value={passcode}
                onChange={(e) => setPasscode(e.target.value)}
                placeholder="••••"
                autoFocus
                className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 pr-9 text-sm text-zinc-100 placeholder-zinc-600 outline-none transition focus:border-white/30"
              />
              <button
                type="button"
                onClick={() => setShowPass((s) => !s)}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-200"
              >
                {showPass ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>

          {setupRequired && (
            <div>
              <label className="mb-1 block text-[11px] font-medium text-zinc-400">
                Confirm PIN / Password
              </label>
              <input
                type={showPass ? 'text' : 'password'}
                value={confirmPasscode}
                onChange={(e) => setConfirmPasscode(e.target.value)}
                placeholder="••••"
                className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 text-sm text-zinc-100 placeholder-zinc-600 outline-none transition focus:border-white/30"
              />
            </div>
          )}

          {!setupRequired && (
            <label className="flex cursor-pointer items-center gap-2 text-xs text-zinc-400">
              <input
                type="checkbox"
                checked={remember}
                onChange={(e) => setRemember(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-white/20 bg-[#111115] accent-white"
              />
              Stay signed in for 30 days
            </label>
          )}

          {error && (
            <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="flex w-full items-center justify-center gap-2 rounded-lg bg-zinc-100 px-4 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-white disabled:opacity-50"
          >
            {loading ? 'Unlocking...' : setupRequired ? 'Save & Enter Workspace' : 'Unlock Workspace'}
            <ArrowRight className="h-3.5 w-3.5" />
          </button>
        </form>
      </div>
    </div>
  );
}
