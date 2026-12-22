import React, { useCallback, useEffect, useState } from 'react';
import {
  Moon,
  Sun,
  Plus,
  Trash2,
  Edit3,
  Copy,
  Check,
  RefreshCw,
  Smartphone,
  AlertTriangle,
  Zap,
} from 'lucide-react';
import { api } from '../lib/api';
import { Modal } from './Modal';
import type { SleepLog, SleepSummaryResponse } from '../types';

interface SleepPageProps {
  semesterId: number;
  refreshSignal: number;
  onDataChanged: () => void;
}

function fmtTime(iso: string): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleTimeString('en-IN', {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });
}

function fmtMinsClock(minsFromMidnight: number | null): string {
  if (minsFromMidnight === null) return '—';
  const h = Math.floor(minsFromMidnight / 60) % 24;
  const m = minsFromMidnight % 60;
  const suffix = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 || 12;
  return `${h12}:${String(m).padStart(2, '0')} ${suffix}`;
}

function fmtDuration(mins: number): string {
  const h = Math.floor(Math.abs(mins) / 60);
  const m = Math.abs(mins) % 60;
  return `${h}h ${String(m).padStart(2, '0')}m`;
}

function toDatetimeLocalValue(iso: string): string {
  const dt = iso ? new Date(iso) : new Date();
  const y = dt.getFullYear();
  const mo = String(dt.getMonth() + 1).padStart(2, '0');
  const d = String(dt.getDate()).padStart(2, '0');
  const h = String(dt.getHours()).padStart(2, '0');
  const mi = String(dt.getMinutes()).padStart(2, '0');
  return `${y}-${mo}-${d}T${h}:${mi}`;
}

