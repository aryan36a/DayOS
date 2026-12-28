import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ShieldCheck,
  Check,
  X,
  Ban,
  RefreshCw,
  KeyRound,
  Trash2,
  Clock,
  Users,
  AlertTriangle,
  EyeOff,
  BarChart3,
  Activity,
  Search,
  Flame,
} from 'lucide-react';
import { api } from '../lib/api';
import { Modal } from './Modal';
import {
  PlatformAnalyticsPanel,
  UserDetailedAnalyticsPanel,
  formatDuration,
  formatRelativeTime,
} from './AdminAnalyticsView';
import type {
  AdminUserRecord,
  ImpersonationState,
  PlatformAnalyticsResponse,
  UserDetailedAnalyticsResponse,
} from '../types';

interface AdminPageProps {
  currentUserId: number;
  impersonating?: ImpersonationState | null;
  onImpersonateUser: (userId: number, readOnly?: boolean) => Promise<void>;
  onExitImpersonation: () => Promise<void>;
  refreshSignal: number;
  onDataChanged: () => void;
}

const STATUS_BADGE: Record<AdminUserRecord['status'], string> = {
  pending: 'border-amber-500/30 bg-amber-500/10 text-amber-300',
  approved: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300',
  suspended: 'border-rose-500/30 bg-rose-500/10 text-rose-300',
  rejected: 'border-white/[0.08] bg-white/[0.03] text-zinc-500',
};

type AdminTab = 'users' | 'platform' | 'user';

