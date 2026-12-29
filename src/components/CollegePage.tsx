import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Calendar,
  CalendarDays,
  Check,
  X,
  Ban,
  Plus,
  Upload,
  Clock,
  MapPin,
  Trash2,
  ChevronLeft,
  ChevronRight,
  History,
  BookOpen,
  Umbrella,
  MessageSquareWarning,
  Download,
  User,
  Repeat,
  ArrowLeftRight,
} from 'lucide-react';
import { api, DAY_NAMES, DAY_SHORT, formatTime12, todayISO } from '../lib/api';
import { computeAggregateAttendance } from '../lib/attendance';
import { ProgressRing } from './ProgressRing';
import { Modal } from './Modal';
import { MissedReasonModal } from './MissedReasonModal';
import { ReplaceLectureModal } from './ReplaceLectureModal';
import type {
  AppSettings,
  AttendanceLog,
  CollegeResponse,
  DailyScheduleItem,
  DayOverrideInfo,
  Subject,
  TimetableDayOverride,
  TimetableSlot,
  WeekAttendanceResponse,
} from '../types';

interface CollegePageProps {
  semesterId: number;
  semesterName: string;
  settings: AppSettings;
  onOpenUpload: () => void;
  refreshSignal: number;
  onDataChanged: () => void;
}

const COLORS = ['#fafafa', '#34d399', '#38bdf8', '#fbbf24', '#fb7185', '#a78bfa', '#94a3b8'];

function addDaysISO(iso: string, delta: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(y, m - 1, d + delta);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}

function getMondayISO(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  const dow = dt.getDay(); // 0=Sun..6=Sat
  const diff = dow === 0 ? -6 : 1 - dow;
  return addDaysISO(iso, diff);
}

function getSaturdayISO(iso: string): string {
  return addDaysISO(getMondayISO(iso), 5);
}

function getDayOfWeekISO(iso: string): number {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d).getDay();
}

function formatShortDate(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-IN', { month: 'short', day: 'numeric' });
}

type EffectiveState = 'attended' | 'missed' | 'cancelled' | 'not_updated' | 'upcoming';

function getEffectiveState(item: DailyScheduleItem, dateISO: string): EffectiveState {
  if (item.status === 'attended') return 'attended';
  if (item.status === 'missed') return 'missed';
  if (item.status === 'cancelled') return 'cancelled';

  const now = new Date();
  const nowDate = todayISO();
  if (dateISO < nowDate) return 'not_updated';
  if (dateISO > nowDate) return 'upcoming';

  const nowHHMM = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  const endRef = item.endTime || (item.startTime !== 'Extra' ? item.startTime : '');
  if (endRef && /^\d{2}:\d{2}$/.test(endRef) && endRef <= nowHHMM) {
    return 'not_updated';
  }
  return 'upcoming';
}

