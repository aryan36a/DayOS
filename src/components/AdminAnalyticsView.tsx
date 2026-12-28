import { useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  Clock,
  Download,
  EyeOff,
  Flame,
  Globe,
  HardDrive,
  Laptop,
  Layers,
  MousePointerClick,
  Search,
  Server,
  Smartphone,
  Timer,
  Users,
  Zap,
} from 'lucide-react';
import { DAY_SHORT, formatBytes, formatINR } from '../lib/api';
import { ProgressRing } from './ProgressRing';
import type {
  AnalyticsCountItem,
  AnalyticsDailyPoint,
  AnalyticsEndpointStat,
  AnalyticsFeatureStat,
  AnalyticsHeatmapCell,
  AnalyticsPageStat,
  PlatformAnalyticsResponse,
  PlatformAnalyticsUserRow,
  UserDetailedAnalyticsResponse,
} from '../types';

export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.round(Number(seconds) || 0));
  if (s < 60) return `${s}s`;
  const mins = Math.floor(s / 60);
  const remSecs = s % 60;
  if (mins < 60) return remSecs > 0 ? `${mins}m ${remSecs}s` : `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins > 0 ? `${hrs}h ${remMins}m` : `${hrs}h`;
}

export function formatRelativeTime(iso: string): string {
  if (!iso) return 'Never';
  const ts = new Date(iso).getTime();
  if (!Number.isFinite(ts)) return 'Never';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return 'Just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  const days = Math.floor(diffSec / 86400);
  if (days < 14) return `${days}d ago`;
  return new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
}

function formatHourLabel(hour: number | null): string {
  if (hour === null || hour === undefined) return '—';
  const suffix = hour >= 12 ? 'PM' : 'AM';
  const h12 = hour % 12 || 12;
  return `${h12}:00 ${suffix}`;
}

function scoreColor(score: number): string {
  if (score >= 75) return '#34d399';
  if (score >= 45) return '#38bdf8';
  if (score >= 20) return '#fbbf24';
  return '#71717a';
}

function downloadJson(filename: string, data: unknown) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

type TrendMetric = 'activeMinutes' | 'apiRequests' | 'pageViews' | 'sessions';

function DailyActivityChart({
  points,
  isPlatform,
}: {
  points: AnalyticsDailyPoint[];
  isPlatform?: boolean;
}) {
  const [metric, setMetric] = useState<TrendMetric>('activeMinutes');
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const values = useMemo(
    () =>
      points.map((p) => {
        if (metric === 'activeMinutes') return Math.round((p.activeSeconds / 60) * 10) / 10;
        if (metric === 'apiRequests') return p.apiRequests;
        if (metric === 'pageViews') return p.pageViews;
        return isPlatform ? p.dau || 0 : p.sessions;
      }),
    [points, metric, isPlatform]
  );

  const maxVal = Math.max(1, ...values);
  const hovered = hoverIdx !== null ? points[hoverIdx] : null;

  return (
    <div className="min-w-0 rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-4 sm:p-5">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-xs font-semibold text-zinc-100">Daily Activity Trend</h3>
          <p className="text-[11px] text-zinc-500">
            Hover any bar for exact daily telemetry ({points.length}d window)
          </p>
        </div>
        <div className="flex w-full flex-wrap gap-1 rounded-lg border border-white/[0.08] bg-[#111115] p-0.5 text-[11px] sm:w-auto">
          {(
            [
              ['activeMinutes', 'Active Min'],
              ['apiRequests', 'API Hits'],
              ['pageViews', 'Page Views'],
              ['sessions', isPlatform ? 'DAU' : 'Sessions'],
            ] as [TrendMetric, string][]
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setMetric(key)}
              className={`rounded-md px-2 py-1 font-medium transition ${
                metric === key ? 'bg-zinc-100 text-zinc-950' : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Hover readout */}
      <div className="mb-2 flex min-h-[22px] flex-wrap items-center justify-between gap-2 font-mono text-[11px] text-zinc-400">
        {hovered ? (
          <>
            <span className="font-semibold text-zinc-200">{hovered.date}</span>
            <div className="flex flex-wrap items-center gap-3">
              {isPlatform && <span>DAU: {hovered.dau || 0}</span>}
              <span className="text-sky-300">Active: {formatDuration(hovered.activeSeconds)}</span>
              <span>Sessions: {hovered.sessions}</span>
              <span>Views: {hovered.pageViews}</span>
              <span>API: {hovered.apiRequests}</span>
              <span>Mutations: {hovered.mutations}</span>
              {hovered.errors > 0 && <span className="text-rose-400">Errors: {hovered.errors}</span>}
            </div>
          </>
        ) : (
          <span className="text-zinc-500">
            Peak day: {maxVal} {metric === 'activeMinutes' ? 'min' : ''}
          </span>
        )}
      </div>

      {/* Bar chart */}
      <div className="flex h-36 items-end gap-[3px] rounded-lg border border-white/[0.06] bg-[#08080a] px-2.5 pb-2 pt-4">
        {points.map((p, idx) => {
          const val = values[idx];
          const pct = val > 0 ? Math.max(6, Math.round((val / maxVal) * 100)) : 2;
          const active = hoverIdx === idx;
          return (
            <div
              key={p.date}
              onMouseEnter={() => setHoverIdx(idx)}
              onMouseLeave={() => setHoverIdx(null)}
              className="group relative flex h-full flex-1 cursor-pointer flex-col items-center justify-end"
            >
              {p.errors > 0 && (
                <span
                  title={`${p.errors} error(s)`}
                  className="mb-1 h-1.5 w-1.5 rounded-full bg-rose-400"
                />
              )}
              <div
                style={{ height: `${pct}%` }}
                className={`w-full rounded-t-[3px] transition-all ${
                  val === 0
                    ? 'bg-white/[0.04]'
                    : active
                    ? 'bg-sky-300'
                    : 'bg-sky-500/65 group-hover:bg-sky-400'
                }`}
              />
            </div>
          );
        })}
      </div>
      <div className="mt-1.5 flex justify-between font-mono text-[10px] text-zinc-500">
        <span>{points[0]?.date || ''}</span>
        <span>{points[Math.floor(points.length / 2)]?.date || ''}</span>
        <span>{points[points.length - 1]?.date || ''}</span>
      </div>
    </div>
  );
}