export function AdminPage({
  currentUserId,
  impersonating,
  onImpersonateUser,
  onExitImpersonation,
  refreshSignal,
  onDataChanged,
}: AdminPageProps) {
  const [tab, setTab] = useState<AdminTab>('users');
  const [days, setDays] = useState<number>(30);
  const [users, setUsers] = useState<AdminUserRecord[]>([]);
  const [platformAnalytics, setPlatformAnalytics] = useState<PlatformAnalyticsResponse | null>(null);
  const [selectedAnalyticsUserId, setSelectedAnalyticsUserId] = useState<number | null>(null);
  const [userAnalytics, setUserAnalytics] = useState<UserDetailedAnalyticsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [analyticsLoading, setAnalyticsLoading] = useState(false);
  const [userAnalyticsLoading, setUserAnalyticsLoading] = useState(false);
  const [switchingUserId, setSwitchingUserId] = useState<number | null>(null);
  const [userSearch, setUserSearch] = useState('');
  const [error, setError] = useState('');

  // Reset password modal
  const [resetTarget, setResetTarget] = useState<AdminUserRecord | null>(null);
  const [newPassword, setNewPassword] = useState('');
  const [resetting, setResetting] = useState(false);

  // Delete confirmation modal
  const [deleteTarget, setDeleteTarget] = useState<AdminUserRecord | null>(null);
  const [deleting, setDeleting] = useState(false);

  const loadUsersAndOverview = useCallback(async () => {
    setError('');
    setAnalyticsLoading(true);
    try {
      const [list, overview] = await Promise.all([
        api.get<AdminUserRecord[]>('/api/admin/users'),
        api.get<PlatformAnalyticsResponse>(`/api/admin/analytics/overview?days=${days}`),
      ]);
      setUsers(list);
      setPlatformAnalytics(overview);
      setSelectedAnalyticsUserId((prev) => {
        if (prev && list.some((u) => u.id === prev)) return prev;
        return list.find((u) => u.id !== currentUserId)?.id ?? list[0]?.id ?? null;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load admin data');
    } finally {
      setLoading(false);
      setAnalyticsLoading(false);
    }
  }, [days, currentUserId]);

  const loadUserDetail = useCallback(async (uid: number, rangeDays: number) => {
    setUserAnalyticsLoading(true);
    setError('');
    try {
      const detail = await api.get<UserDetailedAnalyticsResponse>(
        `/api/admin/analytics/users/${uid}?days=${rangeDays}`
      );
      setUserAnalytics(detail);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load user analytics');
    } finally {
      setUserAnalyticsLoading(false);
    }
  }, []);

  useEffect(() => {
    loadUsersAndOverview();
  }, [loadUsersAndOverview, refreshSignal]);

  useEffect(() => {
    if (tab === 'user' && selectedAnalyticsUserId) {
      loadUserDetail(selectedAnalyticsUserId, days);
    }
  }, [tab, selectedAnalyticsUserId, days, refreshSignal, loadUserDetail]);

  async function act(url: string) {
    setError('');
    try {
      await api.post(url);
      await loadUsersAndOverview();
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Action failed');
    }
  }

  async function handleImpersonate(userId: number) {
    setError('');
    setSwitchingUserId(userId);
    try {
      await onImpersonateUser(userId, true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not access user profile');
    } finally {
      setSwitchingUserId(null);
    }
  }

  function openUserAnalytics(userId: number) {
    setSelectedAnalyticsUserId(userId);
    setTab('user');
  }

  async function submitResetPassword(e: React.FormEvent) {
    e.preventDefault();
    if (!resetTarget || newPassword.trim().length < 6) return;
    setResetting(true);
    setError('');
    try {
      await api.post(`/api/admin/users/${resetTarget.id}/reset-password`, {
        newPassword: newPassword.trim(),
      });
      setResetTarget(null);
      setNewPassword('');
      await loadUsersAndOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Password reset failed');
    } finally {
      setResetting(false);
    }
  }

  async function confirmDeleteUser() {
    if (!deleteTarget) return;
    setDeleting(true);
    setError('');
    try {
      await api.del(`/api/admin/users/${deleteTarget.id}`);
      setDeleteTarget(null);
      await loadUsersAndOverview();
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Delete failed');
    } finally {
      setDeleting(false);
    }
  }

  const usageByUserId = useMemo(
    () => new Map((platformAnalytics?.users || []).map((u) => [u.id, u])),
    [platformAnalytics]
  );

  const pendingUsers = useMemo(() => users.filter((u) => u.status === 'pending'), [users]);
  const filteredUsers = useMemo(() => {
    const q = userSearch.trim().toLowerCase();
    if (!q) return users;
    return users.filter(
      (u) =>
        u.display_name.toLowerCase().includes(q) ||
        u.username.toLowerCase().includes(q) ||
        u.status.toLowerCase().includes(q)
    );
  }, [users, userSearch]);

  const counts = useMemo(
    () => ({
      total: users.length,
      pending: pendingUsers.length,
      approved: users.filter((u) => u.status === 'approved').length,
      restricted: users.filter((u) => u.status === 'suspended' || u.status === 'rejected').length,
    }),
    [users, pendingUsers.length]
  );

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-5">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg border border-white/[0.1] bg-[#111115] text-zinc-100">
            <ShieldCheck className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-base font-semibold tracking-tight text-zinc-100">
              Admin Console, Anonymous Access &amp; Usage Analytics
            </h1>
            <p className="text-xs text-zinc-500">
              Approve accounts, inspect user profiles anonymously, and track detailed per-user engagement.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex rounded-lg border border-white/[0.09] bg-[#111115] p-0.5 text-xs">
            {(
              [
                ['users', 'Accounts & Access', Users],
                ['platform', 'Platform Analytics', Activity],
                ['user', 'User Analytics', BarChart3],
              ] as const
            ).map(([key, label, Icon]) => (
              <button
                key={key}
                type="button"
                onClick={() => setTab(key)}
                className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition ${
                  tab === key ? 'bg-zinc-100 text-zinc-950' : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{label}</span>
              </button>
            ))}
          </div>

          <select
            aria-label="Analytics date range"
            value={days}
            onChange={(e) => setDays(Number(e.target.value))}
            className="rounded-lg border border-white/[0.1] bg-[#111115] px-2.5 py-1.5 text-xs font-medium text-zinc-200 outline-none"
          >
            <option value={7}>Last 7d</option>
            <option value={14}>Last 14d</option>
            <option value={30}>Last 30d</option>
            <option value={90}>Last 90d</option>
          </select>

          <button
            type="button"
            onClick={() => {
              void loadUsersAndOverview();
              if (tab === 'user' && selectedAnalyticsUserId) {
                void loadUserDetail(selectedAnalyticsUserId, days);
              }
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.1] bg-[#111115] px-3 py-1.5 text-xs font-medium text-zinc-200 hover:border-white/25"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-300">
          {error}
        </div>
      )}

      {tab === 'platform' && (
        <PlatformAnalyticsPanel
          data={platformAnalytics}
          loading={analyticsLoading}
          onSelectUser={openUserAnalytics}
          onImpersonateUser={(uid) => void handleImpersonate(uid)}
        />
      )}

      {tab === 'user' && selectedAnalyticsUserId && (
        <UserDetailedAnalyticsPanel
          data={userAnalytics}
          loading={userAnalyticsLoading}
          allUsers={users}
          selectedUserId={selectedAnalyticsUserId}
          currentAdminId={currentUserId}
          onSelectUser={(uid) => setSelectedAnalyticsUserId(uid)}
          onImpersonateUser={(uid) => void handleImpersonate(uid)}
        />
      )}

      {tab === 'users' && (
        <>
          {/* KPI Cards */}
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <div className="rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-4">
              <div className="flex items-center justify-between text-[11px] text-zinc-500">
                <span>Total Accounts</span>
                <Users className="h-3.5 w-3.5" />
              </div>
              <div className="mt-1 font-mono text-xl font-semibold text-zinc-100">
                {counts.total}{' '}
                <span className="text-xs font-normal text-zinc-500">
                  ({counts.approved} approved · {counts.restricted} restricted)
                </span>
              </div>
            </div>

            <div className="rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-4">
              <div className="flex items-center justify-between text-[11px] text-zinc-500">
                <span>Pending Approval</span>
                <Clock className="h-3.5 w-3.5 text-amber-300" />
              </div>
              <div
                className={`mt-1 font-mono text-xl font-semibold ${
                  counts.pending > 0 ? 'text-amber-300' : 'text-zinc-100'
                }`}
              >
                {counts.pending}
              </div>
            </div>

            <div className="rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-4">
              <div className="flex items-center justify-between text-[11px] text-zinc-500">
                <span>Active &amp; Online</span>
                <span className="inline-flex items-center gap-1 text-emerald-400">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 animate-pulse" />
                  {platformAnalytics?.kpis.onlineNow ?? 0} live
                </span>
              </div>
              <div className="mt-1 font-mono text-xl font-semibold text-emerald-400">
                {platformAnalytics?.kpis.dauToday ?? 0}{' '}
                <span className="text-xs font-normal text-zinc-500">
                  DAU · {platformAnalytics?.kpis.wau7d ?? 0} WAU
                </span>
              </div>
            </div>

            <div className="rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-4">
              <div className="flex items-center justify-between text-[11px] text-zinc-500">
                <span>Usage ({days}d)</span>
                <Activity className="h-3.5 w-3.5 text-sky-400" />
              </div>
              <div className="mt-1 font-mono text-xl font-semibold text-sky-300">
                {formatDuration(platformAnalytics?.kpis.totalActiveSeconds ?? 0)}
              </div>
              <div className="mt-0.5 font-mono text-[10px] text-zinc-500">
                {platformAnalytics?.kpis.totalSessions ?? 0} sessions ·{' '}
                {platformAnalytics?.kpis.totalApiRequests ?? 0} API hits
              </div>
            </div>
          </div>

          {/* Pending Requests Spotlight */}
          {pendingUsers.length > 0 && (
            <section className="rounded-xl border border-amber-500/30 bg-amber-500/[0.05] p-5">
              <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold text-amber-200">
                <Clock className="h-4 w-4 text-amber-300" />
                Pending Account Requests ({pendingUsers.length})
              </h2>
              <div className="space-y-2">
                {pendingUsers.map((u) => (
                  <div
                    key={u.id}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-white/[0.08] bg-[#0b0b0e] px-4 py-3 text-xs"
                  >
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-semibold text-zinc-100">{u.display_name}</span>
                        <span className="font-mono text-[11px] text-zinc-400">@{u.username}</span>
                      </div>
                      <div className="mt-0.5 font-mono text-[10px] text-zinc-500">
                        Requested {new Date(u.created_at).toLocaleString('en-IN')}
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => act(`/api/admin/users/${u.id}/approve`)}
                        className="inline-flex items-center gap-1 rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-zinc-950 transition hover:bg-emerald-400"
                      >
                        <Check className="h-3.5 w-3.5" />
                        Accept User
                      </button>
                      <button
                        onClick={() => act(`/api/admin/users/${u.id}/reject`)}
                        className="inline-flex items-center gap-1 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-1.5 text-xs font-medium text-rose-300 transition hover:bg-rose-500/20"
                      >
                        <X className="h-3.5 w-3.5" />
                        Decline
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* All Users Table */}
          <section className="rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-5">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-zinc-100">All User Accounts</h2>
                <p className="text-[11px] text-zinc-500">
                  Access any user profile silently without altering their logs or sessions, or open full analytics.
                </p>
              </div>
              <div className="relative">
                <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
                <input
                  type="text"
                  placeholder="Search user..."
                  value={userSearch}
                  onChange={(e) => setUserSearch(e.target.value)}
                  className="rounded-lg border border-white/[0.09] bg-[#111115] py-1.5 pl-8 pr-3 text-xs text-zinc-100 placeholder-zinc-500 outline-none focus:border-white/25"
                />
              </div>
            </div>

            {loading ? (
              <p className="py-8 text-center text-xs text-zinc-500">Loading accounts...</p>
            ) : (
              <div className="divide-y divide-white/[0.06] overflow-hidden rounded-lg border border-white/[0.08] bg-[#08080a]">
                {filteredUsers.map((u) => {
                  const isSelf = u.id === currentUserId;
                  const isAdmin = u.role === 'admin';
                  const usage = usageByUserId.get(u.id);
                  const isViewingThis = impersonating?.active && impersonating.targetUser.id === u.id;
                  return (
                    <div
                      key={u.id}
                      className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            title={
                              usage?.onlineNow
                                ? 'Active right now'
                                : `Last active ${formatRelativeTime(usage?.lastActiveAt || u.last_login_at)}`
                            }
                            className={`h-2 w-2 rounded-full ${
                              usage?.onlineNow ? 'bg-emerald-400 animate-pulse' : 'bg-zinc-600'
                            }`}
                          />
                          <span className="font-semibold text-zinc-100">{u.display_name}</span>
                          <span className="font-mono text-[11px] text-zinc-400">@{u.username}</span>
                          <span
                            className={`rounded border px-1.5 py-0.5 font-mono text-[10px] uppercase ${
                              isAdmin
                                ? 'border-indigo-400/30 bg-indigo-500/15 text-indigo-300'
                                : 'border-white/[0.08] bg-[#111115] text-zinc-400'
                            }`}
                          >
                            {u.role}
                          </span>
                          <span
                            className={`rounded border px-1.5 py-0.5 font-mono text-[10px] capitalize ${
                              STATUS_BADGE[u.status]
                            }`}
                          >
                            {u.status}
                          </span>
                          {usage?.onlineNow && (
                            <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 font-mono text-[9px] font-semibold text-emerald-300">
                              ONLINE
                            </span>
                          )}
                          {isSelf && (
                            <span className="rounded bg-white/10 px-1.5 py-0.5 font-mono text-[10px] text-zinc-300">
                              You
                            </span>
                          )}
                          {isViewingThis && (
                            <span className="rounded border border-amber-400/30 bg-amber-400/15 px-1.5 py-0.5 font-mono text-[10px] text-amber-200">
                              Viewing Now
                            </span>
                          )}
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[10px] text-zinc-500">
                          <span>Joined {new Date(u.created_at).toLocaleDateString('en-IN')}</span>
                          <span>
                            Last active {formatRelativeTime(usage?.lastActiveAt || u.last_login_at)}
                          </span>
                          {usage && (
                            <>
                              <span className="text-sky-300">
                                {formatDuration(usage.activeSeconds)} ({days}d)
                              </span>
                              <span>{usage.sessionsCount} sessions</span>
                              <span>{usage.apiRequests} API</span>
                              <span className="inline-flex items-center gap-0.5 text-amber-300">
                                <Flame className="h-2.5 w-2.5" />
                                {usage.currentStreak}d
                              </span>
                              <span>Score {usage.engagementScore}/100</span>
                            </>
                          )}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => openUserAnalytics(u.id)}
                          title="View detailed usage analytics for this user"
                          className="inline-flex items-center gap-1 rounded-md border border-white/[0.09] bg-[#111115] px-2.5 py-1 text-[11px] font-medium text-zinc-200 hover:border-sky-400/40 hover:text-sky-300"
                        >
                          <BarChart3 className="h-3 w-3" />
                          Analytics
                        </button>

                        {!isSelf && (
                          isViewingThis ? (
                            <button
                              type="button"
                              onClick={() => void onExitImpersonation()}
                              className="inline-flex items-center gap-1 rounded-md border border-amber-400/40 bg-amber-400/20 px-2.5 py-1 text-[11px] font-semibold text-amber-100 hover:bg-amber-400/30"
                            >
                              <X className="h-3 w-3" />
                              Exit View
                            </button>
                          ) : (
                            <button
                              type="button"
                              disabled={switchingUserId === u.id}
                              onClick={() => void handleImpersonate(u.id)}
                              title="Access this profile anonymously in Read-Only mode without notifying the user or recording usage"
                              className="inline-flex items-center gap-1 rounded-md border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 text-[11px] font-medium text-amber-200 hover:bg-amber-500/20 disabled:opacity-40"
                            >
                              <EyeOff className="h-3 w-3" />
                              {switchingUserId === u.id ? 'Opening...' : 'Access Profile'}
                            </button>
                          )
                        )}

                        {u.status === 'pending' && (
                          <>
                            <button
                              onClick={() => act(`/api/admin/users/${u.id}/approve`)}
                              className="inline-flex items-center gap-1 rounded-md bg-emerald-500 px-2.5 py-1 text-[11px] font-semibold text-zinc-950 hover:bg-emerald-400"
                            >
                              <Check className="h-3 w-3" />
                              Accept
                            </button>
                            <button
                              onClick={() => act(`/api/admin/users/${u.id}/reject`)}
                              className="inline-flex items-center gap-1 rounded-md border border-rose-500/30 bg-rose-500/10 px-2.5 py-1 text-[11px] text-rose-300 hover:bg-rose-500/20"
                            >
                              <X className="h-3 w-3" />
                              Decline
                            </button>
                          </>
                        )}

                        {!isAdmin && u.status === 'approved' && (
                          <button
                            onClick={() => act(`/api/admin/users/${u.id}/suspend`)}
                            title="Suspend account & revoke active sessions"
                            className="inline-flex items-center gap-1 rounded-md border border-white/[0.09] bg-[#111115] px-2.5 py-1 text-[11px] text-zinc-300 hover:border-rose-500/40 hover:text-rose-300"
                          >
                            <Ban className="h-3 w-3" />
                            Suspend
                          </button>
                        )}

                        {!isAdmin && (u.status === 'suspended' || u.status === 'rejected') && (
                          <button
                            onClick={() => act(`/api/admin/users/${u.id}/reactivate`)}
                            className="inline-flex items-center gap-1 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-[11px] text-emerald-300 hover:bg-emerald-500/20"
                          >
                            <Check className="h-3 w-3" />
                            Approve / Reactivate
                          </button>
                        )}

                        <button
                          onClick={() => {
                            setResetTarget(u);
                            setNewPassword('');
                          }}
                          title="Reset password"
                          className="inline-flex items-center gap-1 rounded-md border border-white/[0.08] bg-[#111115] px-2.5 py-1 text-[11px] text-zinc-300 hover:border-white/25"
                        >
                          <KeyRound className="h-3 w-3" />
                          Reset Password
                        </button>

                        {!isSelf && !isAdmin && (
                          <button
                            onClick={() => setDeleteTarget(u)}
                            title="Delete user"
                            className="rounded p-1.5 text-zinc-500 hover:bg-white/[0.05] hover:text-rose-400"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </>
      )}

      {/* Modal: Reset User Password */}
      <Modal
        open={Boolean(resetTarget)}
        onClose={() => setResetTarget(null)}
        title={`Reset Password — @${resetTarget?.username || ''}`}
        subtitle="Existing sessions for this user will be signed out immediately."
        maxWidth="max-w-md"
      >
        <form onSubmit={submitResetPassword} className="space-y-3.5">
          <div>
            <label className="mb-1 block text-[11px] font-medium text-zinc-400">
              New Password (min 6 characters)
            </label>
            <input
              type="password"
              required
              minLength={6}
              autoFocus
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 text-sm text-zinc-100"
            />
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setResetTarget(null)}
              className="rounded-lg px-3 py-1.5 text-xs text-zinc-400 hover:bg-white/[0.05]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={resetting}
              className="rounded-lg bg-zinc-100 px-4 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-white disabled:opacity-40"
            >
              {resetting ? 'Saving...' : 'Update Password'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Modal: Confirm Delete User */}
      <Modal
        open={Boolean(deleteTarget)}
        onClose={() => {
          if (!deleting) setDeleteTarget(null);
        }}
        title="Delete User Account"
        subtitle="This permanently deletes the user and all their workspace data & files."
        maxWidth="max-w-md"
      >
        {deleteTarget && (
          <div className="space-y-4">
            <div className="flex items-start gap-3 rounded-lg border border-rose-500/25 bg-rose-500/[0.07] p-3.5 text-xs text-zinc-300">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
              <div>
                Permanently delete <strong className="text-zinc-100">{deleteTarget.display_name}</strong>{' '}
                (<span className="font-mono text-zinc-200">@{deleteTarget.username}</span>) and all of
                their subjects, attendance, assignments, files, exams, and expenses?
              </div>
            </div>
            <div className="flex justify-end gap-2 border-t border-white/[0.08] pt-3">
              <button
                type="button"
                disabled={deleting}
                onClick={() => setDeleteTarget(null)}
                className="rounded-lg border border-white/[0.08] bg-[#111115] px-3.5 py-1.5 text-xs font-medium text-zinc-300 hover:border-white/20"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={confirmDeleteUser}
                className="inline-flex items-center gap-1.5 rounded-lg bg-rose-500 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-rose-400 disabled:opacity-40"
              >
                <Trash2 className="h-3.5 w-3.5" />
                {deleting ? 'Deleting...' : 'Delete User'}
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