export function CollegePage({
  semesterId,
  semesterName,
  settings,
  onOpenUpload,
  refreshSignal,
  onDataChanged,
}: CollegePageProps) {
  const [subTab, setSubTab] = useState<'daily' | 'week-att' | 'weekly' | 'subjects' | 'history'>('daily');
  const [selectedDate, setSelectedDate] = useState(todayISO());
  const [weekStart, setWeekStart] = useState(() => getMondayISO(todayISO()));

  const [dailyItems, setDailyItems] = useState<DailyScheduleItem[]>([]);
  const [dailyOverride, setDailyOverride] = useState<DayOverrideInfo | null>(null);
  const [dayOverrides, setDayOverrides] = useState<TimetableDayOverride[]>([]);
  const [weekData, setWeekData] = useState<WeekAttendanceResponse | null>(null);
  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [slots, setSlots] = useState<TimetableSlot[]>([]);
  const [logs, setLogs] = useState<AttendanceLog[]>([]);
  const [historySubjectFilter, setHistorySubjectFilter] = useState<number | 'all'>('all');
  const [actionError, setActionError] = useState('');
  const loadSeqRef = useRef(0);
  const dateSwipeRef = useRef<{ x: number; y: number } | null>(null);
  const weekSwipeRef = useRef<{ x: number; y: number } | null>(null);

  // Subject Modal
  const [showSubjectModal, setShowSubjectModal] = useState(false);
  const [subForm, setSubForm] = useState({
    code: '',
    name: '',
    instructor: '',
    color: COLORS[1],
    targetPct: settings.defaultAttendanceTarget || 75,
    credits: 4,
  });

  // Slot Modal
  const [showSlotModal, setShowSlotModal] = useState(false);
  const [slotForm, setSlotForm] = useState({
    subjectId: '',
    dayOfWeek: 1,
    startTime: '09:00',
    endTime: '10:00',
    slotType: 'Lecture',
    room: '',
    instructor: '',
  });

  // Extra Lecture Modal
  const [showExtraModal, setShowExtraModal] = useState(false);
  const [extraForm, setExtraForm] = useState({
    subjectId: '',
    date: todayISO(),
    startTime: '16:15',
    endTime: '17:15',
    slotType: 'Lecture',
    room: '312(PPCRC)',
    status: 'scheduled' as 'scheduled' | 'attended' | 'missed' | 'cancelled',
    note: '',
  });

  // Holiday / Half-Day Modal
  const [showDayModal, setShowDayModal] = useState(false);
  const [dayForm, setDayForm] = useState({
    date: todayISO(),
    mode: 'holiday' as 'holiday' | 'half_day',
    half: 'afternoon' as 'morning' | 'afternoon',
    cutoffTime: '13:30',
    note: '',
  });

  // Saturday Timetable Allocation Modal
  const [showSatModal, setShowSatModal] = useState(false);
  const [satForm, setSatForm] = useState({
    date: getSaturdayISO(todayISO()),
    sourceDayOfWeek: 1,
    note: '',
  });

  // Missed Reason Modal target
  const [missedTarget, setMissedTarget] = useState<{
    item: DailyScheduleItem;
    date: string;
  } | null>(null);

  // Replace Lecture (one-day override) Modal target
  const [replaceTarget, setReplaceTarget] = useState<{
    item: DailyScheduleItem;
    date: string;
  } | null>(null);

  // Edit reason for an existing missed AttendanceLog (from Reason Grid)
  const [editingMissedLog, setEditingMissedLog] = useState<AttendanceLog | null>(null);

  function openExtraModal(defaultDate = selectedDate) {
    setExtraForm({
      subjectId: subjects[0]?.id ? String(subjects[0].id) : '',
      date: defaultDate,
      startTime: '16:15',
      endTime: '17:15',
      slotType: 'Lecture',
      room: '312(PPCRC)',
      status: defaultDate >= todayISO() ? 'scheduled' : 'attended',
      note: '',
    });
    setShowExtraModal(true);
  }

  function openDayModal(defaultDate = selectedDate) {
    setDayForm({
      date: defaultDate,
      mode: 'holiday',
      half: 'afternoon',
      cutoffTime: '13:30',
      note: '',
    });
    setShowDayModal(true);
  }

  function openSatModal(defaultDate?: string) {
    const targetDate = defaultDate || getSaturdayISO(selectedDate);
    const existing = dayOverrides.find((o) => o.date === targetDate);
    setSatForm({
      date: targetDate,
      sourceDayOfWeek: existing ? existing.source_day_of_week : 1,
      note: existing ? existing.note : '',
    });
    setShowSatModal(true);
  }

  const loadAll = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    const res = await api.get<CollegeResponse>(
      `/api/college?semesterId=${semesterId}&date=${selectedDate}&weekStart=${weekStart}`
    );
    if (seq !== loadSeqRef.current) return;
    setSubjects(res.subjects);
    setSlots(res.slots);
    setDailyItems(res.daily.items);
    setDailyOverride(res.daily.override || null);
    setDayOverrides(res.dayOverrides || []);
    setWeekData(res.week);
    setLogs(res.logs);
  }, [semesterId, selectedDate, weekStart]);

  useEffect(() => {
    loadAll();
  }, [loadAll, refreshSignal]);

  async function markClass(
    item: DailyScheduleItem,
    nextStatus: 'attended' | 'missed' | 'cancelled',
    dateISO = selectedDate,
    reasonOverride?: string
  ) {
    if (nextStatus === 'missed' && item.status !== 'missed' && reasonOverride === undefined) {
      setMissedTarget({ item, date: dateISO });
      return;
    }
    const finalStatus =
      item.status === nextStatus && reasonOverride === undefined ? 'unmarked' : nextStatus;
    const nextNote =
      reasonOverride !== undefined
        ? reasonOverride
        : finalStatus === 'cancelled'
        ? item.note || 'Cancelled'
        : '';

    const matchesItem = (x: DailyScheduleItem) =>
      item.slotId !== null ? x.slotId === item.slotId : item.logId !== null && x.logId === item.logId;

    setActionError('');
    if (dateISO === selectedDate) {
      setDailyItems((prev) =>
        prev.map((x) => (matchesItem(x) ? { ...x, status: finalStatus, note: nextNote } : x))
      );
    }
    setWeekData((prev) =>
      prev
        ? {
            ...prev,
            days: prev.days.map((d) =>
              d.date === dateISO
                ? {
                    ...d,
                    items: d.items.map((x) =>
                      matchesItem(x) ? { ...x, status: finalStatus, note: nextNote } : x
                    ),
                  }
                : d
            ),
          }
        : prev
    );

    try {
      await api.post('/api/attendance/mark', {
        semesterId,
        subjectId: item.subjectId,
        slotId: item.slotId,
        logId: item.logId,
        date: dateISO,
        startTime: item.startTime,
        endTime: item.endTime,
        slotType: item.slotType,
        room: item.room,
        status: finalStatus,
        isExtra: item.isExtra,
        note: nextNote,
      });
      await loadAll();
      onDataChanged();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Failed to save attendance');
      await loadAll();
    }
  }

  async function handleSaveDayOverride(e: React.FormEvent) {
    e.preventDefault();
    await api.post('/api/attendance/mark-day', {
      semesterId,
      ...dayForm,
    });
    setShowDayModal(false);
    await loadAll();
    onDataChanged();
  }

  async function handleSaveSatOverride(e: React.FormEvent) {
    e.preventDefault();
    if (!satForm.date) return;
    await api.post('/api/timetable/day-overrides', {
      semesterId,
      date: satForm.date,
      sourceDayOfWeek: satForm.sourceDayOfWeek,
      note: satForm.note,
    });
    setShowSatModal(false);
    await loadAll();
    onDataChanged();
  }

  async function handleDeleteSatOverride(date: string) {
    await api.del(`/api/timetable/day-overrides/${date}?semesterId=${semesterId}`);
    await loadAll();
    onDataChanged();
  }

  async function handleRestoreSlotOverride(item: DailyScheduleItem, dateISO: string) {
    if (item.slotId === null) return;
    setActionError('');
    try {
      await api.del(
        `/api/timetable/slot-overrides/${item.slotId}?semesterId=${semesterId}&date=${encodeURIComponent(dateISO)}`
      );
      await loadAll();
      onDataChanged();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Failed to restore original lecture');
    }
  }

  async function handleCreateSubject(e: React.FormEvent) {
    e.preventDefault();
    if (!subForm.name.trim()) return;
    await api.post('/api/subjects', { ...subForm, semesterId });
    setSubForm({
      code: '',
      name: '',
      instructor: '',
      color: COLORS[(subjects.length + 1) % COLORS.length],
      targetPct: settings.defaultAttendanceTarget || 75,
      credits: 4,
    });
    setShowSubjectModal(false);
    await loadAll();
    onDataChanged();
  }

  async function handleDeleteSubject(id: number) {
    await api.del(`/api/subjects/${id}`);
    await loadAll();
    onDataChanged();
  }

  async function handleCreateSlot(e: React.FormEvent) {
    e.preventDefault();
    if (!slotForm.subjectId) return;
    await api.post('/api/timetable/slots', {
      ...slotForm,
      semesterId,
      subjectId: Number(slotForm.subjectId),
    });
    setSlotForm((f) => ({ ...f, room: '', instructor: '' }));
    setShowSlotModal(false);
    await loadAll();
    onDataChanged();
  }

  async function handleDeleteSlot(id: number) {
    await api.del(`/api/timetable/slots/${id}`);
    await loadAll();
    onDataChanged();
  }

  async function handleAddExtra(e: React.FormEvent) {
    e.preventDefault();
    if (!extraForm.subjectId || !extraForm.date) return;
    await api.post('/api/attendance/mark', {
      semesterId,
      subjectId: Number(extraForm.subjectId),
      date: extraForm.date,
      startTime: extraForm.startTime,
      endTime: extraForm.endTime,
      slotType: extraForm.slotType,
      room: extraForm.room,
      status: extraForm.status,
      isExtra: true,
      note: extraForm.note,
    });
    setShowExtraModal(false);
    setSelectedDate(extraForm.date);
    setWeekStart(getMondayISO(extraForm.date));
    await loadAll();
    onDataChanged();
  }

  async function handleDeleteLog(id: number) {
    await api.del(`/api/attendance/${id}`);
    await loadAll();
    onDataChanged();
  }

  async function exportReasonsJSON(allSemesters = false) {
    const scope = allSemesters ? 'all' : String(semesterId);
    const data = await api.get<Record<string, unknown>>(
      `/api/attendance/reasons/export?semesterId=${scope}`
    );
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `missed-reasons-${allSemesters ? 'all-sems' : `sem-${semesterId}`}-${todayISO()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  const aggregate = computeAggregateAttendance(subjects, settings.defaultAttendanceTarget || 75);
  const conductedTotal = aggregate.conducted;
  const overallPct = aggregate.percentage;

  const daysOrder = settings.showSunday ? [1, 2, 3, 4, 5, 6, 0] : [1, 2, 3, 4, 5, 6];
  const todayDow = new Date().getDay();
  const [weeklyMode, setWeeklyMode] = useState<'matrix' | 'list'>('matrix');

  // Time boundaries for Full-Week Timetable Matrix
  const timeBoundaries = Array.from(
    new Set(slots.flatMap((s) => [s.start_time, s.end_time]).filter(Boolean))
  ).sort();

  const timeIntervals = timeBoundaries.slice(0, -1).map((start, idx) => {
    const end = timeBoundaries[idx + 1];
    const hasAnySlot = slots.some((s) => s.start_time <= start && s.end_time >= end);
    return { start, end, isBreak: !hasAnySlot };
  });

  const [y, m, d] = selectedDate.split('-').map(Number);
  const selectedDayName = DAY_NAMES[new Date(y, m - 1, d).getDay()];

  const filteredLogs =
    historySubjectFilter === 'all'
      ? logs
      : logs.filter((l) => l.subject_id === historySubjectFilter);

  // Weekly Attendance Summary Counts (exclude Exam items from lecture attendance counts)
  const weekSummary = useMemo(() => {
    const counts = { attended: 0, missed: 0, not_updated: 0, cancelled: 0, upcoming: 0 };
    if (!weekData) return counts;
    for (const day of weekData.days) {
      if (!settings.showSunday && day.dayOfWeek === 0) continue;
      for (const item of day.items) {
        if (item.isExam) continue;
        const st = getEffectiveState(item, day.date);
        counts[st]++;
      }
    }
    return counts;
  }, [weekData, settings.showSunday]);

  // Missed Reasons Grid Aggregation
  const missedLogs = useMemo(() => logs.filter((l) => l.status === 'missed'), [logs]);
  const reasonGroups = useMemo(() => {
    const map = new Map<string, AttendanceLog[]>();
    for (const l of missedLogs) {
      const key = (l.note || '').trim() || 'No reason added';
      const arr = map.get(key) || [];
      arr.push(l);
      map.set(key, arr);
    }
    return Array.from(map.entries()).sort((a, b) => b[1].length - a[1].length);
  }, [missedLogs]);

  return (
    <div className="space-y-5">
      {/* Header Banner */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-5">
        <div className="flex items-center gap-4">
          <ProgressRing
            percentage={overallPct}
            size={58}
            strokeWidth={4}
            color={
              aggregate.status === 'safe' || aggregate.status === 'neutral'
                ? '#34d399'
                : aggregate.status === 'warning'
                ? '#fbbf24'
                : '#fb7185'
            }
          />
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-base font-semibold tracking-tight text-zinc-100">
                {semesterName} Attendance
              </h1>
              <span className="rounded-md border border-white/[0.08] bg-white/[0.03] px-2 py-0.5 font-mono text-[11px] text-zinc-400">
                {subjects.length} subjects · {aggregate.targetPct}% aggregate
              </span>
              {conductedTotal > 0 &&
                (aggregate.mustAttend > 0 ? (
                  <span className="rounded-md border border-rose-500/30 bg-rose-500/10 px-2 py-0.5 text-[11px] font-medium text-rose-300">
                    Attend next {aggregate.mustAttend} straight
                  </span>
                ) : (
                  <span className="rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-300">
                    Safe · skip {aggregate.canSkip}
                  </span>
                ))}
            </div>
            <p className="mt-0.5 text-xs text-zinc-500">
              {conductedTotal > 0
                ? `${aggregate.attended} attended · ${conductedTotal} conducted · ${aggregate.cancelled} cancelled`
                : 'Upload your timetable or add subjects to begin marking lectures.'}
            </p>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center">
          <button
            onClick={onOpenUpload}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-white/[0.1] bg-white/[0.04] px-3 py-2 text-xs font-medium text-zinc-200 transition hover:bg-white/[0.09] sm:py-1.5"
          >
            <Upload className="h-3.5 w-3.5 shrink-0" />
            Upload Timetable
          </button>
          <button
            onClick={() => openSatModal()}
            disabled={slots.length === 0}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-sky-500/30 bg-sky-500/10 px-3 py-2 text-xs font-medium text-sky-300 transition hover:bg-sky-500/20 disabled:opacity-40 sm:py-1.5"
          >
            <Repeat className="h-3.5 w-3.5 shrink-0" />
            Saturday Timetable
          </button>
          <button
            onClick={() => openDayModal(selectedDate)}
            disabled={subjects.length === 0}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-white/[0.1] bg-[#111115] px-3 py-2 text-xs font-medium text-zinc-200 transition hover:border-white/20 disabled:opacity-40 sm:py-1.5"
          >
            <Umbrella className="h-3.5 w-3.5 shrink-0" />
            Holiday / Half Day
          </button>
          <button
            onClick={() => openExtraModal(selectedDate)}
            disabled={subjects.length === 0}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs font-medium text-amber-300 transition hover:bg-amber-500/20 disabled:opacity-40 sm:py-1.5"
          >
            <Plus className="h-3.5 w-3.5 shrink-0" />
            Extra Lecture
          </button>
          <button
            onClick={() => setShowSubjectModal(true)}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-white/[0.1] bg-[#111115] px-3 py-2 text-xs font-medium text-zinc-200 transition hover:border-white/20 sm:py-1.5"
          >
            <Plus className="h-3.5 w-3.5 shrink-0" />
            Subject
          </button>
          <button
            onClick={() => {
              setSlotForm((f) => ({ ...f, subjectId: subjects[0]?.id ? String(subjects[0].id) : '' }));
              setShowSlotModal(true);
            }}
            disabled={subjects.length === 0}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-zinc-100 px-3 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-white disabled:opacity-40 sm:py-1.5"
          >
            <Plus className="h-3.5 w-3.5 shrink-0" />
            Add Slot
          </button>
        </div>
      </div>

      {/* Sub-tabs */}
      {actionError && (
        <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-4 py-2 text-xs text-rose-300">
          {actionError}
        </div>
      )}
      <div
        data-no-swipe="true"
        className="no-scrollbar flex items-center gap-1 overflow-x-auto border-b border-white/[0.08] pb-2"
      >
        {[
          { key: 'daily', label: 'Daily Check-In', icon: Calendar },
          { key: 'week-att', label: 'Weekly Attendance', icon: CalendarDays },
          { key: 'weekly', label: 'Weekly Grid', icon: Clock },
          { key: 'subjects', label: 'Subjects & Reasons', icon: BookOpen },
          { key: 'history', label: 'History', icon: History },
        ].map((t) => {
          const Icon = t.icon;
          const active = subTab === t.key;
          return (
            <button
              key={t.key}
              onClick={() => setSubTab(t.key as typeof subTab)}
              className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium whitespace-nowrap transition ${
                active
                  ? 'bg-zinc-100 text-zinc-950'
                  : 'text-zinc-400 hover:bg-white/[0.05] hover:text-zinc-200'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {t.label}
            </button>
          );
        })}
      </div>

      {/* TAB 1: DAILY CHECK-IN */}
      {subTab === 'daily' && (
        <div className="space-y-3">
          <div
            data-no-swipe="true"
            onTouchStart={(e) => {
              if (e.touches.length === 1) {
                dateSwipeRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
              }
            }}
            onTouchEnd={(e) => {
              const start = dateSwipeRef.current;
              dateSwipeRef.current = null;
              if (!start || !e.changedTouches[0]) return;
              const dx = e.changedTouches[0].clientX - start.x;
              const dy = e.changedTouches[0].clientY - start.y;
              if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.4) {
                setSelectedDate(addDaysISO(selectedDate, dx < 0 ? 1 : -1));
              }
            }}
            className="flex flex-col items-stretch justify-between gap-2.5 rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-3 sm:flex-row sm:items-center sm:px-4 sm:py-2.5"
          >
            <div className="flex flex-wrap items-center gap-2">
              <button
                onClick={() => setSelectedDate(addDaysISO(selectedDate, -1))}
                className="rounded-md border border-white/[0.08] bg-[#111115] p-1.5 text-zinc-300 hover:border-white/20"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
              </button>
              <input
                type="date"
                value={selectedDate}
                onChange={(e) => e.target.value && setSelectedDate(e.target.value)}
                className="rounded-md border border-white/[0.08] bg-[#111115] px-2.5 py-1 font-mono text-xs text-zinc-200"
              />
              <button
                onClick={() => setSelectedDate(addDaysISO(selectedDate, 1))}
                className="rounded-md border border-white/[0.08] bg-[#111115] p-1.5 text-zinc-300 hover:border-white/20"
              >
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
              <button
                onClick={() => setSelectedDate(todayISO())}
                className="rounded-md border border-white/[0.08] px-2.5 py-1 text-xs font-medium text-zinc-300 hover:bg-white/[0.05]"
              >
                Today
              </button>
              <span className="ml-1 text-xs font-medium text-zinc-400">{selectedDayName}</span>
              {dailyOverride && (
                <span className="inline-flex items-center gap-1.5 rounded-md border border-sky-500/30 bg-sky-500/10 px-2 py-0.5 text-[11px] font-medium text-sky-300">
                  Following {DAY_NAMES[dailyOverride.sourceDayOfWeek]}&apos;s timetable
                  <button
                    type="button"
                    onClick={() => handleDeleteSatOverride(selectedDate)}
                    title="Clear Saturday timetable override"
                    className="rounded p-0.5 text-sky-300/80 hover:bg-sky-500/20 hover:text-sky-100"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2 sm:flex sm:items-center">
              <button
                onClick={() => openDayModal(selectedDate)}
                disabled={subjects.length === 0}
                className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-white/[0.1] bg-[#111115] px-3 py-2 text-xs font-medium text-zinc-300 hover:border-white/25 disabled:opacity-40 sm:py-1.5"
              >
                <Umbrella className="h-3.5 w-3.5 shrink-0" />
                Holiday / Half Day
              </button>
              <button
                onClick={() => openExtraModal(selectedDate)}
                disabled={subjects.length === 0}
                className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-white/[0.1] bg-white/[0.04] px-3 py-2 text-xs font-medium text-zinc-200 hover:bg-white/[0.08] disabled:opacity-40 sm:py-1.5"
              >
                <Plus className="h-3.5 w-3.5 shrink-0" />
                Extra Lecture
              </button>
            </div>
          </div>

          {dailyItems.length === 0 ? (
            <div className="rounded-xl border border-dashed border-white/[0.1] bg-[#0b0b0e] p-10 text-center">
              <p className="text-sm font-medium text-zinc-300">
                No lectures scheduled for {selectedDayName} ({selectedDate}).
              </p>
              <p className="mt-1 text-xs text-zinc-500">
                Upload your timetable or log an extra lecture if needed.
              </p>
              <button
                onClick={onOpenUpload}
                className="mt-4 rounded-lg bg-zinc-100 px-4 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-white"
              >
                Upload Timetable
              </button>
            </div>
          ) : (
            <div className="divide-y divide-white/[0.06] overflow-hidden rounded-xl border border-white/[0.08] bg-[#0b0b0e]">
              {dailyItems.map((item, idx) => {
                const eff = getEffectiveState(item, selectedDate);
                return (
                  <div
                    key={`${item.slotId ?? 'extra'}-${item.logId ?? idx}`}
                    className="flex flex-col justify-between gap-3 p-4 sm:flex-row sm:items-center"
                  >
                    <div className="flex items-start gap-3">
                      <div
                        className="mt-1 h-8 w-1 shrink-0 rounded-full"
                        style={{ backgroundColor: item.subjectColor }}
                      />
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          {item.subjectCode && (
                            <span className="rounded border border-white/[0.08] bg-[#111115] px-1.5 py-0.5 font-mono text-[10px] text-zinc-300">
                              {item.subjectCode}
                            </span>
                          )}
                          <span className="text-sm font-medium text-zinc-100">
                            {item.subjectName}
                          </span>
                          <span className="text-[11px] text-zinc-500">{item.slotType}</span>
                          {item.isExam && (
                            <span className="rounded border border-indigo-400/30 bg-indigo-500/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-indigo-300">
                              EXAM · {item.examType}
                            </span>
                          )}
                          {item.isExtra && (
                            <span className="rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-[10px] text-amber-300">
                              Extra
                            </span>
                          )}
                          {item.isReplaced && (
                            <span
                              title={`Replaced ${item.originalSubjectCode ? `${item.originalSubjectCode} · ` : ''}${item.originalSubjectName || ''}${item.replaceNote ? ` (${item.replaceNote})` : ''}`}
                              className="inline-flex items-center gap-1 rounded border border-sky-500/30 bg-sky-500/10 px-1.5 py-0.5 text-[10px] font-medium text-sky-300"
                            >
                              Replaced · was {item.originalSubjectCode || item.originalSubjectName}
                              <button
                                type="button"
                                onClick={() => handleRestoreSlotOverride(item, selectedDate)}
                                title="Restore original subject for this day"
                                className="rounded p-0.5 text-sky-300/80 hover:bg-sky-500/20 hover:text-sky-100"
                              >
                                <X className="h-2.5 w-2.5" />
                              </button>
                            </span>
                          )}
                          {!item.isExam && eff === 'not_updated' && (
                            <span className="rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
                              Not Updated
                            </span>
                          )}
                          {item.status === 'missed' && (
                            <button
                              onClick={() => setMissedTarget({ item, date: selectedDate })}
                              className="rounded border border-rose-500/30 bg-rose-500/10 px-1.5 py-0.5 text-[10px] text-rose-300 hover:bg-rose-500/20"
                              title="Edit reason"
                            >
                              {item.note ? `Reason: ${item.note}` : '+ Add reason'}
                            </button>
                          )}
                          {item.status === 'cancelled' && item.note && (
                            <span className="rounded border border-white/[0.08] bg-white/[0.04] px-1.5 py-0.5 text-[10px] text-zinc-400">
                              {item.note}
                            </span>
                          )}
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-3 font-mono text-[11px] text-zinc-500">
                          <span className="inline-flex items-center gap-1">
                            <Clock className="h-3 w-3" />
                            {formatTime12(item.startTime)}
                            {item.endTime ? ` – ${formatTime12(item.endTime)}` : ''}
                          </span>
                          {item.room && (
                            <span className="inline-flex items-center gap-1">
                              <MapPin className="h-3 w-3" />
                              {item.room}
                            </span>
                          )}
                          {item.instructor && (
                            <span className="inline-flex items-center gap-1 font-sans text-zinc-400">
                              <User className="h-3 w-3 text-zinc-500" />
                              {item.instructor}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    {item.isExam ? (
                      <div className="flex items-center gap-2">
                        <span className="rounded-lg border border-indigo-400/30 bg-indigo-500/15 px-3 py-1.5 font-mono text-xs font-semibold text-indigo-300">
                          {item.obtainedMarks !== null && item.obtainedMarks !== undefined
                            ? `Scored ${item.obtainedMarks}/${item.maxMarks}`
                            : `Exam · Max ${item.maxMarks}`}
                        </span>
                      </div>
                    ) : (
                      <div className="grid grid-cols-3 gap-1.5 sm:flex sm:flex-wrap sm:items-center">
                        <button
                          onClick={() => markClass(item, 'attended')}
                          className={`inline-flex items-center justify-center gap-1 rounded-lg px-2.5 py-2 text-xs font-medium transition sm:py-1.5 ${
                            item.status === 'attended'
                              ? 'border border-emerald-500/40 bg-emerald-500/20 text-emerald-300'
                              : 'border border-white/[0.08] bg-[#111115] text-zinc-400 hover:text-emerald-300'
                          }`}
                        >
                          <Check className="h-3.5 w-3.5" />
                          Attended
                        </button>
                        <button
                          onClick={() => markClass(item, 'missed')}
                          className={`inline-flex items-center justify-center gap-1 rounded-lg px-2.5 py-2 text-xs font-medium transition sm:py-1.5 ${
                            item.status === 'missed'
                              ? 'border border-rose-500/40 bg-rose-500/20 text-rose-300'
                              : 'border border-white/[0.08] bg-[#111115] text-zinc-400 hover:text-rose-300'
                          }`}
                        >
                          <X className="h-3.5 w-3.5" />
                          Missed
                        </button>
                        <button
                          onClick={() => markClass(item, 'cancelled')}
                          className={`inline-flex items-center justify-center gap-1 rounded-lg px-2.5 py-2 text-xs font-medium transition sm:py-1.5 ${
                            item.status === 'cancelled'
                              ? 'border border-white/20 bg-white/10 text-zinc-200'
                              : 'border border-white/[0.08] bg-[#111115] text-zinc-500 hover:text-zinc-300'
                          }`}
                        >
                          <Ban className="h-3.5 w-3.5" />
                          Cancelled
                        </button>
                        {item.slotId !== null && (
                          <button
                            type="button"
                            onClick={() => setReplaceTarget({ item, date: selectedDate })}
                            title={item.isReplaced ? 'Edit replacement for this day' : 'Replace subject for this day'}
                            className={`col-span-3 inline-flex items-center justify-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium transition sm:col-auto ${
                              item.isReplaced
                                ? 'border border-sky-500/35 bg-sky-500/15 text-sky-300 hover:bg-sky-500/25'
                                : 'border border-white/[0.08] bg-[#111115] text-zinc-400 hover:border-sky-500/30 hover:text-sky-300'
                            }`}
                          >
                            <ArrowLeftRight className="h-3.5 w-3.5" />
                            <span>{item.isReplaced ? 'Replaced' : 'Replace'}</span>
                          </button>
                        )}
                        {item.isExtra && item.logId && (
                          <button
                            onClick={() => handleDeleteLog(item.logId!)}
                            className="rounded-lg p-1.5 text-zinc-500 hover:bg-white/[0.05] hover:text-rose-400"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* TAB 2: WEEKLY ATTENDANCE CARD */}
      {subTab === 'week-att' && (
        <div className="space-y-4">
          {/* Week Controls & Live Status Counts */}
          <div
            data-no-swipe="true"
            onTouchStart={(e) => {
              if (e.touches.length === 1) {
                weekSwipeRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
              }
            }}
            onTouchEnd={(e) => {
              const start = weekSwipeRef.current;
              weekSwipeRef.current = null;
              if (!start || !e.changedTouches[0]) return;
              const dx = e.changedTouches[0].clientX - start.x;
              const dy = e.changedTouches[0].clientY - start.y;
              if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.4) {
                setWeekStart(addDaysISO(weekStart, dx < 0 ? 7 : -7));
              }
            }}
            className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-4"
          >
            <div className="flex items-center gap-2">
              <button
                onClick={() => setWeekStart(addDaysISO(weekStart, -7))}
                className="rounded-md border border-white/[0.08] bg-[#111115] p-1.5 text-zinc-300 hover:border-white/20"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
              </button>
              <span className="font-mono text-xs font-semibold text-zinc-100">
                {formatShortDate(weekStart)} – {formatShortDate(addDaysISO(weekStart, settings.showSunday ? 6 : 5))}
              </span>
              <button
                onClick={() => setWeekStart(addDaysISO(weekStart, 7))}
                className="rounded-md border border-white/[0.08] bg-[#111115] p-1.5 text-zinc-300 hover:border-white/20"
              >
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
              <button
                onClick={() => setWeekStart(getMondayISO(todayISO()))}
                className="rounded-md border border-white/[0.08] px-2.5 py-1 text-xs font-medium text-zinc-300 hover:bg-white/[0.05]"
              >
                This Week
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2 text-[11px] font-medium">
              <span className="rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2 py-1 text-emerald-300">
                {weekSummary.attended} Attended
              </span>
              <span className="rounded-md border border-rose-500/30 bg-rose-500/10 px-2 py-1 text-rose-300">
                {weekSummary.missed} Not Attended
              </span>
              <span className="rounded-md border border-amber-500/30 bg-amber-500/10 px-2 py-1 text-amber-300">
                {weekSummary.not_updated} Not Updated
              </span>
              <span className="rounded-md border border-white/[0.08] bg-white/[0.04] px-2 py-1 text-zinc-400">
                {weekSummary.cancelled} Holiday / Cancelled
              </span>
              <span className="rounded-md border border-white/[0.06] px-2 py-1 text-zinc-500">
                {weekSummary.upcoming} Upcoming
              </span>
            </div>
          </div>

          {/* Weekly Attendance Columns Card */}
          <div className="overflow-x-auto rounded-xl border border-white/[0.08] bg-[#0b0b0e]">
            <div
              className="grid min-w-[920px] divide-x divide-white/[0.06]"
              style={{
                gridTemplateColumns: `repeat(${daysOrder.length}, minmax(0, 1fr))`,
              }}
            >
              {(weekData?.days || [])
                .filter((day) => settings.showSunday || day.dayOfWeek !== 0)
                .map((day) => {
                  const isToday = day.date === todayISO();
                  return (
                    <div key={day.date} className="flex flex-col">
                      {/* Day Header */}
                      <div
                        className={`flex items-center justify-between border-b border-white/[0.08] px-3 py-2.5 ${
                          isToday ? 'bg-white/[0.06]' : 'bg-[#111115]'
                        }`}
                      >
                        <div>
                          <div className="flex items-center gap-1.5">
                            <span className="text-xs font-semibold text-zinc-100">
                              {DAY_SHORT[day.dayOfWeek]}
                            </span>
                            {isToday && (
                              <span className="rounded bg-zinc-100 px-1 py-0.5 font-mono text-[9px] font-bold uppercase text-zinc-950">
                                Today
                              </span>
                            )}
                            {day.override && (
                              <span
                                title={`Following ${DAY_NAMES[day.override.sourceDayOfWeek]}'s timetable`}
                                className="rounded bg-sky-500/20 px-1 py-0.5 font-mono text-[9px] font-semibold text-sky-300"
                              >
                                → {DAY_SHORT[day.override.sourceDayOfWeek]}
                              </span>
                            )}
                          </div>
                          <div className="font-mono text-[10px] text-zinc-500">
                            {formatShortDate(day.date)}
                          </div>
                        </div>

                        <div className="flex items-center gap-1">
                          {day.dayOfWeek === 6 && (
                            <button
                              onClick={() => openSatModal(day.date)}
                              title="Allocate a weekday's timetable to this Saturday"
                              className="rounded-md border border-sky-500/25 p-1 text-sky-400 transition hover:border-sky-400/50 hover:text-sky-200"
                            >
                              <Repeat className="h-3 w-3" />
                            </button>
                          )}
                          <button
                            onClick={() => openDayModal(day.date)}
                            title="Mark Holiday or Half Day"
                            className="rounded-md border border-white/[0.08] p-1 text-zinc-500 transition hover:border-white/20 hover:text-zinc-200"
                          >
                            <Umbrella className="h-3 w-3" />
                          </button>
                        </div>
                      </div>

                      {/* Day Lectures */}
                      <div className="flex-1 space-y-2 p-2.5">
                        {day.items.length === 0 ? (
                          <p className="py-8 text-center text-[11px] text-zinc-600">No classes</p>
                        ) : (
                          day.items.map((item, idx) => {
                            if (item.isExam) {
                              return (
                                <div
                                  key={`${day.date}-exam-${item.examId ?? idx}`}
                                  className="rounded-lg border border-indigo-400/35 bg-indigo-500/[0.09] p-2.5"
                                >
                                  <div className="flex items-start justify-between gap-1">
                                    <span className="font-mono text-[10px] font-semibold text-indigo-200">
                                      {item.subjectCode || item.subjectName}
                                    </span>
                                    <span className="rounded bg-indigo-500/25 px-1.5 py-0.5 font-mono text-[9px] font-semibold text-indigo-200">
                                      {item.examType}
                                    </span>
                                  </div>
                                  <div className="mt-1 line-clamp-1 text-[11px] font-medium text-zinc-100">
                                    {item.subjectName}
                                  </div>
                                  <div className="mt-0.5 font-mono text-[10px] text-zinc-400">
                                    {item.startTime}–{item.endTime}
                                    {item.room ? ` · ${item.room}` : ''}
                                  </div>
                                  <div className="mt-1.5 font-mono text-[10px] text-indigo-300">
                                    {item.obtainedMarks !== null && item.obtainedMarks !== undefined
                                      ? `Marks: ${item.obtainedMarks}/${item.maxMarks}`
                                      : `Exam · Max ${item.maxMarks}`}
                                  </div>
                                </div>
                              );
                            }

                            const eff = getEffectiveState(item, day.date);
                            const borderClass =
                              eff === 'attended'
                                ? 'border-emerald-500/35 bg-emerald-500/[0.07]'
                                : eff === 'missed'
                                ? 'border-rose-500/35 bg-rose-500/[0.07]'
                                : eff === 'not_updated'
                                ? 'border-amber-500/35 bg-amber-500/[0.07]'
                                : eff === 'cancelled'
                                ? 'border-white/[0.06] bg-white/[0.02] opacity-75'
                                : 'border-white/[0.08] bg-[#111115]';

                            const badge =
                              eff === 'attended'
                                ? { text: 'Attended', cls: 'text-emerald-300 bg-emerald-500/15' }
                                : eff === 'missed'
                                ? { text: 'Not Attended', cls: 'text-rose-300 bg-rose-500/15' }
                                : eff === 'not_updated'
                                ? { text: 'Not Updated', cls: 'text-amber-300 bg-amber-500/15' }
                                : eff === 'cancelled'
                                ? {
                                    text: item.note || 'Holiday',
                                    cls: 'text-zinc-400 bg-white/[0.06]',
                                  }
                                : { text: 'Upcoming', cls: 'text-zinc-500 bg-white/[0.04]' };

                            return (
                              <div
                                key={`${day.date}-${item.slotId ?? 'x'}-${idx}`}
                                className={`rounded-lg border p-2.5 transition ${borderClass}`}
                              >
                                <div className="flex items-start justify-between gap-1">
                                  <span className="font-mono text-[10px] font-semibold text-zinc-200">
                                    {item.subjectCode || item.subjectName}
                                  </span>
                                  <span className={`rounded px-1.5 py-0.5 text-[9px] font-semibold ${badge.cls}`}>
                                    {badge.text}
                                  </span>
                                </div>

                                <div className="mt-1 line-clamp-1 text-[11px] font-medium text-zinc-200">
                                  {item.subjectName}
                                </div>
                                {item.isReplaced && (
                                  <div
                                    className="mt-0.5 truncate text-[9px] font-medium text-sky-300"
                                    title={`Replaced ${item.originalSubjectCode ? `${item.originalSubjectCode} · ` : ''}${item.originalSubjectName || ''}${item.replaceNote ? ` (${item.replaceNote})` : ''}`}
                                  >
                                    was {item.originalSubjectCode || item.originalSubjectName}
                                  </div>
                                )}
                                <div className="mt-0.5 font-mono text-[10px] text-zinc-500">
                                  {item.startTime}
                                  {item.endTime ? `–${item.endTime}` : ''}
                                  {item.room ? ` · ${item.room}` : ''}
                                </div>
                                {item.instructor && (
                                  <div
                                    className="mt-1 flex items-center gap-1 truncate text-[10px] text-zinc-400"
                                    title={item.instructor}
                                  >
                                    <User className="h-2.5 w-2.5 shrink-0 text-zinc-500" />
                                    <span className="truncate">{item.instructor}</span>
                                  </div>
                                )}

                                {eff === 'missed' && (
                                  <button
                                    onClick={() => setMissedTarget({ item, date: day.date })}
                                    className="mt-1.5 block max-w-full truncate rounded border border-rose-500/25 bg-rose-500/10 px-1.5 py-0.5 text-[10px] text-rose-200 hover:bg-rose-500/20"
                                  >
                                    {item.note ? item.note : '+ Add reason'}
                                  </button>
                                )}

                                <div className="mt-2 flex items-center gap-1 border-t border-white/[0.06] pt-1.5">
                                  <button
                                    onClick={() => markClass(item, 'attended', day.date)}
                                    title="Mark Attended"
                                    className={`flex-1 rounded py-1 text-center text-[10px] font-medium transition ${
                                      item.status === 'attended'
                                        ? 'bg-emerald-500/25 text-emerald-200'
                                        : 'bg-white/[0.04] text-zinc-400 hover:text-emerald-300'
                                    }`}
                                  >
                                    ✓
                                  </button>
                                  <button
                                    onClick={() => markClass(item, 'missed', day.date)}
                                    title="Mark Not Attended"
                                    className={`flex-1 rounded py-1 text-center text-[10px] font-medium transition ${
                                      item.status === 'missed'
                                        ? 'bg-rose-500/25 text-rose-200'
                                        : 'bg-white/[0.04] text-zinc-400 hover:text-rose-300'
                                    }`}
                                  >
                                    ✕
                                  </button>
                                  <button
                                    onClick={() => markClass(item, 'cancelled', day.date)}
                                    title="Holiday / Cancelled"
                                    className={`flex-1 rounded py-1 text-center text-[10px] font-medium transition ${
                                      item.status === 'cancelled'
                                        ? 'bg-white/15 text-zinc-100'
                                        : 'bg-white/[0.04] text-zinc-500 hover:text-zinc-200'
                                    }`}
                                  >
                                    —
                                  </button>
                                  {item.slotId !== null && (
                                    <button
                                      type="button"
                                      onClick={() => setReplaceTarget({ item, date: day.date })}
                                      title={item.isReplaced ? 'Edit replacement for this day' : 'Replace subject for this day'}
                                      className={`rounded px-1.5 py-1 transition ${
                                        item.isReplaced
                                          ? 'bg-sky-500/20 text-sky-300 hover:bg-sky-500/30'
                                          : 'bg-white/[0.04] text-zinc-500 hover:text-sky-300'
                                      }`}
                                    >
                                      <ArrowLeftRight className="h-3 w-3" />
                                    </button>
                                  )}
                                </div>
                              </div>
                            );
                          })
                        )}
                      </div>
                    </div>
                  );
                })}
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: WEEKLY TIMETABLE */}
      {subTab === 'weekly' && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs text-zinc-500">
              {slots.length} weekly slot(s) · {daysOrder.map((d) => DAY_SHORT[d]).join(' / ')}
            </span>
            <div className="inline-flex shrink-0 rounded-lg border border-white/[0.08] bg-[#0b0b0e] p-0.5 text-[11px]">
              <button
                onClick={() => setWeeklyMode('matrix')}
                className={`shrink-0 whitespace-nowrap rounded-md px-2.5 py-1.5 font-medium transition lg:py-1 ${
                  weeklyMode === 'matrix' ? 'bg-zinc-100 text-zinc-950' : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                Full Grid
              </button>
              <button
                onClick={() => setWeeklyMode('list')}
                className={`shrink-0 whitespace-nowrap rounded-md px-2.5 py-1.5 font-medium transition lg:py-1 ${
                  weeklyMode === 'list' ? 'bg-zinc-100 text-zinc-950' : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                Day Cards
              </button>
            </div>
          </div>

          {slots.length === 0 ? (
            <div className="rounded-xl border border-dashed border-white/[0.1] bg-[#0b0b0e] p-10 text-center">
              <p className="text-xs text-zinc-400">No timetable slots added yet for {semesterName}.</p>
              <button
                onClick={onOpenUpload}
                className="mt-3 rounded-lg bg-zinc-100 px-3.5 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-white"
              >
                Upload Timetable
              </button>
            </div>
          ) : weeklyMode === 'matrix' ? (
            <div
              data-no-swipe="true"
              className="overflow-x-auto rounded-xl border border-white/[0.08] bg-[#0b0b0e]"
            >
              <div
                className="grid min-w-[820px]"
                style={{
                  gridTemplateColumns: `88px repeat(${daysOrder.length}, minmax(0, 1fr))`,
                  gridTemplateRows: `38px ${timeIntervals
                    .map((iv) => (iv.isBreak ? '26px' : 'minmax(64px, auto)'))
                    .join(' ')}`,
                }}
              >
                <div className="flex items-center justify-center border-b border-r border-white/[0.08] bg-[#111115] font-mono text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                  Time
                </div>

                {daysOrder.map((dow, colIdx) => {
                  const isToday = dow === todayDow;
                  return (
                    <div
                      key={`hdr-${dow}`}
                      style={{ gridColumn: colIdx + 2, gridRow: 1 }}
                      className={`flex items-center justify-between border-b border-white/[0.08] px-3 text-xs font-semibold ${
                        colIdx < daysOrder.length - 1 ? 'border-r border-white/[0.06]' : ''
                      } ${isToday ? 'bg-white/[0.06] text-zinc-100' : 'bg-[#111115] text-zinc-300'}`}
                    >
                      <span>{DAY_SHORT[dow]}</span>
                      {isToday && (
                        <span className="rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-[9px] font-bold uppercase text-zinc-950">
                          Today
                        </span>
                      )}
                    </div>
                  );
                })}

                {timeIntervals.map((iv, rowIdx) => {
                  const gridRow = rowIdx + 2;
                  return (
                    <React.Fragment key={`row-${iv.start}-${iv.end}`}>
                      <div
                        style={{ gridColumn: 1, gridRow }}
                        className={`flex flex-col items-center justify-center border-r border-white/[0.08] px-1.5 font-mono text-[10px] leading-tight ${
                          rowIdx < timeIntervals.length - 1 ? 'border-b border-white/[0.06]' : ''
                        } ${iv.isBreak ? 'bg-[#08080a] text-zinc-600' : 'bg-[#0d0d11] text-zinc-400'}`}
                      >
                        <span>{iv.start}</span>
                        {!iv.isBreak && <span className="text-[9px] text-zinc-600">{iv.end}</span>}
                      </div>

                      {iv.isBreak ? (
                        <div
                          style={{ gridColumn: `2 / ${daysOrder.length + 2}`, gridRow }}
                          className={`flex items-center justify-center bg-[#08080a] font-mono text-[10px] uppercase tracking-widest text-zinc-600 ${
                            rowIdx < timeIntervals.length - 1 ? 'border-b border-white/[0.06]' : ''
                          }`}
                        >
                          Break · {iv.start}–{iv.end}
                        </div>
                      ) : (
                        daysOrder.map((dow, colIdx) => (
                          <div
                            key={`cell-${dow}-${iv.start}`}
                            style={{ gridColumn: colIdx + 2, gridRow }}
                            className={`${
                              colIdx < daysOrder.length - 1 ? 'border-r border-white/[0.05]' : ''
                            } ${
                              rowIdx < timeIntervals.length - 1 ? 'border-b border-white/[0.05]' : ''
                            } ${dow === todayDow ? 'bg-white/[0.015]' : ''}`}
                          />
                        ))
                      )}
                    </React.Fragment>
                  );
                })}

                {slots.map((slot) => {
                  const colIdx = daysOrder.indexOf(slot.day_of_week);
                  const startIdx = timeBoundaries.indexOf(slot.start_time);
                  const endIdx = timeBoundaries.indexOf(slot.end_time);
                  if (colIdx < 0 || startIdx < 0 || endIdx <= startIdx) return null;

                  const isLab = slot.slot_type.toLowerCase() === 'lab';
                  const faculty = slot.instructor || slot.subject_instructor;
                  return (
                    <div
                      key={slot.id}
                      style={{
                        gridColumn: colIdx + 2,
                        gridRow: `${startIdx + 2} / ${endIdx + 2}`,
                      }}
                      className="z-10 p-1"
                    >
                      <div className="group relative flex h-full flex-col justify-between rounded-lg border border-white/[0.09] bg-[#131318] p-2 transition hover:border-white/25 hover:bg-[#17171d]">
                        <div className="flex items-start justify-between gap-1">
                          <div className="flex items-center gap-1.5">
                            <span
                              className="h-2 w-2 shrink-0 rounded-full"
                              style={{ backgroundColor: slot.subject_color }}
                            />
                            <span className="font-mono text-[10px] font-semibold text-zinc-200">
                              {slot.subject_code || slot.subject_name}
                            </span>
                          </div>
                          <span
                            className={`rounded px-1 py-0.5 font-mono text-[9px] font-medium ${
                              isLab
                                ? 'bg-amber-500/15 text-amber-300'
                                : 'bg-white/[0.05] text-zinc-400'
                            }`}
                          >
                            {isLab ? 'LAB' : slot.slot_type.slice(0, 3).toUpperCase()}
                          </span>
                        </div>

                        <div className="my-1 line-clamp-2 text-[11px] font-medium leading-snug text-zinc-100">
                          {slot.subject_name}
                        </div>

                        {faculty && (
                          <div
                            className="mb-1 flex items-center gap-1 truncate text-[10px] text-zinc-400"
                            title={faculty}
                          >
                            <User className="h-2.5 w-2.5 shrink-0 text-zinc-500" />
                            <span className="truncate">{faculty}</span>
                          </div>
                        )}

                        <div className="flex items-center justify-between gap-1 font-mono text-[9px] text-zinc-500">
                          <span className="truncate">
                            {`${slot.start_time}–${slot.end_time}${slot.room ? ` · ${slot.room}` : ''}`}
                          </span>
                          <button
                            onClick={() => handleDeleteSlot(slot.id)}
                            title="Delete slot"
                            className="rounded p-0.5 text-zinc-600 opacity-0 transition hover:text-rose-400 group-hover:opacity-100"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : (
            <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
              {daysOrder.map((dow) => {
                const daySlots = slots.filter((s) => s.day_of_week === dow);
                return (
                  <div
                    key={dow}
                    className="flex flex-col rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-4"
                  >
                    <div className="mb-3 flex items-center justify-between border-b border-white/[0.06] pb-2">
                      <h3 className="text-xs font-semibold text-zinc-200">{DAY_NAMES[dow]}</h3>
                      <span className="font-mono text-[11px] text-zinc-500">{daySlots.length}</span>
                    </div>
                    {daySlots.length === 0 ? (
                      <p className="py-6 text-center text-xs text-zinc-600">No lectures</p>
                    ) : (
                      <div className="space-y-2">
                        {daySlots.map((slot) => (
                          <div
                            key={slot.id}
                            className="group flex items-start justify-between gap-2 rounded-lg border border-white/[0.06] bg-[#111115] p-2.5"
                          >
                            <div className="flex gap-2.5">
                              <div
                                className="mt-0.5 h-7 w-1 shrink-0 rounded-full"
                                style={{ backgroundColor: slot.subject_color }}
                              />
                              <div>
                                <div className="text-xs font-medium text-zinc-100">
                                  {slot.subject_code ? `${slot.subject_code} · ` : ''}
                                  {slot.subject_name}
                                </div>
                                <div className="mt-0.5 font-mono text-[10px] text-zinc-500">
                                  {formatTime12(slot.start_time)}–{formatTime12(slot.end_time)} · {slot.slot_type}
                                  {slot.room ? ` · ${slot.room}` : ''}
                                </div>
                                {(slot.instructor || slot.subject_instructor) && (
                                  <div className="mt-0.5 flex items-center gap-1 text-[11px] text-zinc-400">
                                    <User className="h-3 w-3 shrink-0 text-zinc-500" />
                                    <span>{slot.instructor || slot.subject_instructor}</span>
                                  </div>
                                )}
                              </div>
                            </div>
                            <button
                              onClick={() => handleDeleteSlot(slot.id)}
                              className="rounded p-1 text-zinc-600 opacity-0 transition hover:text-rose-400 group-hover:opacity-100"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {/* Extra Scheduled Lectures Strip */}
          {logs.some((l) => l.is_extra === 1) && (
            <div className="rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-4">
              <div className="mb-3 flex items-center justify-between">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                  Extra Scheduled Lectures
                </h3>
                <button
                  onClick={() => openExtraModal(todayISO())}
                  className="inline-flex items-center gap-1 text-xs font-medium text-amber-300 hover:text-amber-200"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add Extra
                </button>
              </div>
              <div className="divide-y divide-white/[0.06] overflow-hidden rounded-lg border border-white/[0.06] bg-[#111115]">
                {logs
                  .filter((l) => l.is_extra === 1)
                  .map((l) => (
                    <div
                      key={l.id}
                      className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs"
                    >
                      <div className="flex flex-wrap items-center gap-2.5">
                        <span className="font-mono text-[11px] text-zinc-400">{l.date}</span>
                        <span
                          className="h-2 w-2 rounded-full"
                          style={{ backgroundColor: l.subject_color }}
                        />
                        <span className="font-medium text-zinc-100">
                          {l.subject_code ? `${l.subject_code} · ` : ''}
                          {l.subject_name}
                        </span>
                        <span className="font-mono text-[10px] text-zinc-500">
                          {l.start_time ? formatTime12(l.start_time) : ''}
                          {l.end_time ? `–${formatTime12(l.end_time)}` : ''} · {l.slot_type}
                          {l.room ? ` · ${l.room}` : ''}
                        </span>
                        {l.note && <span className="text-[11px] text-zinc-500">({l.note})</span>}
                      </div>
                      <div className="flex items-center gap-2">
                        <span
                          className={`rounded-md px-2 py-0.5 text-[10px] font-medium capitalize ${
                            l.status === 'attended'
                              ? 'bg-emerald-500/15 text-emerald-300'
                              : l.status === 'missed'
                              ? 'bg-rose-500/15 text-rose-300'
                              : l.status === 'scheduled'
                              ? 'bg-amber-500/15 text-amber-300'
                              : 'bg-white/[0.06] text-zinc-400'
                          }`}
                        >
                          {l.status}
                        </span>
                        <button
                          onClick={() => handleDeleteLog(l.id)}
                          className="rounded p-1 text-zinc-500 hover:text-rose-400"
                          title="Delete extra lecture"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 4: SUBJECTS & MISSED REASONS GRID */}
      {subTab === 'subjects' && (
        <div className="space-y-6">
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {subjects.length === 0 ? (
              <div className="col-span-full rounded-xl border border-dashed border-white/[0.1] p-10 text-center text-xs text-zinc-500">
                No subjects yet in {semesterName}. Click <strong>Upload Timetable</strong> or{' '}
                <strong>Subject</strong> to get started.
              </div>
            ) : (
              subjects.map((sub) => {
                const ringColor = sub.stats.conducted === 0 ? '#71717a' : sub.color || '#a1a1aa';
                return (
                  <div
                    key={sub.id}
                    className="flex flex-col justify-between rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-4"
                  >
                    <div>
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span
                              className="h-2 w-2 rounded-full"
                              style={{ backgroundColor: sub.color }}
                            />
                            {sub.code && (
                              <span className="font-mono text-[11px] text-zinc-400">{sub.code}</span>
                            )}
                          </div>
                          <h3 className="mt-1 truncate text-sm font-semibold text-zinc-100">
                            {sub.name}
                          </h3>
                          <p className="text-[11px] text-zinc-500">
                            {sub.instructor || 'No instructor'}
                          </p>
                        </div>
                        <ProgressRing
                          percentage={sub.stats.percentage}
                          color={ringColor}
                          size={50}
                        />
                      </div>

                      <div className="mt-3 grid grid-cols-3 gap-2 rounded-lg border border-white/[0.05] bg-[#111115] p-2 text-center">
                        <div>
                          <div className="font-mono text-xs font-semibold text-emerald-400">
                            {sub.stats.attended}
                          </div>
                          <div className="text-[10px] text-zinc-500">Attended</div>
                        </div>
                        <div>
                          <div className="font-mono text-xs font-semibold text-rose-400">
                            {sub.stats.missed}
                          </div>
                          <div className="text-[10px] text-zinc-500">Missed</div>
                        </div>
                        <div>
                          <div className="font-mono text-xs font-semibold text-zinc-300">
                            {sub.stats.conducted}
                          </div>
                          <div className="text-[10px] text-zinc-500">Conducted</div>
                        </div>
                      </div>
                    </div>

                    <div className="mt-3 flex items-center justify-between gap-2 border-t border-white/[0.06] pt-3">
                      {sub.stats.conducted === 0 ? (
                        <span className="text-[11px] text-zinc-500">Not marked yet</span>
                      ) : (
                        <span className="font-mono text-[11px] text-zinc-400">
                          {sub.stats.attended}/{sub.stats.conducted} attended
                          {sub.stats.cancelled > 0 ? ` · ${sub.stats.cancelled} cancelled` : ''}
                        </span>
                      )}

                      <button
                        onClick={() => handleDeleteSubject(sub.id)}
                        className="rounded p-1 text-zinc-500 hover:bg-white/[0.05] hover:text-rose-400"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {/* Reason Grid for Not Attending */}
          <div className="rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-5">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <MessageSquareWarning className="h-4 w-4 text-rose-400" />
                <div>
                  <h3 className="text-sm font-semibold text-zinc-100">
                    Missed Lecture Reasons Grid
                  </h3>
                  <p className="text-[11px] text-zinc-500">
                    Breakdown of why classes were not attended ({missedLogs.length} total missed)
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  onClick={() => exportReasonsJSON(false)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.1] bg-[#111115] px-3 py-1.5 text-xs font-medium text-zinc-200 transition hover:border-white/25"
                >
                  <Download className="h-3.5 w-3.5" />
                  Export Sem {semesterId} JSON
                </button>
                <button
                  onClick={() => exportReasonsJSON(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-zinc-100 px-3 py-1.5 text-xs font-semibold text-zinc-950 transition hover:bg-white"
                >
                  <Download className="h-3.5 w-3.5" />
                  Export All Reasons JSON
                </button>
              </div>
            </div>

            {missedLogs.length === 0 ? (
              <p className="rounded-lg border border-dashed border-white/[0.08] py-8 text-center text-xs text-zinc-500">
                No missed lectures logged yet — clean streak!
              </p>
            ) : (
              <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                {reasonGroups.map(([reason, items]) => {
                  const pct = Math.round((items.length / missedLogs.length) * 100);
                  return (
                    <div
                      key={reason}
                      className="flex flex-col justify-between rounded-lg border border-white/[0.07] bg-[#111115] p-3.5"
                    >
                      <div>
                        <div className="flex items-center justify-between gap-2">
                          <span
                            className={`text-xs font-semibold ${
                              reason === 'No reason added' ? 'text-amber-300' : 'text-zinc-100'
                            }`}
                          >
                            {reason}
                          </span>
                          <span className="rounded border border-rose-500/30 bg-rose-500/10 px-2 py-0.5 font-mono text-[10px] font-semibold text-rose-300">
                            {items.length} ({pct}%)
                          </span>
                        </div>
                        <div className="mt-2 h-1 w-full overflow-hidden rounded-full bg-white/[0.07]">
                          <div
                            className="h-full rounded-full bg-rose-400"
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                      </div>

                      <div className="mt-3 flex flex-wrap gap-1.5">
                        {items.slice(0, 6).map((log) => (
                          <button
                            key={log.id}
                            onClick={() => setEditingMissedLog(log)}
                            title="Click to edit reason"
                            className="rounded border border-white/[0.08] bg-[#0b0b0e] px-2 py-0.5 font-mono text-[10px] text-zinc-300 hover:border-white/25"
                          >
                            {log.subject_code || log.subject_name} · {log.date.slice(5)}
                          </button>
                        ))}
                        {items.length > 6 && (
                          <span className="px-1 font-mono text-[10px] text-zinc-500">
                            +{items.length - 6} more
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 5: HISTORY */}
      {subTab === 'history' && (
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <select
              value={historySubjectFilter}
              onChange={(e) =>
                setHistorySubjectFilter(e.target.value === 'all' ? 'all' : Number(e.target.value))
              }
              className="rounded-lg border border-white/[0.09] bg-[#0b0b0e] px-3 py-1.5 text-xs text-zinc-200"
            >
              <option value="all">All Subjects</option>
              {subjects.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.code ? `${s.code} - ` : ''}
                  {s.name}
                </option>
              ))}
            </select>
            <span className="font-mono text-xs text-zinc-500">{filteredLogs.length} logs</span>
          </div>

          <div className="overflow-hidden rounded-xl border border-white/[0.08] bg-[#0b0b0e]">
            {filteredLogs.length === 0 ? (
              <p className="p-8 text-center text-xs text-zinc-500">No attendance logs yet.</p>
            ) : (
              <div className="divide-y divide-white/[0.06]">
                {filteredLogs.map((l) => (
                  <div
                    key={l.id}
                    className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 text-xs"
                  >
                    <div className="flex flex-wrap items-center gap-3">
                      <span className="font-mono text-zinc-500">{l.date}</span>
                      <span
                        className="h-2 w-2 rounded-full"
                        style={{ backgroundColor: l.subject_color }}
                      />
                      <span className="font-medium text-zinc-200">
                        {l.subject_code ? `${l.subject_code} · ` : ''}
                        {l.subject_name}
                      </span>
                      <span className="text-zinc-500">
                        {l.start_time ? formatTime12(l.start_time) : ''} ({l.slot_type})
                      </span>
                      {l.note && (
                        <span className="rounded border border-white/[0.07] bg-white/[0.03] px-1.5 py-0.5 text-[10px] text-zinc-400">
                          {l.note}
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-2">
                      <span
                        className={`rounded-md px-2 py-0.5 text-[11px] font-medium capitalize ${
                          l.status === 'attended'
                            ? 'bg-emerald-500/15 text-emerald-300'
                            : l.status === 'missed'
                            ? 'bg-rose-500/15 text-rose-300'
                            : l.status === 'scheduled'
                            ? 'bg-amber-500/15 text-amber-300'
                            : 'bg-white/[0.06] text-zinc-400'
                        }`}
                      >
                        {l.status}
                      </span>
                      <button
                        onClick={() => handleDeleteLog(l.id)}
                        className="rounded p-1 text-zinc-500 hover:text-rose-400"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Modal: Mark Holiday / Half Day */}
      <Modal
        open={showDayModal}
        onClose={() => setShowDayModal(false)}
        title="Mark Holiday or Half Day"
        subtitle="Automatically cancels scheduled lectures for a full day or half day without hurting your attendance %."
      >
        <form onSubmit={handleSaveDayOverride} className="space-y-3.5">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-[11px] font-medium text-zinc-400">Date *</label>
              <input
                type="date"
                required
                value={dayForm.date}
                onChange={(e) => setDayForm({ ...dayForm, date: e.target.value })}
                className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 font-mono text-xs text-zinc-100"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-zinc-400">Type</label>
              <select
                value={dayForm.mode}
                onChange={(e) =>
                  setDayForm({ ...dayForm, mode: e.target.value as 'holiday' | 'half_day' })
                }
                className="w-full rounded-lg border border-white/[0.09] bg-[#111115] py-2 pl-2.5 pr-7 text-xs text-zinc-100"
              >
                <option value="holiday">Full Day Holiday</option>
                <option value="half_day">Half Day</option>
              </select>
            </div>
          </div>

          {dayForm.mode === 'half_day' && (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-[11px] font-medium text-zinc-400">
                  Which Half is Off?
                </label>
                <select
                  value={dayForm.half}
                  onChange={(e) =>
                    setDayForm({ ...dayForm, half: e.target.value as 'morning' | 'afternoon' })
                  }
                  className="w-full rounded-lg border border-white/[0.09] bg-[#111115] py-2 pl-2.5 pr-7 text-xs text-zinc-100"
                >
                  <option value="afternoon">Second Half (From cutoff)</option>
                  <option value="morning">First Half (Before cutoff)</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-medium text-zinc-400">
                  Cutoff Time
                </label>
                <input
                  type="time"
                  value={dayForm.cutoffTime}
                  onChange={(e) => setDayForm({ ...dayForm, cutoffTime: e.target.value })}
                  className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 font-mono text-xs text-zinc-100"
                />
              </div>
            </div>
          )}

          <div>
            <label className="mb-1 block text-[11px] font-medium text-zinc-400">
              Label / Reason (optional)
            </label>
            <input
              type="text"
              placeholder={dayForm.mode === 'holiday' ? 'e.g. Public Holiday, College Fest' : 'e.g. Half Day'}
              value={dayForm.note}
              onChange={(e) => setDayForm({ ...dayForm, note: e.target.value })}
              className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 text-xs text-zinc-100"
            />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setShowDayModal(false)}
              className="rounded-lg px-3 py-1.5 text-xs text-zinc-400 hover:bg-white/[0.05]"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-lg bg-zinc-100 px-4 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-white"
            >
              Apply to {dayForm.date}
            </button>
          </div>
        </form>
      </Modal>

      {/* Modal: Missed Reason (from Check-In / Weekly Attendance) */}
      <MissedReasonModal
        open={Boolean(missedTarget)}
        subjectLabel={
          missedTarget
            ? `${missedTarget.item.subjectCode ? `${missedTarget.item.subjectCode} · ` : ''}${missedTarget.item.subjectName} (${missedTarget.date})`
            : ''
        }
        initialReason={missedTarget?.item.note || ''}
        onClose={() => setMissedTarget(null)}
        onConfirm={async (reason) => {
          if (!missedTarget) return;
          const target = missedTarget;
          setMissedTarget(null);
          await markClass(target.item, 'missed', target.date, reason);
        }}
      />

      {/* Modal: Replace Lecture for One Day */}
      <ReplaceLectureModal
        open={Boolean(replaceTarget)}
        semesterId={semesterId}
        date={replaceTarget?.date || selectedDate}
        item={replaceTarget?.item || null}
        subjects={subjects}
        onClose={() => setReplaceTarget(null)}
        onSaved={async () => {
          await loadAll();
          onDataChanged();
        }}
      />

      {/* Modal: Edit Reason on existing Missed Log (from Reason Grid) */}
      <MissedReasonModal
        open={Boolean(editingMissedLog)}
        subjectLabel={
          editingMissedLog
            ? `${editingMissedLog.subject_code ? `${editingMissedLog.subject_code} · ` : ''}${editingMissedLog.subject_name} (${editingMissedLog.date})`
            : ''
        }
        initialReason={editingMissedLog?.note || ''}
        onClose={() => setEditingMissedLog(null)}
        onConfirm={async (reason) => {
          if (!editingMissedLog) return;
          const l = editingMissedLog;
          setEditingMissedLog(null);
          await api.post('/api/attendance/mark', {
            semesterId,
            subjectId: l.subject_id,
            slotId: l.slot_id,
            logId: l.id,
            date: l.date,
            startTime: l.start_time,
            endTime: l.end_time || '',
            slotType: l.slot_type,
            room: l.room || '',
            status: 'missed',
            isExtra: Boolean(l.is_extra),
            note: reason,
          });
          await loadAll();
          onDataChanged();
        }}
      />

      {/* Modal: Add Subject */}
      <Modal
        open={showSubjectModal}
        onClose={() => setShowSubjectModal(false)}
        title={`Add Subject — ${semesterName}`}
      >
        <form onSubmit={handleCreateSubject} className="space-y-3.5">
          <div>
            <label className="mb-1 block text-[11px] font-medium text-zinc-400">Code</label>
            <input
              type="text"
              placeholder="CS601"
              value={subForm.code}
              onChange={(e) => setSubForm({ ...subForm, code: e.target.value })}
              className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 text-sm text-zinc-100"
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] font-medium text-zinc-400">Subject Name *</label>
            <input
              type="text"
              required
              placeholder="Compiler Design"
              value={subForm.name}
              onChange={(e) => setSubForm({ ...subForm, name: e.target.value })}
              className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 text-sm text-zinc-100"
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-[11px] font-medium text-zinc-400">Professor</label>
              <input
                type="text"
                placeholder="Optional"
                value={subForm.instructor}
                onChange={(e) => setSubForm({ ...subForm, instructor: e.target.value })}
                className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 text-sm text-zinc-100"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-zinc-400">Credits</label>
              <input
                type="number"
                step="0.5"
                value={subForm.credits}
                onChange={(e) => setSubForm({ ...subForm, credits: Number(e.target.value) })}
                className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 text-sm text-zinc-100"
              />
            </div>
          </div>
          <div>
            <label className="mb-1.5 block text-[11px] font-medium text-zinc-400">Marker</label>
            <div className="flex gap-2">
              {COLORS.map((c) => (
                <button
                  type="button"
                  key={c}
                  onClick={() => setSubForm({ ...subForm, color: c })}
                  className={`h-6 w-6 rounded-full transition ${
                    subForm.color === c ? 'ring-2 ring-white ring-offset-2 ring-offset-[#0b0b0e]' : ''
                  }`}
                  style={{ backgroundColor: c }}
                />
              ))}
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setShowSubjectModal(false)}
              className="rounded-lg px-3 py-1.5 text-xs text-zinc-400 hover:bg-white/[0.05]"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-lg bg-zinc-100 px-4 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-white"
            >
              Save Subject
            </button>
          </div>
        </form>
      </Modal>

      {/* Modal: Add Timetable Slot */}
      <Modal
        open={showSlotModal}
        onClose={() => setShowSlotModal(false)}
        title={`Add Lecture Slot — ${semesterName}`}
      >
        <form onSubmit={handleCreateSlot} className="space-y-3.5">
          <div>
            <label className="mb-1 block text-[11px] font-medium text-zinc-400">Subject *</label>
            <select
              required
              value={slotForm.subjectId}
              onChange={(e) => setSlotForm({ ...slotForm, subjectId: e.target.value })}
              className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 text-sm text-zinc-100"
            >
              <option value="">Select subject</option>
              {subjects.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.code ? `${s.code} - ` : ''}
                  {s.name}
                </option>
              ))}
            </select>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <label className="mb-1 block text-[11px] font-medium text-zinc-400">Day</label>
              <select
                value={slotForm.dayOfWeek}
                onChange={(e) => setSlotForm({ ...slotForm, dayOfWeek: Number(e.target.value) })}
                className="w-full rounded-lg border border-white/[0.09] bg-[#111115] py-2 pl-2.5 pr-7 text-xs text-zinc-100"
              >
                {[1, 2, 3, 4, 5, 6, 0].map((d) => (
                  <option key={d} value={d}>
                    {DAY_SHORT[d]}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-zinc-400">Start</label>
              <input
                type="time"
                value={slotForm.startTime}
                onChange={(e) => setSlotForm({ ...slotForm, startTime: e.target.value })}
                className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-2.5 py-2 text-xs text-zinc-100"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-zinc-400">End</label>
              <input
                type="time"
                value={slotForm.endTime}
                onChange={(e) => setSlotForm({ ...slotForm, endTime: e.target.value })}
                className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-2.5 py-2 text-xs text-zinc-100"
              />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-[11px] font-medium text-zinc-400">Type</label>
              <select
                value={slotForm.slotType}
                onChange={(e) => setSlotForm({ ...slotForm, slotType: e.target.value })}
                className="w-full rounded-lg border border-white/[0.09] bg-[#111115] py-2 pl-2.5 pr-7 text-xs text-zinc-100"
              >
                <option value="Lecture">Lecture</option>
                <option value="Lab">Lab</option>
                <option value="Tutorial">Tutorial</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-zinc-400">Room</label>
              <input
                type="text"
                placeholder="LH-201"
                value={slotForm.room}
                onChange={(e) => setSlotForm({ ...slotForm, room: e.target.value })}
                className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 text-xs text-zinc-100"
              />
            </div>
          </div>
          <div>
            <label className="mb-1 block text-[11px] font-medium text-zinc-400">
              Faculty / Instructor (optional)
            </label>
            <input
              type="text"
              placeholder="Uses subject professor if blank"
              value={slotForm.instructor}
              onChange={(e) => setSlotForm({ ...slotForm, instructor: e.target.value })}
              className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 text-xs text-zinc-100"
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setShowSlotModal(false)}
              className="rounded-lg px-3 py-1.5 text-xs text-zinc-400 hover:bg-white/[0.05]"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-lg bg-zinc-100 px-4 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-white"
            >
              Add Slot
            </button>
          </div>
        </form>
      </Modal>

      {/* Modal: Add Extra Lecture */}
      <Modal
        open={showExtraModal}
        onClose={() => setShowExtraModal(false)}
        title="Schedule / Log Extra Lecture"
        subtitle="Add a one-off extra, makeup, or remedial lecture with date, time & room."
      >
        <form onSubmit={handleAddExtra} className="space-y-3.5">
          <div>
            <label className="mb-1 block text-[11px] font-medium text-zinc-400">Subject *</label>
            <select
              required
              value={extraForm.subjectId}
              onChange={(e) => setExtraForm({ ...extraForm, subjectId: e.target.value })}
              className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 text-sm text-zinc-100"
            >
              <option value="">Select subject</option>
              {subjects.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.code ? `${s.code} - ` : ''}
                  {s.name}
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <label className="mb-1 block text-[11px] font-medium text-zinc-400">Date *</label>
              <input
                type="date"
                required
                value={extraForm.date}
                onChange={(e) => setExtraForm({ ...extraForm, date: e.target.value })}
                className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-2.5 py-2 font-mono text-xs text-zinc-100"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-zinc-400">Start Time</label>
              <input
                type="time"
                value={extraForm.startTime}
                onChange={(e) => setExtraForm({ ...extraForm, startTime: e.target.value })}
                className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-2.5 py-2 font-mono text-xs text-zinc-100"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-zinc-400">End Time</label>
              <input
                type="time"
                value={extraForm.endTime}
                onChange={(e) => setExtraForm({ ...extraForm, endTime: e.target.value })}
                className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-2.5 py-2 font-mono text-xs text-zinc-100"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <label className="mb-1 block text-[11px] font-medium text-zinc-400">Type</label>
              <select
                value={extraForm.slotType}
                onChange={(e) => setExtraForm({ ...extraForm, slotType: e.target.value })}
                className="w-full rounded-lg border border-white/[0.09] bg-[#111115] py-2 pl-2.5 pr-7 text-xs text-zinc-100"
              >
                <option value="Lecture">Lecture</option>
                <option value="Lab">Lab</option>
                <option value="Tutorial">Tutorial</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-zinc-400">Room</label>
              <input
                type="text"
                placeholder="312(PPCRC)"
                value={extraForm.room}
                onChange={(e) => setExtraForm({ ...extraForm, room: e.target.value })}
                className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-2.5 py-2 text-xs text-zinc-100"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-zinc-400">Status</label>
              <select
                value={extraForm.status}
                onChange={(e) =>
                  setExtraForm({
                    ...extraForm,
                    status: e.target.value as 'scheduled' | 'attended' | 'missed' | 'cancelled',
                  })
                }
                className="w-full rounded-lg border border-white/[0.09] bg-[#111115] py-2 pl-2.5 pr-7 text-xs text-zinc-100"
              >
                <option value="scheduled">Scheduled</option>
                <option value="attended">Attended</option>
                <option value="missed">Missed</option>
                <option value="cancelled">Cancelled</option>
              </select>
            </div>
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-medium text-zinc-400">
              Note / Topic (optional)
            </label>
            <input
              type="text"
              placeholder="e.g. Makeup lecture for holiday"
              value={extraForm.note}
              onChange={(e) => setExtraForm({ ...extraForm, note: e.target.value })}
              className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 text-xs text-zinc-100"
            />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setShowExtraModal(false)}
              className="rounded-lg px-3 py-1.5 text-xs text-zinc-400 hover:bg-white/[0.05]"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-lg bg-zinc-100 px-4 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-white"
            >
              Save Extra Lecture
            </button>
          </div>
        </form>
      </Modal>

      {/* Modal: Allocate Timetable to Saturday */}
      <Modal
        open={showSatModal}
        onClose={() => setShowSatModal(false)}
        title="Allocate Timetable to Saturday"
        subtitle="Assign an entire weekday's schedule to a Saturday for makeup or swapped college days."
      >
        <form onSubmit={handleSaveSatOverride} className="space-y-3.5">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-[11px] font-medium text-zinc-400">
                Saturday Date *
              </label>
              <input
                type="date"
                required
                value={satForm.date}
                onChange={(e) => setSatForm({ ...satForm, date: e.target.value })}
                className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 font-mono text-xs text-zinc-100"
              />
              {satForm.date && (
                <p
                  className={`mt-1 text-[10px] ${
                    getDayOfWeekISO(satForm.date) === 6 ? 'text-sky-400' : 'text-amber-400'
                  }`}
                >
                  {DAY_NAMES[getDayOfWeekISO(satForm.date)]}
                  {getDayOfWeekISO(satForm.date) !== 6 ? ' (not a Saturday)' : ''}
                </p>
              )}
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-zinc-400">
                Follow Which Day? *
              </label>
              <select
                value={satForm.sourceDayOfWeek}
                onChange={(e) =>
                  setSatForm({ ...satForm, sourceDayOfWeek: Number(e.target.value) })
                }
                className="w-full rounded-lg border border-white/[0.09] bg-[#111115] py-2 pl-2.5 pr-7 text-xs text-zinc-100"
              >
                {[1, 2, 3, 4, 5, 0].map((dow) => {
                  const count = slots.filter((s) => s.day_of_week === dow).length;
                  return (
                    <option key={dow} value={dow}>
                      {DAY_NAMES[dow]} ({count} {count === 1 ? 'slot' : 'slots'})
                    </option>
                  );
                })}
              </select>
            </div>
          </div>

          {/* Live preview of the selected day's slots */}
          <div className="rounded-lg border border-white/[0.08] bg-[#111115] p-3">
            <div className="mb-1.5 flex items-center justify-between">
              <span className="text-[11px] font-medium text-zinc-400">
                {DAY_NAMES[satForm.sourceDayOfWeek]}&apos;s Timetable Preview
              </span>
              <span className="font-mono text-[10px] text-zinc-500">
                {slots.filter((s) => s.day_of_week === satForm.sourceDayOfWeek).length} classes
              </span>
            </div>
            {slots.filter((s) => s.day_of_week === satForm.sourceDayOfWeek).length === 0 ? (
              <p className="text-[11px] text-zinc-500">
                No slots scheduled on {DAY_NAMES[satForm.sourceDayOfWeek]}.
              </p>
            ) : (
              <div className="max-h-32 space-y-1 overflow-y-auto pr-1">
                {slots
                  .filter((s) => s.day_of_week === satForm.sourceDayOfWeek)
                  .map((s) => (
                    <div
                      key={s.id}
                      className="flex items-center justify-between gap-2 rounded bg-white/[0.03] px-2 py-1 text-[11px]"
                    >
                      <span className="truncate font-medium text-zinc-200">
                        {s.subject_code ? `${s.subject_code} · ` : ''}
                        {s.subject_name}
                      </span>
                      <span className="shrink-0 font-mono text-[10px] text-zinc-400">
                        {formatTime12(s.start_time)}–{formatTime12(s.end_time)}
                      </span>
                    </div>
                  ))}
              </div>
            )}
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-medium text-zinc-400">
              Reason / Note (optional)
            </label>
            <input
              type="text"
              placeholder="e.g. Makeup for Wednesday holiday"
              value={satForm.note}
              onChange={(e) => setSatForm({ ...satForm, note: e.target.value })}
              className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 text-xs text-zinc-100"
            />
          </div>

          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={() => setShowSatModal(false)}
              className="rounded-lg px-3 py-1.5 text-xs text-zinc-400 hover:bg-white/[0.05]"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-lg bg-sky-400 px-4 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-sky-300"
            >
              Allocate to {satForm.date || 'Saturday'}
            </button>
          </div>
        </form>

        {dayOverrides.length > 0 && (
          <div className="mt-4 border-t border-white/[0.08] pt-3">
            <p className="mb-2 text-[11px] font-medium text-zinc-400">
              Active Saturday Allocations ({dayOverrides.length})
            </p>
            <div className="max-h-36 space-y-1.5 overflow-y-auto pr-1">
              {dayOverrides.map((ov) => (
                <div
                  key={ov.id}
                  className="flex items-center justify-between gap-2 rounded-lg border border-white/[0.07] bg-[#111115] px-3 py-1.5 text-xs"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-[11px] text-zinc-200">{ov.date}</span>
                      <span className="rounded bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-medium text-sky-300">
                        → {DAY_NAMES[ov.source_day_of_week]}
                      </span>
                    </div>
                    {ov.note && <p className="truncate text-[10px] text-zinc-500">{ov.note}</p>}
                  </div>
                  <button
                    type="button"
                    onClick={() => handleDeleteSatOverride(ov.date)}
                    title="Remove allocation"
                    className="rounded p-1 text-zinc-500 transition hover:bg-rose-500/15 hover:text-rose-300"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
