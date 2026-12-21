import React, { useState } from 'react';
import {
  Lock,
  ArrowRight,
  Eye,
  EyeOff,
  UserPlus,
  LogIn,
  Clock,
  ShieldCheck,
} from 'lucide-react';
import { api } from '../lib/api';

interface AuthGateProps {
  setupRequired: boolean;
  onAuthenticated: () => void;
}

export function AuthGate({ setupRequired, onAuthenticated }: AuthGateProps) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [passcode, setPasscode] = useState('');
  const [confirmPasscode, setConfirmPasscode] = useState('');
  const [remember, setRemember] = useState(true);
  const [showPass, setShowPass] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [pendingNotice, setPendingNotice] = useState('');

  const isRegister = !setupRequired && mode === 'register';

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setPendingNotice('');

    const cleanUsername = username.trim().toLowerCase();
    if (!/^[a-z0-9._-]{3,32}$/.test(cleanUsername)) {
      setError('Username must be 3–32 characters (letters, numbers, ., _, -).');
      return;
    }

    if (setupRequired) {
      if (passcode.trim().length < 6) {
        setError('Admin password must be at least 6 characters.');
        return;
      }
      if (passcode !== confirmPasscode) {
        setError('Passwords do not match.');
        return;
      }
    } else if (isRegister) {
      if (displayName.trim().length < 2) {
        setError('Display name must be at least 2 characters.');
        return;
      }
      if (passcode.length < 8) {
        setError('Password must be at least 8 characters.');
        return;
      }
      if (passcode !== confirmPasscode) {
        setError('Passwords do not match.');
        return;
      }
    } else if (!passcode.trim()) {
      setError('Password / PIN is required.');
      return;
    }

    setLoading(true);
    try {
      if (setupRequired) {
        await api.post('/api/auth/setup', {
          username: cleanUsername,
          displayName: displayName.trim() || cleanUsername,
          passcode: passcode.trim(),
        });
        onAuthenticated();
      } else if (isRegister) {
        const res = await api.post<{ message: string }>('/api/auth/register', {
          username: cleanUsername,
          displayName: displayName.trim(),
          password: passcode,
        });
        setPendingNotice(
          res.message ||
            `Account @${cleanUsername} created and awaiting admin approval before sign in.`
        );
        setPasscode('');
        setConfirmPasscode('');
        setMode('login');
      } else {
        await api.post('/api/auth/login', {
          username: cleanUsername,
          passcode: passcode.trim(),
          remember,
        });
        onAuthenticated();
      }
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
              {setupRequired ? <ShieldCheck className="h-4 w-4" /> : <Lock className="h-4 w-4" />}
            </div>
            <div>
              <h1 className="text-sm font-semibold tracking-tight text-zinc-100">DayOS</h1>
              <p className="text-[11px] text-zinc-500">Multi-User Academic Cockpit</p>
            </div>
          </div>
          <span className="rounded-md border border-white/[0.09] bg-white/[0.03] px-2 py-0.5 font-mono text-[10px] font-medium text-zinc-300">
            {setupRequired ? 'ADMIN SETUP' : 'SECURE'}
          </span>
        </div>

        {!setupRequired && (
          <div className="mb-4 grid grid-cols-2 gap-1 rounded-lg border border-white/[0.08] bg-[#111115] p-1">
            <button
              type="button"
              onClick={() => {
                setMode('login');
                setError('');
              }}
              className={`inline-flex items-center justify-center gap-1.5 rounded-md py-1.5 text-xs font-medium transition ${
                mode === 'login'
                  ? 'bg-zinc-100 text-zinc-950'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <LogIn className="h-3.5 w-3.5" />
              Sign In
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('register');
                setError('');
                setPendingNotice('');
              }}
              className={`inline-flex items-center justify-center gap-1.5 rounded-md py-1.5 text-xs font-medium transition ${
                mode === 'register'
                  ? 'bg-zinc-100 text-zinc-950'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <UserPlus className="h-3.5 w-3.5" />
              Create Account
            </button>
          </div>
        )}

        <p className="mb-4 text-xs text-zinc-400">
          {setupRequired
            ? 'First-time setup — create the primary Admin account to manage workspace users.'
            : isRegister
            ? 'Request a new personal workspace. An admin must approve your account before you can sign in.'
            : 'Sign in with your username and password / PIN.'}
        </p>

        {pendingNotice && (
          <div className="mb-4 flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2.5 text-xs text-amber-200">
            <Clock className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
            <span>{pendingNotice}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-3.5">
          <div>
            <label className="mb-1 block text-[11px] font-medium text-zinc-400">Username</label>
            <input
              type="text"
              autoFocus
              autoComplete="username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="e.g. aryan"
              className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 text-sm text-zinc-100 placeholder-zinc-600 outline-none transition focus:border-white/30"
            />
          </div>

          {(setupRequired || isRegister) && (
            <div>
              <label className="mb-1 block text-[11px] font-medium text-zinc-400">
                Display Name
              </label>
              <input
                type="text"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="e.g. Aryan"
                className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 text-sm text-zinc-100 placeholder-zinc-600 outline-none transition focus:border-white/30"
              />
            </div>
          )}

          <div>
            <label className="mb-1 block text-[11px] font-medium text-zinc-400">
              {setupRequired
                ? 'Admin Password (min 6 chars)'
                : isRegister
                ? 'Create Password (min 8 chars)'
                : 'Password / PIN'}
            </label>
            <div className="relative">
              <input
                type={showPass ? 'text' : 'password'}
                autoComplete={isRegister || setupRequired ? 'new-password' : 'current-password'}
                value={passcode}
                onChange={(e) => setPasscode(e.target.value)}
                placeholder="••••••••"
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

          {(setupRequired || isRegister) && (
            <div>
              <label className="mb-1 block text-[11px] font-medium text-zinc-400">
                Confirm Password
              </label>
              <input
                type={showPass ? 'text' : 'password'}
                autoComplete="new-password"
                value={confirmPasscode}
                onChange={(e) => setConfirmPasscode(e.target.value)}
                placeholder="••••••••"
                className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 text-sm text-zinc-100 placeholder-zinc-600 outline-none transition focus:border-white/30"
              />
            </div>
          )}

          {!setupRequired && !isRegister && (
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
            {loading
              ? 'Please wait...'
              : setupRequired
              ? 'Create Admin & Enter'
              : isRegister
              ? 'Request Account'
              : 'Sign In'}
            <ArrowRight className="h-3.5 w-3.5" />
          </button>
        </form>
      </div>
    </div>
  );
}