function ActivityHeatmap({ cells }: { cells: AnalyticsHeatmapCell[] }) {
  const [hovered, setHovered] = useState<AnalyticsHeatmapCell | null>(null);

  const cellMap = useMemo(() => {
    const m = new Map<string, AnalyticsHeatmapCell>();
    for (const c of cells) m.set(`${c.dayOfWeek}|${c.hour}`, c);
    return m;
  }, [cells]);

  const maxScore = useMemo(
    () => Math.max(1, ...cells.map((c) => c.hits + Math.round(c.activeSeconds / 30))),
    [cells]
  );

  function intensityClass(cell: AnalyticsHeatmapCell | undefined): string {
    if (!cell) return 'bg-white/[0.03]';
    const score = cell.hits + Math.round(cell.activeSeconds / 30);
    if (score <= 0) return 'bg-white/[0.03]';
    const ratio = score / maxScore;
    if (ratio >= 0.75) return 'bg-emerald-400';
    if (ratio >= 0.5) return 'bg-emerald-500/75';
    if (ratio >= 0.25) return 'bg-emerald-500/45';
    return 'bg-emerald-500/20';
  }

  return (
    <div className="min-w-0 rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-4 sm:p-5">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-xs font-semibold text-zinc-100">Time-of-Day Activity Heatmap</h3>
          <p className="text-[11px] text-zinc-500">Weekday × Hour intensity across active periods</p>
        </div>
        <span className="font-mono text-[11px] text-zinc-400">
          {hovered
            ? `${DAY_SHORT[hovered.dayOfWeek]} ${String(hovered.hour).padStart(2, '0')}:00 · ${
                hovered.hits
              } hits · ${formatDuration(hovered.activeSeconds)}`
            : 'Hover a cell to inspect'}
        </span>
      </div>

      <div data-no-swipe="true" className="overflow-x-auto pb-1">
        <div className="min-w-[540px] space-y-1">
          <div className="grid grid-cols-[36px_repeat(24,minmax(0,1fr))] gap-1 font-mono text-[9px] text-zinc-500">
            <span />
            {Array.from({ length: 24 }, (_, h) => (
              <span key={h} className="text-center">
                {h % 3 === 0 ? String(h).padStart(2, '0') : ''}
              </span>
            ))}
          </div>
          {[1, 2, 3, 4, 5, 6, 0].map((dow) => (
            <div key={dow} className="grid grid-cols-[36px_repeat(24,minmax(0,1fr))] items-center gap-1">
              <span className="font-mono text-[10px] text-zinc-500">{DAY_SHORT[dow]}</span>
              {Array.from({ length: 24 }, (_, h) => {
                const cell = cellMap.get(`${dow}|${h}`);
                return (
                  <div
                    key={h}
                    onMouseEnter={() =>
                      setHovered(cell || { dayOfWeek: dow, hour: h, hits: 0, activeSeconds: 0 })
                    }
                    onMouseLeave={() => setHovered(null)}
                    className={`h-4 rounded-[3px] border border-white/[0.04] transition hover:border-white/50 ${intensityClass(
                      cell
                    )}`}
                  />
                );
              })}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function ModuleBreakdownPanel({
  pages,
  isPlatform,
}: {
  pages: AnalyticsPageStat[];
  isPlatform?: boolean;
}) {
  const maxSecs = Math.max(1, ...pages.map((p) => p.activeSeconds));
  const maxViews = Math.max(1, ...pages.map((p) => p.views));

  return (
    <div className="min-w-0 rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-4 sm:p-5">
      <div className="mb-3 flex items-center justify-between">
        <div>
          <h3 className="text-xs font-semibold text-zinc-100">Module &amp; Page Engagement</h3>
          <p className="text-[11px] text-zinc-500">Time spent and views per cockpit section</p>
        </div>
        <Layers className="h-4 w-4 text-zinc-500" />
      </div>

      {pages.length === 0 ? (
        <p className="py-8 text-center text-xs text-zinc-500">No page telemetry recorded yet.</p>
      ) : (
        <div className="space-y-2.5">
          {pages.map((p) => {
            const pct =
              p.activeSeconds > 0
                ? Math.max(4, Math.round((p.activeSeconds / maxSecs) * 100))
                : Math.max(4, Math.round((p.views / maxViews) * 100));
            return (
              <div key={p.page} className="space-y-1">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2">
                    <span className="font-medium text-zinc-200">{p.label}</span>
                    {p.sharePct !== undefined && (
                      <span className="font-mono text-[10px] text-zinc-500">{p.sharePct}%</span>
                    )}
                  </div>
                  <div className="flex items-center gap-3 font-mono text-[11px] text-zinc-400">
                    <span className="text-sky-300">{formatDuration(p.activeSeconds)}</span>
                    <span>{p.views} views</span>
                    {isPlatform && p.uniqueUsers !== undefined && (
                      <span className="text-zinc-500">{p.uniqueUsers}u</span>
                    )}
                  </div>
                </div>
                <div className="h-1.5 overflow-hidden rounded-full bg-white/[0.06]">
                  <div
                    className="h-full rounded-full bg-gradient-to-r from-indigo-400 to-sky-400"
                    style={{ width: `${pct}%` }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function FeatureBreakdownPanel({
  features,
  isPlatform,
}: {
  features: AnalyticsFeatureStat[];
  isPlatform?: boolean;
}) {
  const [cat, setCat] = useState('All');
  const categories = useMemo(
    () => ['All', ...Array.from(new Set(features.map((f) => f.category)))],
    [features]
  );
  const filtered = useMemo(
    () => (cat === 'All' ? features : features.filter((f) => f.category === cat)),
    [features, cat]
  );
  const maxHits = Math.max(1, ...filtered.map((f) => f.hits));

  return (
    <div className="min-w-0 rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-4 sm:p-5">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-xs font-semibold text-zinc-100">Feature &amp; Action Adoption</h3>
          <p className="text-[11px] text-zinc-500">Top actions triggered across DayOS tools</p>
        </div>
        <Zap className="h-4 w-4 text-zinc-500" />
      </div>

      {categories.length > 1 && (
        <div className="mb-3 flex flex-wrap gap-1">
          {categories.map((c) => (
            <button
              key={c}
              type="button"
              onClick={() => setCat(c)}
              className={`rounded-md border px-2 py-0.5 text-[10px] font-medium transition ${
                cat === c
                  ? 'border-white/30 bg-white/10 text-zinc-100'
                  : 'border-white/[0.07] bg-[#111115] text-zinc-400 hover:text-zinc-200'
              }`}
            >
              {c}
            </button>
          ))}
        </div>
      )}

      {filtered.length === 0 ? (
        <p className="py-8 text-center text-xs text-zinc-500">No feature events recorded yet.</p>
      ) : (
        <div className="max-h-72 space-y-2 overflow-y-auto pr-1">
          {filtered.slice(0, 18).map((f) => (
            <div key={f.feature} className="space-y-1">
              <div className="flex items-center justify-between gap-2 text-xs">
                <div className="min-w-0">
                  <span className="truncate font-medium text-zinc-200">{f.label}</span>
                  <span className="ml-2 rounded bg-white/[0.05] px-1.5 py-0.5 font-mono text-[9px] text-zinc-400">
                    {f.category}
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-2 font-mono text-[11px] text-zinc-300">
                  <span>{f.hits}</span>
                  {f.sharePct !== undefined && (
                    <span className="text-[10px] text-zinc-500">({f.sharePct}%)</span>
                  )}
                  {isPlatform && f.uniqueUsers !== undefined && (
                    <span className="text-[10px] text-zinc-500">{f.uniqueUsers}u</span>
                  )}
                </div>
              </div>
              <div className="h-1 overflow-hidden rounded-full bg-white/[0.05]">
                <div
                  className="h-full rounded-full bg-emerald-400/75"
                  style={{ width: `${Math.max(4, Math.round((f.hits / maxHits) * 100))}%` }}
                />
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function CountGroupList({ title, items }: { title: string; items: AnalyticsCountItem[] }) {
  const total = Math.max(1, items.reduce((a, b) => a + b.count, 0));
  return (
    <div className="rounded-lg border border-white/[0.06] bg-[#08080a] p-3">
      <div className="mb-2 text-[11px] font-semibold text-zinc-300">{title}</div>
      {items.length === 0 ? (
        <p className="text-[11px] text-zinc-500">No data</p>
      ) : (
        <div className="space-y-1.5">
          {items.slice(0, 6).map((item) => (
            <div key={item.name} className="flex items-center justify-between gap-2 text-[11px]">
              <span className="truncate capitalize text-zinc-300">{item.name}</span>
              <span className="font-mono text-zinc-400">
                {item.count} ({Math.round((item.count / total) * 100)}%)
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function DeviceEnvironmentPanel({
  devices,
  browsers,
  oses,
  pwaCount,
  webCount,
  viewports,
  timezones,
}: {
  devices: AnalyticsCountItem[];
  browsers: AnalyticsCountItem[];
  oses: AnalyticsCountItem[];
  pwaCount: number;
  webCount: number;
  viewports?: AnalyticsCountItem[];
  timezones?: AnalyticsCountItem[];
}) {
  const totalMode = Math.max(1, pwaCount + webCount);
  return (
    <div className="min-w-0 rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-4 sm:p-5">
      <div className="mb-3 flex items-center justify-between">
        <div>
          <h3 className="text-xs font-semibold text-zinc-100">Devices, Browsers &amp; Environment</h3>
          <p className="text-[11px] text-zinc-500">Client platforms and PWA vs browser sessions</p>
        </div>
        <div className="flex items-center gap-1.5 text-zinc-500">
          <Laptop className="h-3.5 w-3.5" />
          <Smartphone className="h-3.5 w-3.5" />
        </div>
      </div>

      <div className="mb-3 rounded-lg border border-white/[0.06] bg-[#08080a] p-3">
        <div className="mb-1.5 flex items-center justify-between text-[11px]">
          <span className="text-zinc-400">App Mode (PWA vs Browser)</span>
          <span className="font-mono text-zinc-300">
            PWA {pwaCount} · Web {webCount}
          </span>
        </div>
        <div className="flex h-2 overflow-hidden rounded-full bg-white/[0.06]">
          <div
            className="bg-violet-400"
            style={{ width: `${Math.round((pwaCount / totalMode) * 100)}%` }}
          />
          <div
            className="bg-sky-400/75"
            style={{ width: `${Math.round((webCount / totalMode) * 100)}%` }}
          />
        </div>
      </div>

      <div className="grid gap-2.5 sm:grid-cols-3">
        <CountGroupList title="Device Type" items={devices} />
        <CountGroupList title="Browser" items={browsers} />
        <CountGroupList title="Operating System" items={oses} />
      </div>

      {((viewports && viewports.length > 0) || (timezones && timezones.length > 0)) && (
        <div className="mt-2.5 grid gap-2.5 sm:grid-cols-2">
          {viewports && <CountGroupList title="Viewports" items={viewports} />}
          {timezones && <CountGroupList title="Timezones" items={timezones} />}
        </div>
      )}
    </div>
  );
}

function EndpointHealthPanel({ endpoints }: { endpoints: AnalyticsEndpointStat[] }) {
  return (
    <div className="min-w-0 rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-4 sm:p-5">
      <div className="mb-3 flex items-center justify-between">
        <div>
          <h3 className="text-xs font-semibold text-zinc-100">API Endpoint Health &amp; Latency</h3>
          <p className="text-[11px] text-zinc-500">Request volume, error counts, and avg response time</p>
        </div>
        <Server className="h-4 w-4 text-zinc-500" />
      </div>

      {endpoints.length === 0 ? (
        <p className="py-8 text-center text-xs text-zinc-500">No API telemetry recorded yet.</p>
      ) : (
        <div data-no-swipe="true" className="max-h-72 overflow-auto rounded-lg border border-white/[0.06] bg-[#08080a]">
          <table className="w-full text-left text-[11px]">
            <thead className="border-b border-white/[0.06] bg-[#0b0b0e] font-mono text-[10px] text-zinc-500">
              <tr>
                <th className="px-3 py-2">Endpoint</th>
                <th className="px-2 py-2 text-right">Hits</th>
                <th className="px-2 py-2 text-right">Latency</th>
                <th className="px-3 py-2 text-right">Errors</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.04]">
              {endpoints.map((ep) => (
                <tr key={ep.endpoint} className="hover:bg-white/[0.02]">
                  <td className="max-w-[230px] truncate px-3 py-1.5 font-mono text-zinc-300">
                    {ep.endpoint}
                  </td>
                  <td className="px-2 py-1.5 text-right font-mono text-zinc-300">{ep.hits}</td>
                  <td className="px-2 py-1.5 text-right font-mono text-zinc-400">
                    {ep.avgLatencyMs}ms
                  </td>
                  <td
                    className={`px-3 py-1.5 text-right font-mono ${
                      ep.errors > 0 ? 'text-rose-400' : 'text-zinc-500'
                    }`}
                  >
                    {ep.errors}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// ---------------- PLATFORM OVERVIEW ----------------
export function PlatformAnalyticsPanel({
  data,
  loading,
  onSelectUser,
  onImpersonateUser,
}: {
  data: PlatformAnalyticsResponse | null;
  loading: boolean;
  onSelectUser: (userId: number) => void;
  onImpersonateUser: (userId: number) => void;
}) {
  const [search, setSearch] = useState('');
  const [sortBy, setSortBy] = useState<'score' | 'active' | 'sessions' | 'api' | 'storage'>('score');

  const filteredUsers = useMemo(() => {
    if (!data) return [];
    const q = search.trim().toLowerCase();
    const list = q
      ? data.users.filter(
          (u) =>
            u.displayName.toLowerCase().includes(q) ||
            u.username.toLowerCase().includes(q) ||
            u.status.toLowerCase().includes(q)
        )
      : [...data.users];

    list.sort((a, b) => {
      if (sortBy === 'active') return b.activeSeconds - a.activeSeconds;
      if (sortBy === 'sessions') return b.sessionsCount - a.sessionsCount;
      if (sortBy === 'api') return b.apiRequests - a.apiRequests;
      if (sortBy === 'storage') return b.footprint.storageBytes - a.footprint.storageBytes;
      return b.engagementScore - a.engagementScore || b.activeSeconds - a.activeSeconds;
    });
    return list;
  }, [data, search, sortBy]);

  if (loading && !data) {
    return (
      <div className="rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-12 text-center text-xs text-zinc-500">
        Loading platform analytics...
      </div>
    );
  }
  if (!data) return null;

  const { kpis } = data;

  return (
    <div className="space-y-5">
      {/* KPI Cards */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
        <div className="rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-4">
          <div className="flex items-center justify-between text-[11px] text-zinc-500">
            <span>Live &amp; Active</span>
            <span className="inline-flex items-center gap-1 text-emerald-400">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 animate-pulse" />
              {kpis.onlineNow} online
            </span>
          </div>
          <div className="mt-1 font-mono text-xl font-semibold text-zinc-100">
            {kpis.dauToday}{' '}
            <span className="text-xs font-normal text-zinc-500">DAU · {kpis.wau7d}w / {kpis.mau30d}m</span>
          </div>
        </div>

        <div className="rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-4">
          <div className="flex items-center justify-between text-[11px] text-zinc-500">
            <span>Total Active Time</span>
            <Clock className="h-3.5 w-3.5 text-sky-400" />
          </div>
          <div className="mt-1 font-mono text-xl font-semibold text-sky-300">
            {formatDuration(kpis.totalActiveSeconds)}
          </div>
          <div className="mt-0.5 font-mono text-[10px] text-zinc-500">
            Avg {formatDuration(kpis.avgActiveSecondsPerActiveUser)} / active user
          </div>
        </div>

        <div className="rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-4">
          <div className="flex items-center justify-between text-[11px] text-zinc-500">
            <span>Sessions</span>
            <Timer className="h-3.5 w-3.5 text-indigo-400" />
          </div>
          <div className="mt-1 font-mono text-xl font-semibold text-zinc-100">
            {kpis.totalSessions}
          </div>
          <div className="mt-0.5 font-mono text-[10px] text-zinc-500">
            Avg {formatDuration(kpis.avgSessionDurationSeconds)} / session
          </div>
        </div>

        <div className="rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-4">
          <div className="flex items-center justify-between text-[11px] text-zinc-500">
            <span>Page Views</span>
            <MousePointerClick className="h-3.5 w-3.5 text-violet-400" />
          </div>
          <div className="mt-1 font-mono text-xl font-semibold text-zinc-100">
            {kpis.totalPageViews.toLocaleString()}
          </div>
          <div className="mt-0.5 font-mono text-[10px] text-zinc-500">
            {kpis.activeUsersInRange} active accounts
          </div>
        </div>

        <div className="rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-4">
          <div className="flex items-center justify-between text-[11px] text-zinc-500">
            <span>API &amp; Mutations</span>
            <Activity className="h-3.5 w-3.5 text-emerald-400" />
          </div>
          <div className="mt-1 font-mono text-xl font-semibold text-zinc-100">
            {kpis.totalApiRequests.toLocaleString()}
          </div>
          <div className="mt-0.5 font-mono text-[10px] text-zinc-500">
            {kpis.totalMutations} writes · {kpis.avgApiLatencyMs}ms avg
          </div>
        </div>

        <div className="rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-4">
          <div className="flex items-center justify-between text-[11px] text-zinc-500">
            <span>Errors &amp; Storage</span>
            <HardDrive className="h-3.5 w-3.5 text-amber-300" />
          </div>
          <div className="mt-1 font-mono text-xl font-semibold text-zinc-100">
            {formatBytes(kpis.totalStorageBytes)}
          </div>
          <div className="mt-0.5 font-mono text-[10px] text-zinc-500">
            <span className={kpis.errorRatePct > 3 ? 'text-rose-400' : ''}>
              {kpis.totalErrors} errors ({kpis.errorRatePct}%)
            </span>
          </div>
        </div>
      </div>

      {/* Charts */}
      <div className="grid gap-4 lg:grid-cols-2">
        <DailyActivityChart points={data.dailyTrend} isPlatform />
        <ActivityHeatmap cells={data.hourlyHeatmap} />
      </div>

      {/* User Leaderboard / Usage Comparison */}
      <div className="rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-4 sm:p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="flex items-center gap-2 text-xs font-semibold text-zinc-100">
              <Users className="h-4 w-4 text-sky-400" />
              Per-User Usage Breakdown ({filteredUsers.length})
            </h3>
            <p className="text-[11px] text-zinc-500">
              Click Analytics for deep-dive metrics or Access Profile to inspect anonymously
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
              <input
                type="text"
                placeholder="Filter users..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="rounded-lg border border-white/[0.09] bg-[#111115] py-1.5 pl-8 pr-3 text-xs text-zinc-100 placeholder-zinc-500 outline-none focus:border-white/25"
              />
            </div>
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as typeof sortBy)}
              className="rounded-lg border border-white/[0.09] bg-[#111115] px-2.5 py-1.5 text-xs text-zinc-200 outline-none"
            >
              <option value="score">Sort: Engagement</option>
              <option value="active">Sort: Active Time</option>
              <option value="sessions">Sort: Sessions</option>
              <option value="api">Sort: API Hits</option>
              <option value="storage">Sort: Storage</option>
            </select>
            <button
              type="button"
              onClick={() =>
                downloadJson(`dayos-platform-analytics-${data.rangeDays}d.json`, data)
              }
              className="inline-flex items-center gap-1 rounded-lg border border-white/[0.09] bg-[#111115] px-2.5 py-1.5 text-xs text-zinc-300 hover:border-white/25"
            >
              <Download className="h-3.5 w-3.5" />
              Export
            </button>
          </div>
        </div>

        <div data-no-swipe="true" className="overflow-x-auto rounded-lg border border-white/[0.07] bg-[#08080a]">
          <table className="w-full min-w-[820px] text-left text-xs">
            <thead className="border-b border-white/[0.07] bg-[#0b0b0e] font-mono text-[10px] text-zinc-500">
              <tr>
                <th className="px-3 py-2.5">User</th>
                <th className="px-2 py-2.5">Engagement</th>
                <th className="px-2 py-2.5">Active ({data.rangeDays}d)</th>
                <th className="px-2 py-2.5">Sessions</th>
                <th className="px-2 py-2.5">Views / API</th>
                <th className="px-2 py-2.5">Streak</th>
                <th className="px-2 py-2.5">Top Page &amp; Device</th>
                <th className="px-2 py-2.5">Data Footprint</th>
                <th className="px-3 py-2.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.05]">
              {filteredUsers.map((u: PlatformAnalyticsUserRow) => (
                <tr key={u.id} className="hover:bg-white/[0.02]">
                  <td className="px-3 py-2.5">
                    <div className="flex items-center gap-2">
                      <span
                        title={u.onlineNow ? 'Online now' : `Last active ${formatRelativeTime(u.lastActiveAt)}`}
                        className={`h-2 w-2 shrink-0 rounded-full ${
                          u.onlineNow ? 'bg-emerald-400 animate-pulse' : 'bg-zinc-600'
                        }`}
                      />
                      <div>
                        <div className="flex items-center gap-1.5">
                          <span className="font-semibold text-zinc-100">{u.displayName}</span>
                          {u.role === 'admin' && (
                            <span className="rounded bg-indigo-500/20 px-1 py-0.5 font-mono text-[9px] text-indigo-300">
                              ADMIN
                            </span>
                          )}
                        </div>
                        <div className="font-mono text-[10px] text-zinc-500">
                          @{u.username} · {u.onlineNow ? 'Online' : formatRelativeTime(u.lastActiveAt)}
                        </div>
                      </div>
                    </div>
                  </td>
                  <td className="px-2 py-2.5">
                    <div className="flex items-center gap-2">
                      <ProgressRing
                        percentage={u.engagementScore}
                        size={34}
                        strokeWidth={3}
                        color={scoreColor(u.engagementScore)}
                        label={String(u.engagementScore)}
                      />
                      <span className="font-mono text-[10px] text-zinc-400">
                        {u.activeDays}/{data.rangeDays}d
                      </span>
                    </div>
                  </td>
                  <td className="px-2 py-2.5 font-mono">
                    <div className="font-semibold text-sky-300">{formatDuration(u.activeSeconds)}</div>
                    <div className="text-[10px] text-zinc-500">
                      Life: {formatDuration(u.lifetimeActiveSeconds)}
                    </div>
                  </td>
                  <td className="px-2 py-2.5 font-mono">
                    <div className="text-zinc-200">{u.sessionsCount}</div>
                    <div className="text-[10px] text-zinc-500">
                      Avg {formatDuration(u.avgSessionSeconds)}
                    </div>
                  </td>
                  <td className="px-2 py-2.5 font-mono">
                    <div className="text-zinc-200">
                      {u.pageViews}v · {u.apiRequests}r
                    </div>
                    <div className="text-[10px] text-zinc-500">
                      {u.mutationsCount} writes
                      {u.errorsCount > 0 ? (
                        <span className="text-rose-400"> · {u.errorsCount} err</span>
                      ) : (
                        ''
                      )}
                    </div>
                  </td>
                  <td className="px-2 py-2.5 font-mono">
                    <div className="inline-flex items-center gap-1 text-amber-300">
                      <Flame className="h-3 w-3" />
                      {u.currentStreak}d
                    </div>
                    <div className="text-[10px] text-zinc-500">Best {u.longestStreak}d</div>
                  </td>
                  <td className="px-2 py-2.5 font-mono text-[10px]">
                    <div className="capitalize text-zinc-200">{u.topPage || '—'}</div>
                    <div className="capitalize text-zinc-500">
                      {u.primaryDevice || '—'}
                      {u.primaryBrowser ? ` · ${u.primaryBrowser}` : ''}
                    </div>
                  </td>
                  <td className="px-2 py-2.5 font-mono text-[10px] text-zinc-400">
                    <div>
                      {u.footprint.subjects} sub · {u.footprint.attendanceLogs} att ·{' '}
                      {u.footprint.todos} todo
                    </div>
                    <div>
                      {u.footprint.filesCount} files ({formatBytes(u.footprint.storageBytes)})
                      {u.footprint.classroomConnected ? ' · GCR' : ''}
                    </div>
                  </td>
                  <td className="px-3 py-2.5 text-right">
                    <div className="inline-flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => onSelectUser(u.id)}
                        className="inline-flex items-center gap-1 rounded-md border border-white/[0.1] bg-[#111115] px-2 py-1 text-[11px] font-medium text-zinc-200 hover:border-sky-400/40 hover:text-sky-300"
                      >
                        <BarChart3 className="h-3 w-3" />
                        Analytics
                      </button>
                      <button
                        type="button"
                        onClick={() => onImpersonateUser(u.id)}
                        className="inline-flex items-center gap-1 rounded-md border border-amber-500/30 bg-amber-500/10 px-2 py-1 text-[11px] font-medium text-amber-200 hover:bg-amber-500/20"
                      >
                        <EyeOff className="h-3 w-3" />
                        Access
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Breakdown Grids */}
      <div className="grid gap-4 lg:grid-cols-2">
        <ModuleBreakdownPanel pages={data.topPages} isPlatform />
        <FeatureBreakdownPanel features={data.topFeatures} isPlatform />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <DeviceEnvironmentPanel
          devices={data.deviceBreakdown.devices}
          browsers={data.deviceBreakdown.browsers}
          oses={data.deviceBreakdown.oses}
          pwaCount={data.deviceBreakdown.pwaCount}
          webCount={data.deviceBreakdown.webCount}
        />
        <EndpointHealthPanel endpoints={data.topEndpoints} />
      </div>
    </div>
  );
}

// ---------------- DETAILED PER-USER ANALYTICS ----------------
export function UserDetailedAnalyticsPanel({
  data,
  loading,
  allUsers,
  selectedUserId,
  currentAdminId,
  onSelectUser,
  onImpersonateUser,
}: {
  data: UserDetailedAnalyticsResponse | null;
  loading: boolean;
  allUsers: { id: number; username: string; display_name: string; role: string }[];
  selectedUserId: number;
  currentAdminId: number;
  onSelectUser: (userId: number) => void;
  onImpersonateUser: (userId: number) => void;
}) {
  const [eventFilter, setEventFilter] = useState<'all' | 'page_view' | 'actions' | 'errors' | 'auth'>('all');
  const [eventQuery, setEventQuery] = useState('');

  const filteredEvents = useMemo(() => {
    if (!data) return [];
    return data.recentEvents.filter((ev) => {
      if (eventFilter === 'page_view' && ev.eventType !== 'page_view') return false;
      if (
        eventFilter === 'actions' &&
        ev.eventType !== 'api_mutation' &&
        ev.eventType !== 'api_action' &&
        ev.eventType !== 'ui_action'
      ) {
        return false;
      }
      if (eventFilter === 'errors' && ev.eventType !== 'api_error') return false;
      if (eventFilter === 'auth' && ev.eventType !== 'auth' && ev.eventType !== 'webhook') return false;
      if (eventQuery.trim()) {
        const q = eventQuery.trim().toLowerCase();
        return (
          ev.actionLabel.toLowerCase().includes(q) ||
          ev.route.toLowerCase().includes(q) ||
          ev.pageLabel.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [data, eventFilter, eventQuery]);

  if (loading && !data) {
    return (
      <div className="rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-12 text-center text-xs text-zinc-500">
        Loading detailed user analytics...
      </div>
    );
  }

  if (!data) {
    return (
      <div className="rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-10 text-center text-xs text-zinc-500">
        Select a user account to inspect detailed analytics.
      </div>
    );
  }

  const { user, summary, workspaceFootprint: fp } = data;
  const isSelf = user.id === currentAdminId;

  return (
    <div className="space-y-5">
      {/* User Header + Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-4 sm:p-5">
        <div className="flex flex-wrap items-center gap-3.5">
          <ProgressRing
            percentage={summary.engagementScore}
            size={56}
            strokeWidth={4.5}
            color={scoreColor(summary.engagementScore)}
            label={String(summary.engagementScore)}
          />
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-semibold text-zinc-100">{user.displayName}</h2>
              <span className="font-mono text-xs text-zinc-400">@{user.username}</span>
              <span className="rounded border border-white/[0.09] bg-[#111115] px-1.5 py-0.5 font-mono text-[10px] uppercase text-zinc-300">
                {user.role} · {user.status}
              </span>
              {user.onlineNow ? (
                <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/35 bg-emerald-500/15 px-2 py-0.5 font-mono text-[10px] font-semibold text-emerald-300">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 animate-pulse" />
                  Online Now
                </span>
              ) : (
                <span className="font-mono text-[10px] text-zinc-500">
                  Last active {formatRelativeTime(user.lastActiveAt)}
                </span>
              )}
            </div>
            <div className="mt-1 flex flex-wrap gap-3 font-mono text-[10px] text-zinc-500">
              <span>Joined {new Date(user.createdAt).toLocaleDateString('en-IN')}</span>
              {user.lastLoginAt && (
                <span>Last login {new Date(user.lastLoginAt).toLocaleString('en-IN')}</span>
              )}
              <span>Peak hour: {formatHourLabel(summary.peakHour)}</span>
              <span>
                Peak day: {summary.peakWeekday !== null ? DAY_SHORT[summary.peakWeekday] : '—'}
              </span>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Select user for analytics"
            value={selectedUserId}
            onChange={(e) => onSelectUser(Number(e.target.value))}
            className="rounded-lg border border-white/[0.1] bg-[#111115] px-2.5 py-1.5 text-xs text-zinc-200 outline-none"
          >
            {allUsers.map((u) => (
              <option key={u.id} value={u.id}>
                {u.display_name} (@{u.username})
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={() =>
              downloadJson(`dayos-user-${user.username}-analytics-${data.rangeDays}d.json`, data)
            }
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.1] bg-[#111115] px-3 py-1.5 text-xs font-medium text-zinc-200 hover:border-white/25"
          >
            <Download className="h-3.5 w-3.5" />
            Export JSON
          </button>

          {!isSelf && (
            <button
              type="button"
              onClick={() => onImpersonateUser(user.id)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400/35 bg-amber-400/15 px-3 py-1.5 text-xs font-semibold text-amber-200 hover:bg-amber-400/25"
            >
              <EyeOff className="h-3.5 w-3.5" />
              Access Profile Anonymously
            </button>
          )}
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-4">
          <div className="flex items-center justify-between text-[11px] text-zinc-500">
            <span>Active Time ({data.rangeDays}d)</span>
            <Clock className="h-3.5 w-3.5 text-sky-400" />
          </div>
          <div className="mt-1 font-mono text-xl font-semibold text-sky-300">
            {formatDuration(summary.activeSeconds)}
          </div>
          <div className="mt-1 font-mono text-[10px] text-zinc-500">
            Lifetime: {formatDuration(summary.lifetimeActiveSeconds)} · Idle:{' '}
            {formatDuration(summary.idleSeconds)}
          </div>
        </div>

        <div className="rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-4">
          <div className="flex items-center justify-between text-[11px] text-zinc-500">
            <span>Sessions &amp; Depth</span>
            <Timer className="h-3.5 w-3.5 text-indigo-400" />
          </div>
          <div className="mt-1 font-mono text-xl font-semibold text-zinc-100">
            {summary.sessionsCount}{' '}
            <span className="text-xs font-normal text-zinc-500">
              (Avg {formatDuration(summary.avgSessionSeconds)})
            </span>
          </div>
          <div className="mt-1 font-mono text-[10px] text-zinc-500">
            Longest: {formatDuration(summary.longestSessionSeconds)} · Lifetime:{' '}
            {summary.lifetimeSessions}
          </div>
        </div>

        <div className="rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-4">
          <div className="flex items-center justify-between text-[11px] text-zinc-500">
            <span>Consistency &amp; Streak</span>
            <Flame className="h-3.5 w-3.5 text-amber-300" />
          </div>
          <div className="mt-1 font-mono text-xl font-semibold text-amber-300">
            {summary.currentStreak}d streak
          </div>
          <div className="mt-1 font-mono text-[10px] text-zinc-500">
            Best: {summary.longestStreak}d · Active {summary.activeDaysInRange}/{data.rangeDays}d (
            {summary.activeRatioPct}%)
          </div>
        </div>

        <div className="rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-4">
          <div className="flex items-center justify-between text-[11px] text-zinc-500">
            <span>Views, API &amp; Latency</span>
            <Activity className="h-3.5 w-3.5 text-emerald-400" />
          </div>
          <div className="mt-1 font-mono text-xl font-semibold text-zinc-100">
            {summary.pageViews}v · {summary.apiRequests}r
          </div>
          <div className="mt-1 font-mono text-[10px] text-zinc-500">
            {summary.mutationsCount} writes · {summary.avgApiLatencyMs}ms ·{' '}
            <span className={summary.errorsCount > 0 ? 'text-rose-400' : ''}>
              {summary.errorsCount} err ({summary.errorRatePct}%)
            </span>
          </div>
        </div>
      </div>

      {/* Charts */}
      <div className="grid gap-4 lg:grid-cols-2">
        <DailyActivityChart points={data.dailyActivity} />
        <ActivityHeatmap cells={data.hourlyHeatmap} />
      </div>

      {/* Workspace Data Footprint */}
      <div className="rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-4 sm:p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-xs font-semibold text-zinc-100">Workspace Data Footprint</h3>
            <p className="text-[11px] text-zinc-500">
              Live snapshot of stored academic, productivity, and file data in this user&apos;s profile
            </p>
          </div>
          <span className="font-mono text-[11px] text-zinc-400">
            Sem {fp.activeSemester}/{fp.totalSemesters}
            {fp.cgpa !== null ? ` · CGPA ${fp.cgpa}` : ''}
          </span>
        </div>

        <div className="grid gap-2.5 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-5">
          <div className="rounded-lg border border-white/[0.06] bg-[#08080a] p-3">
            <div className="text-[10px] text-zinc-500">Classes &amp; Attendance</div>
            <div className="mt-1 font-mono text-sm font-semibold text-zinc-100">
              {fp.attendance.overallPct}% overall
            </div>
            <div className="mt-0.5 font-mono text-[10px] text-zinc-500">
              {fp.subjectsCount} subjects · {fp.timetableSlotsCount} slots · {fp.attendance.attended}A/
              {fp.attendance.missed}M
            </div>
          </div>

          <div className="rounded-lg border border-white/[0.06] bg-[#08080a] p-3">
            <div className="text-[10px] text-zinc-500">Assignments</div>
            <div className="mt-1 font-mono text-sm font-semibold text-zinc-100">
              {fp.assignments.total} total
            </div>
            <div className="mt-0.5 font-mono text-[10px] text-zinc-500">
              {fp.assignments.pending} pending · {fp.assignments.submitted + fp.assignments.graded} done
            </div>
          </div>

          <div className="rounded-lg border border-white/[0.06] bg-[#08080a] p-3">
            <div className="text-[10px] text-zinc-500">Files &amp; Storage</div>
            <div className="mt-1 font-mono text-sm font-semibold text-zinc-100">
              {formatBytes(fp.files.totalBytes)}
            </div>
            <div className="mt-0.5 font-mono text-[10px] text-zinc-500">
              {fp.files.count} files · {fp.files.foldersCount} folders
            </div>
          </div>

          <div className="rounded-lg border border-white/[0.06] bg-[#08080a] p-3">
            <div className="text-[10px] text-zinc-500">To-Dos, Habits &amp; Goals</div>
            <div className="mt-1 font-mono text-sm font-semibold text-zinc-100">
              {fp.todos.completed}/{fp.todos.total} tasks
            </div>
            <div className="mt-0.5 font-mono text-[10px] text-zinc-500">
              {fp.habits.count} habits ({fp.habits.totalLogs} logs) · {fp.goals.completed}/{fp.goals.total} goals
            </div>
          </div>

          <div className="rounded-lg border border-white/[0.06] bg-[#08080a] p-3">
            <div className="text-[10px] text-zinc-500">Expenses, Sleep &amp; Classroom</div>
            <div className="mt-1 font-mono text-sm font-semibold text-zinc-100">
              {formatINR(fp.transactions.totalExpense, fp.currencySymbol)} spent
            </div>
            <div className="mt-0.5 font-mono text-[10px] text-zinc-500">
              {fp.sleep.logsCount} sleep ({(fp.sleep.avgDurationMins / 60).toFixed(1)}h) ·{' '}
              {fp.classroom.connected ? 'Classroom linked' : 'No Classroom'}
            </div>
          </div>
        </div>
      </div>

      {/* Modules + Features */}
      <div className="grid gap-4 lg:grid-cols-2">
        <ModuleBreakdownPanel pages={data.pageBreakdown} />
        <FeatureBreakdownPanel features={data.featureBreakdown} />
      </div>

      {/* Devices + Endpoints */}
      <div className="grid gap-4 lg:grid-cols-2">
        <DeviceEnvironmentPanel
          devices={data.deviceBreakdown.devices}
          browsers={data.deviceBreakdown.browsers}
          oses={data.deviceBreakdown.oses}
          pwaCount={data.deviceBreakdown.pwaSessions}
          webCount={data.deviceBreakdown.webSessions}
          viewports={data.deviceBreakdown.viewports}
          timezones={data.deviceBreakdown.timezones}
        />
        <EndpointHealthPanel endpoints={data.endpointBreakdown} />
      </div>

      {/* Recent Sessions */}
      <div className="rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-4 sm:p-5">
        <div className="mb-3 flex items-center justify-between">
          <div>
            <h3 className="text-xs font-semibold text-zinc-100">
              Recent Sessions ({data.recentSessions.length})
            </h3>
            <p className="text-[11px] text-zinc-500">
              Session start/end, active engagement time, device fingerprint, and IP address
            </p>
          </div>
          <Globe className="h-4 w-4 text-zinc-500" />
        </div>

        {data.recentSessions.length === 0 ? (
          <p className="py-6 text-center text-xs text-zinc-500">No sessions tracked yet.</p>
        ) : (
          <div data-no-swipe="true" className="max-h-80 overflow-auto rounded-lg border border-white/[0.07] bg-[#08080a]">
            <table className="w-full min-w-[760px] text-left text-[11px]">
              <thead className="border-b border-white/[0.07] bg-[#0b0b0e] font-mono text-[10px] text-zinc-500">
                <tr>
                  <th className="px-3 py-2">Started</th>
                  <th className="px-2 py-2">Last Seen</th>
                  <th className="px-2 py-2">Active Time</th>
                  <th className="px-2 py-2">Navigation</th>
                  <th className="px-2 py-2">Activity</th>
                  <th className="px-2 py-2">Device &amp; Browser</th>
                  <th className="px-3 py-2">IP / Viewport</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.04]">
                {data.recentSessions.map((s) => (
                  <tr key={s.id} className="hover:bg-white/[0.02]">
                    <td className="px-3 py-2 font-mono text-zinc-300">
                      {new Date(s.startedAt).toLocaleString('en-IN')}
                    </td>
                    <td className="px-2 py-2 font-mono text-zinc-400">
                      {formatRelativeTime(s.lastSeenAt)}
                    </td>
                    <td className="px-2 py-2 font-mono font-semibold text-sky-300">
                      {formatDuration(s.activeSeconds)}
                    </td>
                    <td className="px-2 py-2 font-mono text-zinc-300">
                      {s.entryPage || '—'} → {s.lastPage || '—'}
                    </td>
                    <td className="px-2 py-2 font-mono text-zinc-400">
                      {s.pageViews}v · {s.actionsCount}a · {s.apiRequestsCount}r
                    </td>
                    <td className="px-2 py-2 text-zinc-300">
                      <span className="capitalize">{s.deviceType}</span> · {s.osName || '?'} ·{' '}
                      {s.browserName || '?'}
                      {s.isPwa && (
                        <span className="ml-1.5 rounded bg-violet-500/20 px-1 py-0.5 font-mono text-[9px] text-violet-300">
                          PWA
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2 font-mono text-[10px] text-zinc-500">
                      {s.ipAddress || '—'} {s.viewport ? `(${s.viewport})` : ''}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Activity Timeline */}
      <div className="rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-4 sm:p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-xs font-semibold text-zinc-100">
              Chronological Activity Stream ({filteredEvents.length})
            </h3>
            <p className="text-[11px] text-zinc-500">
              Recent page views, feature actions, mutations, logins, and API errors
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              placeholder="Search action or route..."
              value={eventQuery}
              onChange={(e) => setEventQuery(e.target.value)}
              className="rounded-lg border border-white/[0.09] bg-[#111115] px-2.5 py-1 text-xs text-zinc-100 placeholder-zinc-500 outline-none focus:border-white/25"
            />
            <div className="flex flex-wrap gap-1 rounded-lg border border-white/[0.08] bg-[#111115] p-0.5 text-[10px]">
              {(
                [
                  ['all', 'All'],
                  ['page_view', 'Pages'],
                  ['actions', 'Actions'],
                  ['auth', 'Auth/Hook'],
                  ['errors', 'Errors'],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setEventFilter(key)}
                  className={`rounded px-2 py-1 font-medium transition ${
                    eventFilter === key ? 'bg-zinc-100 text-zinc-950' : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {filteredEvents.length === 0 ? (
          <p className="py-6 text-center text-xs text-zinc-500">No matching events in this stream.</p>
        ) : (
          <div className="max-h-96 divide-y divide-white/[0.05] overflow-y-auto rounded-lg border border-white/[0.07] bg-[#08080a]">
            {filteredEvents.map((ev) => {
              const isErr = ev.eventType === 'api_error';
              const isPage = ev.eventType === 'page_view';
              return (
                <div
                  key={ev.id}
                  className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-[11px] hover:bg-white/[0.02]"
                >
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <span
                      className={`rounded border px-1.5 py-0.5 font-mono text-[9px] uppercase ${
                        isErr
                          ? 'border-rose-500/30 bg-rose-500/15 text-rose-300'
                          : isPage
                          ? 'border-sky-500/30 bg-sky-500/10 text-sky-300'
                          : ev.eventType === 'auth' || ev.eventType === 'webhook'
                          ? 'border-amber-500/30 bg-amber-500/10 text-amber-300'
                          : 'border-emerald-500/25 bg-emerald-500/10 text-emerald-300'
                      }`}
                    >
                      {ev.eventType.replace('_', ' ')}
                    </span>
                    <span className="truncate font-medium text-zinc-200">
                      {isPage ? `Visited ${ev.pageLabel || ev.page}` : ev.actionLabel || ev.action}
                    </span>
                    {ev.route && (
                      <span className="truncate font-mono text-[10px] text-zinc-500">
                        {ev.method} {ev.route}
                      </span>
                    )}
                    {isErr && <AlertTriangle className="h-3 w-3 text-rose-400" />}
                  </div>
                  <div className="flex shrink-0 items-center gap-2.5 font-mono text-[10px] text-zinc-500">
                    {ev.statusCode !== null && (
                      <span className={ev.statusCode >= 400 ? 'text-rose-400' : 'text-zinc-400'}>
                        HTTP {ev.statusCode}
                      </span>
                    )}
                    {ev.latencyMs !== null && ev.latencyMs > 0 && <span>{ev.latencyMs}ms</span>}
                    <span>{new Date(ev.createdAt).toLocaleString('en-IN')}</span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