export function SleepPage({ semesterId, refreshSignal, onDataChanged }: SleepPageProps) {
  const [data, setData] = useState<SleepSummaryResponse | null>(null);
  const [showGuide, setShowGuide] = useState(false);
  const [copiedKey, setCopiedKey] = useState('');
  const [testResult, setTestResult] = useState('');

  // Manual Add / Edit Modal
  const [showModal, setShowModal] = useState(false);
  const [editing, setEditing] = useState<SleepLog | null>(null);
  const [form, setForm] = useState({
    sleepAt: '',
    wakeAt: '',
    quality: '',
    notes: '',
  });

  const load = useCallback(async () => {
    const res = await api.get<SleepSummaryResponse>(`/api/sleep?semesterId=${semesterId}`);
    setData(res);
  }, [semesterId]);

  useEffect(() => {
    load();
  }, [load, refreshSignal]);

  async function toggleSleep() {
    await api.post('/api/sleep/toggle');
    await load();
    onDataChanged();
  }

  function openAddModal() {
    const now = new Date();
    const lastNight = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 23, 45);
    const thisMorning = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 7, 15);
    setEditing(null);
    setForm({
      sleepAt: toDatetimeLocalValue(lastNight.toISOString()),
      wakeAt: toDatetimeLocalValue(thisMorning.toISOString()),
      quality: '4',
      notes: '',
    });
    setShowModal(true);
  }

  function openEditModal(log: SleepLog) {
    setEditing(log);
    setForm({
      sleepAt: toDatetimeLocalValue(log.sleep_at),
      wakeAt: log.wake_at ? toDatetimeLocalValue(log.wake_at) : '',
      quality: log.quality ? String(log.quality) : '',
      notes: log.notes || '',
    });
    setShowModal(true);
  }

  async function saveManual(e: React.FormEvent) {
    e.preventDefault();
    const payload = {
      sleepAt: new Date(form.sleepAt).toISOString(),
      wakeAt: form.wakeAt ? new Date(form.wakeAt).toISOString() : '',
      quality: form.quality ? Number(form.quality) : null,
      notes: form.notes,
    };
    if (editing) {
      await api.patch(`/api/sleep/${editing.id}`, payload);
    } else {
      await api.post('/api/sleep', payload);
    }
    setShowModal(false);
    await load();
    onDataChanged();
  }

  async function deleteLog(id: number) {
    await api.del(`/api/sleep/${id}`);
    await load();
    onDataChanged();
  }

  async function regenerateToken() {
    await api.post('/api/sleep/regenerate-token');
    await load();
  }

  async function copyText(key: string, value: string) {
    await navigator.clipboard.writeText(value);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(''), 1500);
  }

  async function testWebhook(event: 'sleep_ping' | 'wake') {
    if (!data) return;
    setTestResult('');
    const res = await api.post<{ action: string }>('/api/sleep/webhook', {
      token: data.webhookToken,
      event,
      source: 'nothing-2a-test',
    });
    setTestResult(`Webhook test (${event}): ${res.action}`);
    await load();
    onDataChanged();
  }

  if (!data) {
    return <div className="py-10 text-center font-mono text-xs text-zinc-500">Loading sleep tracker...</div>;
  }

  const webhookUrl = `${window.location.origin}/api/sleep/webhook`;
  const nightJson = JSON.stringify({ event: 'sleep_ping', token: data.webhookToken, source: 'nothing-2a' });
  const wakeJson = JSON.stringify({ event: 'wake', token: data.webhookToken, source: 'nothing-2a' });

  const completed14 = data.logs.filter((l) => l.wake_at && l.duration_mins > 0).slice(0, 14).reverse();
  const maxChartMins = Math.max(data.targetHours * 60 + 60, ...completed14.map((l) => l.duration_mins), 540);
  const targetLinePct = Math.round(((data.targetHours * 60) / maxChartMins) * 100);

  const activeElapsedMins = data.activeSession
    ? Math.max(0, Math.round((Date.now() - new Date(data.activeSession.sleep_at).getTime()) / 60000))
    : 0;

  return (
    <div className="space-y-5">
      {/* Live Status & 1-Tap Control */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-5">
        <div className="flex items-center gap-3.5">
          <div
            className={`flex h-11 w-11 items-center justify-center rounded-xl border ${
              data.activeSession
                ? 'border-indigo-400/30 bg-indigo-500/15 text-indigo-300'
                : 'border-white/[0.1] bg-[#111115] text-zinc-200'
            }`}
          >
            {data.activeSession ? <Moon className="h-5 w-5" /> : <Sun className="h-5 w-5" />}
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-base font-semibold tracking-tight text-zinc-100">
                {data.activeSession ? 'Sleeping Now' : 'Sleep & Wakeup Tracker'}
              </h1>
              {data.activeSession && (
                <span className="rounded border border-indigo-400/30 bg-indigo-500/15 px-2 py-0.5 font-mono text-[10px] text-indigo-300">
                  {fmtDuration(activeElapsedMins)} elapsed
                </span>
              )}
            </div>
            <p className="mt-0.5 text-xs text-zinc-500">
              {data.activeSession
                ? `Bedtime recorded at ${fmtTime(data.activeSession.sleep_at)} (${data.activeSession.source})`
                : `Target ${data.targetHours}h / night · Synced for Nothing Phone (2a)`}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => setShowGuide((s) => !s)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.1] bg-[#111115] px-3 py-1.5 text-xs font-medium text-zinc-200 hover:border-white/25"
          >
            <Smartphone className="h-3.5 w-3.5" />
            Nothing 2a Auto-Setup
          </button>
          <button
            onClick={openAddModal}
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.1] bg-[#111115] px-3 py-1.5 text-xs font-medium text-zinc-200 hover:border-white/25"
          >
            <Plus className="h-3.5 w-3.5" />
            Manual Log
          </button>
          <button
            onClick={toggleSleep}
            className="inline-flex items-center gap-1.5 rounded-lg bg-zinc-100 px-4 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-white"
          >
            {data.activeSession ? (
              <>
                <Sun className="h-3.5 w-3.5" />
                Just Woke Up
              </>
            ) : (
              <>
                <Moon className="h-3.5 w-3.5" />
                Going to Sleep
              </>
            )}
          </button>
        </div>
      </div>

      {/* Nothing Phone (2a) MacroDroid Zero-Tap Setup Guide */}
      {showGuide && (
        <section className="space-y-4 rounded-xl border border-white/[0.12] bg-[#0b0b0e] p-5">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.08] pb-3">
            <div>
              <h2 className="text-sm font-semibold text-zinc-100">
                Nothing Phone (2a) Zero-Tap Setup (MacroDroid)
              </h2>
              <p className="text-xs text-zinc-500">
                Uses your last night screen-off as bedtime and your first morning unlock as wakeup.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={() => testWebhook('sleep_ping')}
                className="inline-flex items-center gap-1 rounded-md border border-white/[0.1] bg-[#111115] px-2.5 py-1 text-[11px] text-zinc-200 hover:border-white/25"
              >
                <Zap className="h-3 w-3" />
                Test Sleep Ping
              </button>
              <button
                onClick={() => testWebhook('wake')}
                className="inline-flex items-center gap-1 rounded-md border border-white/[0.1] bg-[#111115] px-2.5 py-1 text-[11px] text-zinc-200 hover:border-white/25"
              >
                <Zap className="h-3 w-3" />
                Test Wake Ping
              </button>
            </div>
          </div>

          {testResult && (
            <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 font-mono text-xs text-emerald-300">
              {testResult}
            </div>
          )}

          <div className="grid gap-3 md:grid-cols-2">
            <div className="rounded-lg border border-white/[0.08] bg-[#111115] p-3">
              <div className="mb-1 flex items-center justify-between text-[11px] text-zinc-400">
                <span>Webhook URL (POST)</span>
                <button
                  onClick={() => copyText('url', webhookUrl)}
                  className="inline-flex items-center gap-1 text-zinc-300 hover:text-white"
                >
                  {copiedKey === 'url' ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                  Copy
                </button>
              </div>
              <code className="block break-all font-mono text-[11px] text-zinc-100">{webhookUrl}</code>
            </div>

            <div className="rounded-lg border border-white/[0.08] bg-[#111115] p-3">
              <div className="mb-1 flex items-center justify-between text-[11px] text-zinc-400">
                <span>Secret Token</span>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => copyText('tok', data.webhookToken)}
                    className="inline-flex items-center gap-1 text-zinc-300 hover:text-white"
                  >
                    {copiedKey === 'tok' ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                    Copy
                  </button>
                  <button
                    onClick={regenerateToken}
                    className="inline-flex items-center gap-1 text-zinc-500 hover:text-rose-300"
                    title="Rotate token"
                  >
                    <RefreshCw className="h-3 w-3" />
                  </button>
                </div>
              </div>
              <code className="block break-all font-mono text-[11px] text-zinc-100">
                {data.webhookToken}
              </code>
            </div>
          </div>

          <div className="grid gap-3 md:grid-cols-2">
            <div className="space-y-2 rounded-lg border border-white/[0.07] bg-[#111115] p-3.5 text-xs">
              <div className="font-semibold text-zinc-100">Macro 1: Night Sleep Ping</div>
              <ul className="space-y-1 text-[11px] text-zinc-400">
                <li>
                  <strong className="text-zinc-200">Trigger:</strong> Screen On/Off → Screen Off
                </li>
                <li>
                  <strong className="text-zinc-200">Constraint:</strong> Time of Day `22:30` to `04:30`
                </li>
                <li>
                  <strong className="text-zinc-200">Action:</strong> HTTP Request → `POST` (`application/json`)
                </li>
              </ul>
              <div className="flex items-center justify-between rounded border border-white/[0.08] bg-[#0b0b0e] p-2">
                <code className="truncate font-mono text-[10px] text-zinc-300">{nightJson}</code>
                <button
                  onClick={() => copyText('night', nightJson)}
                  className="ml-2 shrink-0 text-[10px] text-zinc-300 hover:text-white"
                >
                  {copiedKey === 'night' ? 'Copied' : 'Copy'}
                </button>
              </div>
              <p className="text-[10px] text-zinc-500">
                If you unlock again before sleeping, the next Screen Off updates your bedtime automatically.
              </p>
            </div>

            <div className="space-y-2 rounded-lg border border-white/[0.07] bg-[#111115] p-3.5 text-xs">
              <div className="font-semibold text-zinc-100">Macro 2: Morning First Unlock</div>
              <ul className="space-y-1 text-[11px] text-zinc-400">
                <li>
                  <strong className="text-zinc-200">Trigger:</strong> Device Unlocked (or Clock Alarm Dismissed)
                </li>
                <li>
                  <strong className="text-zinc-200">Constraint:</strong> Time of Day `05:00` to `13:00`
                </li>
                <li>
                  <strong className="text-zinc-200">Action:</strong> HTTP Request → `POST` (`application/json`)
                </li>
              </ul>
              <div className="flex items-center justify-between rounded border border-white/[0.08] bg-[#0b0b0e] p-2">
                <code className="truncate font-mono text-[10px] text-zinc-300">{wakeJson}</code>
                <button
                  onClick={() => copyText('wake', wakeJson)}
                  className="ml-2 shrink-0 text-[10px] text-zinc-300 hover:text-white"
                >
                  {copiedKey === 'wake' ? 'Copied' : 'Copy'}
                </button>
              </div>
              <p className="text-[10px] text-zinc-500">
                DayOS locks in your very first morning unlock and ignores extra unlocks during the day.
              </p>
            </div>
          </div>
        </section>
      )}

      {/* 4 KPI Cards */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-4">
          <div className="text-[11px] text-zinc-500">Avg Sleep (14d)</div>
          <div className="mt-1.5 font-mono text-xl font-semibold text-zinc-100">
            {data.stats.avgDurationMins > 0 ? fmtDuration(data.stats.avgDurationMins) : '—'}
          </div>
          <div className="mt-1 text-[11px] text-zinc-500">
            {data.stats.totalNights} night(s) logged
          </div>
        </div>

        <div className="rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-4">
          <div className="text-[11px] text-zinc-500">Avg Bedtime</div>
          <div className="mt-1.5 font-mono text-xl font-semibold text-zinc-100">
            {fmtMinsClock(data.stats.avgBedtimeMinutesFromMidnight)}
          </div>
          <div className="mt-1 text-[11px] text-zinc-500">Last screen-off average</div>
        </div>

        <div className="rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-4">
          <div className="text-[11px] text-zinc-500">Avg Wakeup</div>
          <div className="mt-1.5 font-mono text-xl font-semibold text-zinc-100">
            {fmtMinsClock(data.stats.avgWakeMinutesFromMidnight)}
          </div>
          <div className="mt-1 text-[11px] text-zinc-500">First unlock average</div>
        </div>

        <div className="rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-4">
          <div className="text-[11px] text-zinc-500">7-Day Sleep Balance</div>
          <div
            className={`mt-1.5 font-mono text-xl font-semibold ${
              data.stats.sleepDebtMins <= 0 ? 'text-emerald-400' : 'text-amber-300'
            }`}
          >
            {data.stats.totalNights > 0
              ? `${data.stats.sleepDebtMins <= 0 ? '+' : '-'}${fmtDuration(data.stats.sleepDebtMins)}`
              : '—'}
          </div>
          <div className="mt-1 text-[11px] text-zinc-500">
            vs {data.targetHours}h/night goal
          </div>
        </div>
      </div>

      {/* 14-Day Sleep Timeline + Morning Lecture Correlation */}
      <div className="grid gap-4 lg:grid-cols-12">
        {/* 14-Day Timeline */}
        <section className="min-w-0 rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-4 sm:p-5 lg:col-span-7">
          <div className="mb-4 flex items-center justify-between">
            <div>
              <h2 className="text-sm font-semibold text-zinc-100">14-Day Sleep Timeline</h2>
              <p className="text-[11px] text-zinc-500">
                Green ≥ {data.targetHours}h · Neutral ≥ 6.5h · Rose &lt; 6.5h
              </p>
            </div>
          </div>

          {completed14.length === 0 ? (
            <div className="flex h-44 items-center justify-center rounded-lg border border-dashed border-white/[0.08] text-xs text-zinc-500">
              Tap "Going to Sleep" or connect MacroDroid to build your sleep timeline.
            </div>
          ) : (
            <div className="relative flex h-44 items-end gap-2 rounded-lg border border-white/[0.06] bg-[#08080a] p-4">
              {/* Target Line */}
              <div
                className="pointer-events-none absolute inset-x-4 border-t border-dashed border-white/20"
                style={{ bottom: `${targetLinePct}%` }}
              >
                <span className=" -top-4 right-0 absolute font-mono text-[9px] text-zinc-500">
                  {data.targetHours}h goal
                </span>
              </div>

              {completed14.map((l) => {
                const hPct = Math.max(8, Math.min(100, Math.round((l.duration_mins / maxChartMins) * 100)));
                const targetMins = data.targetHours * 60;
                const barColor =
                  l.duration_mins >= targetMins
                    ? 'bg-emerald-400'
                    : l.duration_mins >= 390
                    ? 'bg-zinc-200'
                    : 'bg-rose-400';
                return (
                  <div
                    key={l.id}
                    title={`${l.wake_date}: ${fmtTime(l.sleep_at)} → ${fmtTime(l.wake_at)} (${fmtDuration(l.duration_mins)})`}
                    className="flex h-full flex-1 flex-col items-center justify-end gap-1"
                  >
                    <div className={`w-full max-w-[28px] rounded-t transition-all ${barColor}`} style={{ height: `${hPct}%` }} />
                    <span className="font-mono text-[9px] text-zinc-500">
                      {l.wake_date ? l.wake_date.slice(8) : ''}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Morning Lecture Correlation */}
        <section className="min-w-0 rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-4 sm:p-5 lg:col-span-5">
          <div className="mb-3 flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 text-amber-300" />
            <div>
              <h2 className="text-sm font-semibold text-zinc-100">Morning Class Impact</h2>
              <p className="text-[11px] text-zinc-500">
                Sleep duration vs missed 08:15 AM &amp; 09:15 AM lectures
              </p>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <div className="rounded-lg border border-rose-500/25 bg-rose-500/[0.06] p-3">
              <div className="text-[11px] text-rose-300">&lt; 6.5h Sleep</div>
              <div className="mt-1 font-mono text-lg font-semibold text-zinc-100">
                {data.morningCorrelation.shortSleepMissedMorning} / {data.morningCorrelation.shortSleepDays}
              </div>
              <div className="text-[10px] text-zinc-500">mornings missed</div>
            </div>

            <div className="rounded-lg border border-emerald-500/25 bg-emerald-500/[0.06] p-3">
              <div className="text-[11px] text-emerald-300">≥ 6.5h Sleep</div>
              <div className="mt-1 font-mono text-lg font-semibold text-zinc-100">
                {data.morningCorrelation.goodSleepMissedMorning} / {data.morningCorrelation.goodSleepDays}
              </div>
              <div className="text-[10px] text-zinc-500">mornings missed</div>
            </div>
          </div>

          <div className="mt-3 space-y-1.5">
            {data.morningCorrelation.recentImpacted.length === 0 ? (
              <p className="rounded-lg border border-dashed border-white/[0.07] py-4 text-center text-[11px] text-zinc-500">
                No short-sleep morning lecture misses recorded yet.
              </p>
            ) : (
              data.morningCorrelation.recentImpacted.map((imp) => (
                <div
                  key={imp.date}
                  className="flex items-center justify-between rounded-lg border border-white/[0.06] bg-[#111115] px-3 py-2 text-xs"
                >
                  <span className="font-mono text-zinc-300">
                    {imp.date} · {imp.sleepHours}h
                  </span>
                  <span className="text-[11px] text-rose-300">
                    Missed {imp.missedMorningClasses.join(', ')}
                  </span>
                </div>
              ))
            )}
          </div>
        </section>
      </div>

      {/* Sleep Logs Table */}
      <section className="rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-5">
        <h2 className="mb-3 text-sm font-semibold text-zinc-100">
          Sleep History ({data.logs.length})
        </h2>
        {data.logs.length === 0 ? (
          <p className="rounded-lg border border-dashed border-white/[0.08] py-8 text-center text-xs text-zinc-500">
            No sleep logs yet.
          </p>
        ) : (
          <div className="divide-y divide-white/[0.06] overflow-hidden rounded-lg border border-white/[0.07] bg-[#08080a]">
            {data.logs.map((l) => (
              <div
                key={l.id}
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 text-xs"
              >
                <div className="flex flex-wrap items-center gap-3">
                  <span className="font-mono text-zinc-400">
                    {l.wake_date || l.sleep_at.slice(0, 10)}
                  </span>
                  <span className="font-mono font-medium text-zinc-100">
                    {fmtTime(l.sleep_at)} → {l.wake_at ? fmtTime(l.wake_at) : 'Sleeping...'}
                  </span>
                  <span className="rounded border border-white/[0.08] bg-[#111115] px-2 py-0.5 font-mono text-[10px] text-zinc-300">
                    {l.wake_at ? fmtDuration(l.duration_mins) : 'Active'}
                  </span>
                  <span className="rounded border border-white/[0.06] px-1.5 py-0.5 font-mono text-[10px] text-zinc-500">
                    {l.source}
                  </span>
                  {l.quality && (
                    <span className="font-mono text-[10px] text-amber-300">
                      ★ {l.quality}/5
                    </span>
                  )}
                  {l.notes && <span className="text-[11px] text-zinc-500">{l.notes}</span>}
                </div>

                <div className="flex items-center gap-1">
                  <button
                    onClick={() => openEditModal(l)}
                    className="rounded p-1.5 text-zinc-500 hover:bg-white/[0.05] hover:text-zinc-200"
                  >
                    <Edit3 className="h-3.5 w-3.5" />
                  </button>
                  <button
                    onClick={() => deleteLog(l.id)}
                    className="rounded p-1.5 text-zinc-500 hover:bg-white/[0.05] hover:text-rose-400"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Manual Add / Edit Modal */}
      <Modal
        open={showModal}
        onClose={() => setShowModal(false)}
        title={editing ? 'Edit Sleep Log' : 'Add Sleep Log'}
      >
        <form onSubmit={saveManual} className="space-y-3.5">
          <div>
            <label className="mb-1 block text-[11px] font-medium text-zinc-400">
              Went to Sleep *
            </label>
            <input
              type="datetime-local"
              required
              value={form.sleepAt}
              onChange={(e) => setForm({ ...form, sleepAt: e.target.value })}
              className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 font-mono text-xs text-zinc-100"
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] font-medium text-zinc-400">
              Woke Up (leave blank if sleeping)
            </label>
            <input
              type="datetime-local"
              value={form.wakeAt}
              onChange={(e) => setForm({ ...form, wakeAt: e.target.value })}
              className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 font-mono text-xs text-zinc-100"
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-[11px] font-medium text-zinc-400">
                Quality (1–5)
              </label>
              <select
                value={form.quality}
                onChange={(e) => setForm({ ...form, quality: e.target.value })}
                className="w-full rounded-lg border border-white/[0.09] bg-[#111115] py-2 pl-2.5 pr-7 text-xs text-zinc-100"
              >
                <option value="">Optional</option>
                <option value="5">5 - Rested</option>
                <option value="4">4 - Good</option>
                <option value="3">3 - Okay</option>
                <option value="2">2 - Tired</option>
                <option value="1">1 - Exhausted</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-zinc-400">Notes</label>
              <input
                type="text"
                placeholder="e.g. Late assignment"
                value={form.notes}
                onChange={(e) => setForm({ ...form, notes: e.target.value })}
                className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 text-xs text-zinc-100"
              />
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setShowModal(false)}
              className="rounded-lg px-3 py-1.5 text-xs text-zinc-400 hover:bg-white/[0.05]"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-lg bg-zinc-100 px-4 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-white"
            >
              Save Sleep Log
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
