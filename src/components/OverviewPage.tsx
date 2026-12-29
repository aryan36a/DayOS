import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Check,
  X,
  Ban,
  Upload,
  Plus,
  Flame,
  AlertTriangle,
  ArrowRight,
  GraduationCap,
  Wallet,
  Target,
  CheckSquare,
  Moon,
  Sun,
  FolderOpen,
  Paperclip,
  User,
  ArrowLeftRight,
} from 'lucide-react';
import { api, currentMonthISO, DAY_NAMES, formatINR, formatTime12, todayISO } from '../lib/api';
import { computeAggregateAttendance } from '../lib/attendance';
import { ProgressRing } from './ProgressRing';
import { MissedReasonModal } from './MissedReasonModal';
import { ReplaceLectureModal } from './ReplaceLectureModal';
import type {
  AppSettings,
  Assignment,
  DailyScheduleItem,
  DayOverrideInfo,
  Goal,
  Habit,
  OverviewResponse,
  PageKey,
  SemestersResponse,
  SleepSummaryResponse,
  Subject,
  TodoItem,
  Transaction,
  TransactionsResponse,
} from '../types';

interface OverviewPageProps {
  settings: AppSettings;
  semesterId: number;
  semestersData: SemestersResponse;
  onNavigate: (p: PageKey) => void;
  onOpenUpload: () => void;
  refreshSignal: number;
  onDataChanged: () => void;
}

export function OverviewPage({
  settings,
  semesterId,
  semestersData,
  onNavigate,
  onOpenUpload,
  refreshSignal,
  onDataChanged,
}: OverviewPageProps) {
  const today = todayISO();
  const month = currentMonthISO();

  const [daily, setDaily] = useState<DailyScheduleItem[]>([]);
  const [dailyOverride, setDailyOverride] = useState<DayOverrideInfo | null>(null);
  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [todos, setTodos] = useState<TodoItem[]>([]);
  const [habits, setHabits] = useState<Habit[]>([]);
  const [goals, setGoals] = useState<Goal[]>([]);
  const [assignments, setAssignments] = useState<Assignment[]>([]);
  const [sleepData, setSleepData] = useState<SleepSummaryResponse | null>(null);
  const [txData, setTxData] = useState<TransactionsResponse>({
    transactions: [],
    summary: { totalExpense: 0, totalIncome: 0, byCategory: {}, byDay: {} },
  });

  const [quickTask, setQuickTask] = useState('');
  const [quickExpTitle, setQuickExpTitle] = useState('');
  const [quickExpAmt, setQuickExpAmt] = useState('');
  const [expSaving, setExpSaving] = useState(false);
  const [expFeedback, setExpFeedback] = useState('');
  const [expError, setExpError] = useState('');
  const [attError, setAttError] = useState('');
  const [missedTarget, setMissedTarget] = useState<DailyScheduleItem | null>(null);
  const [replaceTarget, setReplaceTarget] = useState<DailyScheduleItem | null>(null);
  const loadSeqRef = useRef(0);

  const load = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    const res = await api.get<OverviewResponse>(
      `/api/overview?semesterId=${semesterId}&date=${today}&month=${month}`
    );
    if (seq !== loadSeqRef.current) return;
    setDaily(res.daily.items);
    setDailyOverride(res.daily.override || null);
    setSubjects(res.subjects);
    setTodos(res.todos);
    setHabits(res.habits);
    setGoals(res.goals);
    setTxData(res.transactions);
    setSleepData(res.sleep);
    setAssignments(res.assignments);
  }, [semesterId, today, month]);

  useEffect(() => {
    load();
  }, [load, refreshSignal]);

  async function markClass(
    item: DailyScheduleItem,
    status: 'attended' | 'missed' | 'cancelled',
    reasonOverride?: string
  ) {
    if (status === 'missed' && item.status !== 'missed' && reasonOverride === undefined) {
      setMissedTarget(item);
      return;
    }
    const next = item.status === status && reasonOverride === undefined ? 'unmarked' : status;
    const nextNote =
      reasonOverride !== undefined ? reasonOverride : next === 'cancelled' ? item.note || 'Cancelled' : '';
    const matchesItem = (x: DailyScheduleItem) =>
      item.slotId !== null ? x.slotId === item.slotId : item.logId !== null && x.logId === item.logId;

    setAttError('');
    setDaily((prev) =>
      prev.map((x) => (matchesItem(x) ? { ...x, status: next, note: nextNote } : x))
    );

    try {
      await api.post('/api/attendance/mark', {
        semesterId,
        subjectId: item.subjectId,
        slotId: item.slotId,
        logId: item.logId,
        date: today,
        startTime: item.startTime,
        endTime: item.endTime,
        slotType: item.slotType,
        room: item.room,
        status: next,
        isExtra: item.isExtra,
        note: nextNote,
      });
      await load();
      onDataChanged();
    } catch (error) {
      setAttError(error instanceof Error ? error.message : 'Failed to update attendance');
      await load();
    }
  }

  async function addQuickTask(e: React.FormEvent) {
    e.preventDefault();
    if (!quickTask.trim()) return;
    await api.post('/api/todos', {
      title: quickTask.trim(),
      dueDate: today,
      priority: 'medium',
      category: 'College',
      semesterId,
    });
    setQuickTask('');
    await load();
    onDataChanged();
  }

  async function toggleTodo(t: TodoItem) {
    await api.patch(`/api/todos/${t.id}`, { completed: !t.completed });
    await load();
    onDataChanged();
  }

  async function toggleHabit(id: number) {
    await api.post(`/api/habits/${id}/toggle`, { date: today });
    await load();
    onDataChanged();
  }

  async function addQuickExpense(e: React.FormEvent) {
    e.preventDefault();
    setExpError('');
    setExpFeedback('');
    const title = quickExpTitle.trim();
    const amt = Number(quickExpAmt);
    if (!title || !Number.isFinite(amt) || amt <= 0) {
      setExpError('Enter an item name and positive amount.');
      return;
    }
    setExpSaving(true);
    try {
      const created = await api.post<Transaction>('/api/transactions', {
        type: 'expense',
        title,
        amount: amt,
        category: 'Food & Mess',
        paymentMode: 'UPI',
        date: today,
      });
      setQuickExpTitle('');
      setQuickExpAmt('');
      setExpFeedback(`Added "${created.title}" (${formatINR(created.amount, settings.currencySymbol || '₹')})`);
      setTxData((prev) => ({
        transactions: [created, ...prev.transactions],
        summary: {
          ...prev.summary,
          totalExpense: Math.round((prev.summary.totalExpense + Number(created.amount)) * 100) / 100,
          byCategory: {
            ...prev.summary.byCategory,
            [created.category]: (prev.summary.byCategory[created.category] || 0) + Number(created.amount),
          },
          byDay: {
            ...prev.summary.byDay,
            [created.date]: (prev.summary.byDay[created.date] || 0) + Number(created.amount),
          },
        },
      }));
      load();
      onDataChanged();
    } catch (error) {
      setExpError(error instanceof Error ? error.message : 'Failed to add expense');
    } finally {
      setExpSaving(false);
    }
  }

  async function toggleSleepNow() {
    await api.post('/api/sleep/toggle');
    await load();
    onDataChanged();
  }

  const aggregate = computeAggregateAttendance(subjects, settings.defaultAttendanceTarget || 75);
  const lowSubjects = subjects
    .filter((s) => s.stats.conducted > 0 && s.stats.percentage < aggregate.targetPct)
    .sort((a, b) => a.stats.percentage - b.stats.percentage);

  const openTodos = todos.filter((t) => !t.completed).slice(0, 5);
  const openAssignments = assignments
    .filter((a) => a.status === 'pending' || a.status === 'in_progress')
    .slice(0, 4);
  const spotlightGoals = goals.filter((g) => g.status !== 'completed').slice(0, 3);
  const sym = settings.currencySymbol || '₹';
  const spent = txData.summary.totalExpense;
  const budget = settings.monthlyBudget || 0;
  const budgetPct = budget > 0 ? Math.min(100, Math.round((spent / budget) * 100)) : 0;

  const prettyDate = new Date().toLocaleDateString('en-IN', {
    weekday: 'long',
    month: 'short',
    day: 'numeric',
  });

  return (
    <div className="space-y-5">
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-white/[0.08] pb-5">
        <div>
          <div className="font-mono text-[11px] uppercase tracking-wider text-zinc-500">
            {prettyDate} · Semester {semestersData.activeSemester} / {semestersData.totalSemesters}
          </div>
          <h1 className="mt-1 text-xl font-semibold tracking-tight text-zinc-100">
            Welcome back, {settings.userName}
          </h1>
          <p className="mt-0.5 text-xs text-zinc-500">
            {daily.length > 0
              ? `${daily.length} lecture(s) scheduled today.`
              : 'No lectures scheduled today — upload your timetable or track tasks below.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={onOpenUpload}
            className="inline-flex items-center gap-1.5 rounded-lg bg-zinc-100 px-3.5 py-1.5 text-xs font-semibold text-zinc-950 transition hover:bg-white"
          >
            <Upload className="h-3.5 w-3.5" />
            Upload Timetable
          </button>
          <button
            onClick={() => onNavigate('semesters')}
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.1] bg-[#0b0b0e] px-3 py-1.5 font-mono text-xs text-zinc-300 transition hover:border-white/20"
          >
            {semestersData.completedCount}/{semestersData.totalSemesters} Sems Done
          </button>
        </div>
      </div>

      {/* 4 Summary Cards */}
      <div className="grid grid-cols-2 gap-2.5 sm:gap-3 xl:grid-cols-4">
        <button
          onClick={() => onNavigate('college')}
          className="col-span-2 flex min-w-0 items-center justify-between gap-3 rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-4 text-left transition hover:border-white/20 sm:col-span-1"
        >
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-[11px] text-zinc-500">
              <GraduationCap className="h-3.5 w-3.5 shrink-0" />
              Sem {semesterId} Attendance
            </div>
            <div className="mt-1.5 font-mono text-xl font-semibold tabular-nums text-zinc-100">
              {aggregate.conducted > 0 ? `${aggregate.percentage}%` : '—'}
            </div>
            <div className="mt-1 truncate text-[11px] text-zinc-500">
              {aggregate.conducted === 0 ? (
                `${subjects.length} subjects · ${aggregate.targetPct}% target`
              ) : aggregate.mustAttend > 0 ? (
                <span className="text-rose-400">
                  Attend next {aggregate.mustAttend} for {aggregate.targetPct}%
                </span>
              ) : (
                <span className="text-emerald-400">Safe · skip {aggregate.canSkip}</span>
              )}
            </div>
          </div>
          <ProgressRing
            percentage={aggregate.percentage}
            color={aggregate.percentage >= aggregate.targetPct ? '#34d399' : '#fb7185'}
            size={48}
          />
        </button>

        <button
          onClick={() => onNavigate('todos')}
          className="min-w-0 rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-4 text-left transition hover:border-white/20"
        >
          <div className="flex items-center gap-1.5 text-[11px] text-zinc-500">
            <CheckSquare className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">Pending Tasks</span>
          </div>
          <div className="mt-1.5 font-mono text-xl font-semibold tabular-nums text-zinc-100">
            {todos.filter((t) => !t.completed).length}
          </div>
          <div className="mt-1 truncate text-[11px] text-zinc-500">
            {habits.filter((h) => h.completedToday).length}/{habits.length} habits today
          </div>
        </button>

        <button
          onClick={() => onNavigate('goals')}
          className="min-w-0 rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-4 text-left transition hover:border-white/20"
        >
          <div className="flex items-center gap-1.5 text-[11px] text-zinc-500">
            <Target className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">Active Goals</span>
          </div>
          <div className="mt-1.5 font-mono text-xl font-semibold tabular-nums text-zinc-100">
            {goals.filter((g) => g.status === 'active').length}
          </div>
          <div className="mt-1 truncate text-[11px] text-zinc-500">
            {goals.filter((g) => g.status === 'completed').length} completed
          </div>
        </button>

        <button
          onClick={() => onNavigate('expenses')}
          className="col-span-2 min-w-0 rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-4 text-left transition hover:border-white/20 sm:col-span-1"
        >
          <div className="flex items-center gap-1.5 text-[11px] text-zinc-500">
            <Wallet className="h-3.5 w-3.5 shrink-0" />
            Monthly Spend
          </div>
          <div className="mt-1.5 font-mono text-xl font-semibold tabular-nums text-zinc-100">
            {formatINR(spent, sym)}
          </div>
          <div className="mt-1 truncate text-[11px] text-zinc-500">
            {budgetPct}% of {formatINR(budget, sym)}
          </div>
        </button>
      </div>

      {/* Main 2-Column Cockpit */}
      <div className="grid gap-4 lg:grid-cols-12">
        <div className="min-w-0 space-y-4 lg:col-span-7">
          {/* Today's Lectures */}
          <section className="rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-3.5 sm:p-4">
            <div className="mb-3 flex items-center justify-between gap-2">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                  Today's Schedule
                </h2>
                {dailyOverride && (
                  <span className="rounded bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-medium text-sky-300">
                    Following {DAY_NAMES[dailyOverride.sourceDayOfWeek]}
                  </span>
                )}
              </div>
              <button
                onClick={() => onNavigate('college')}
                className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-zinc-300 hover:text-white"
              >
                Full Timetable <ArrowRight className="h-3 w-3" />
              </button>
            </div>

            {attError && (
              <div className="mb-2.5 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-1.5 text-[11px] text-rose-300">
                {attError}
              </div>
            )}

            {daily.length === 0 ? (
              <div className="rounded-lg border border-dashed border-white/[0.08] p-6 text-center text-xs text-zinc-500">
                No lectures scheduled for today.{' '}
                <button onClick={onOpenUpload} className="text-zinc-200 underline underline-offset-2">
                  Upload Sem {semesterId} timetable
                </button>
              </div>
            ) : (
              <div className="divide-y divide-white/[0.06] overflow-hidden rounded-lg border border-white/[0.06] bg-[#111115]">
                {daily.map((item, idx) => (
                  <div
                    key={`${item.slotId ?? 'x'}-${idx}`}
                    className="flex items-center justify-between gap-2.5 px-3 py-2.5"
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-2.5">
                      <div
                        className="h-7 w-1 shrink-0 rounded-full"
                        style={{ backgroundColor: item.subjectColor }}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 truncate text-xs font-medium text-zinc-100">
                          <span className="truncate">
                            {item.subjectCode ? `${item.subjectCode} · ` : ''}
                            {item.subjectName}
                          </span>
                          {item.isReplaced && (
                            <span
                              title={`Replaced ${item.originalSubjectCode ? `${item.originalSubjectCode} · ` : ''}${item.originalSubjectName || ''}${item.replaceNote ? ` (${item.replaceNote})` : ''}`}
                              className="shrink-0 rounded bg-sky-500/15 px-1.5 py-0.5 text-[9px] font-medium text-sky-300"
                            >
                              was {item.originalSubjectCode || item.originalSubjectName}
                            </span>
                          )}
                        </div>
                        <div className="truncate font-mono text-[10px] text-zinc-500">
                          {formatTime12(item.startTime)}
                          {item.endTime ? `–${formatTime12(item.endTime)}` : ''} · {item.slotType}
                          {item.room ? ` · ${item.room}` : ''}
                        </div>
                        {item.instructor && (
                          <div className="mt-0.5 flex items-center gap-1 text-[11px] text-zinc-400">
                            <User className="h-3 w-3 shrink-0 text-zinc-500" />
                            <span className="truncate">{item.instructor}</span>
                          </div>
                        )}
                      </div>
                    </div>

                    {item.isExam ? (
                      <div className="flex shrink-0 items-center gap-1.5">
                        <span className="rounded border border-indigo-400/30 bg-indigo-500/15 px-2 py-0.5 font-mono text-[10px] font-semibold text-indigo-300">
                          EXAM · {item.examType}
                        </span>
                        {item.obtainedMarks !== null && item.obtainedMarks !== undefined && (
                          <span className="rounded border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] text-emerald-300">
                            {item.obtainedMarks}/{item.maxMarks}
                          </span>
                        )}
                      </div>
                    ) : (
                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          onClick={() => markClass(item, 'attended')}
                          title="Attended"
                          className={`rounded-md p-1.5 transition ${
                            item.status === 'attended'
                              ? 'bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-500/40'
                              : 'bg-white/[0.04] text-zinc-500 hover:text-emerald-300'
                          }`}
                        >
                          <Check className="h-3.5 w-3.5" />
                        </button>
                        <button
                          onClick={() => markClass(item, 'missed')}
                          title="Missed"
                          className={`rounded-md p-1.5 transition ${
                            item.status === 'missed'
                              ? 'bg-rose-500/20 text-rose-300 ring-1 ring-rose-500/40'
                              : 'bg-white/[0.04] text-zinc-500 hover:text-rose-300'
                          }`}
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                        <button
                          onClick={() => markClass(item, 'cancelled')}
                          title="Cancelled"
                          className={`rounded-md p-1.5 transition ${
                            item.status === 'cancelled'
                              ? 'bg-white/15 text-zinc-200'
                              : 'bg-white/[0.04] text-zinc-500 hover:text-zinc-200'
                          }`}
                        >
                          <Ban className="h-3.5 w-3.5" />
                        </button>
                        {item.slotId !== null && (
                          <button
                            type="button"
                            onClick={() => setReplaceTarget(item)}
                            title={item.isReplaced ? 'Edit replacement for today' : 'Replace subject for today'}
                            className={`rounded-md p-1.5 transition ${
                              item.isReplaced
                                ? 'bg-sky-500/20 text-sky-300 ring-1 ring-sky-500/40'
                                : 'bg-white/[0.04] text-zinc-500 hover:text-sky-300'
                            }`}
                          >
                            <ArrowLeftRight className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Aggregate Attendance Recovery Alert */}
          {aggregate.conducted > 0 && aggregate.mustAttend > 0 && (
            <section className="rounded-xl border border-rose-500/30 bg-rose-500/[0.06] p-4">
              <div className="mb-2 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-semibold text-rose-300">
                  <AlertTriangle className="h-3.5 w-3.5" />
                  Aggregate Attendance Below {aggregate.targetPct}%
                </div>
                <span className="font-mono text-[11px] font-semibold text-rose-300">
                  Attend next {aggregate.mustAttend} straight
                </span>
              </div>
              <p className="text-xs text-zinc-400">
                Overall: {aggregate.attended}/{aggregate.conducted} classes ({aggregate.percentage}%).
                {lowSubjects.length > 0 &&
                  ` Lowest: ${lowSubjects
                    .slice(0, 3)
                    .map((s) => `${s.code || s.name} (${s.stats.percentage}%)`)
                    .join(', ')}.`}
              </p>
            </section>
          )}

          {/* Upcoming Assignments */}
          <section className="rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-3.5 sm:p-4">
            <div className="mb-3 flex items-center justify-between gap-2">
              <h2 className="flex min-w-0 items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-zinc-400">
                <FolderOpen className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">Open Assignments</span>
              </h2>
              <button
                onClick={() => onNavigate('assignments')}
                className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-zinc-300 hover:text-white"
              >
                Tracker &amp; Files <ArrowRight className="h-3 w-3" />
              </button>
            </div>
            {openAssignments.length === 0 ? (
              <p className="text-xs text-zinc-500">
                No pending assignments. Upload assignments & subject docs in the Assignments tab.
              </p>
            ) : (
              <div className="space-y-1.5">
                {openAssignments.map((a) => {
                  const isOverdue = Boolean(a.due_date) && a.due_date < today;
                  return (
                    <button
                      key={a.id}
                      onClick={() => onNavigate('assignments')}
                      className="flex w-full min-w-0 items-center justify-between gap-2 rounded-lg border border-white/[0.06] bg-[#111115] px-3 py-2 text-left text-xs transition hover:border-white/15"
                    >
                      <div className="flex min-w-0 flex-1 items-center gap-2">
                        <span
                          className="h-2 w-2 shrink-0 rounded-full"
                          style={{ backgroundColor: a.subject_color }}
                        />
                        <span className="shrink-0 font-mono text-[10px] text-zinc-400">
                          {a.subject_code || a.subject_name}
                        </span>
                        <span className="min-w-0 truncate font-medium text-zinc-200">{a.title}</span>
                      </div>
                      <div className="flex shrink-0 items-center gap-2 font-mono text-[10px]">
                        {a.fileCount > 0 && (
                          <span className="inline-flex items-center gap-0.5 text-zinc-400">
                            <Paperclip className="h-2.5 w-2.5" />
                            {a.fileCount}
                          </span>
                        )}
                        {a.due_date && (
                          <span className={isOverdue ? 'text-rose-400' : 'text-zinc-500'}>
                            {a.due_date}
                          </span>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </section>

          {/* Goal Spotlight */}
          <section className="rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-3.5 sm:p-4">
            <div className="mb-3 flex items-center justify-between gap-2">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                Goal Spotlight
              </h2>
              <button
                onClick={() => onNavigate('goals')}
                className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-zinc-300 hover:text-white"
              >
                All Goals <ArrowRight className="h-3 w-3" />
              </button>
            </div>
            {spotlightGoals.length === 0 ? (
              <p className="text-xs text-zinc-500">
                No active goals yet. Set Short-Term, Sem 6, and Long-Term targets.
              </p>
            ) : (
              <div className="space-y-2">
                {spotlightGoals.map((g) => (
                  <div key={g.id} className="rounded-lg border border-white/[0.06] bg-[#111115] p-3">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="min-w-0 flex-1 truncate font-medium text-zinc-200">
                        {g.title}
                      </span>
                      <span className="shrink-0 font-mono text-zinc-300">{g.progress}%</span>
                    </div>
                    <div className="mt-2 h-1 w-full overflow-hidden rounded-full bg-white/[0.07]">
                      <div
                        className="h-full rounded-full bg-zinc-100"
                        style={{ width: `${g.progress}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>

        {/* Right Column */}
        <div className="min-w-0 space-y-4 lg:col-span-5">
          {/* Quick To-Do */}
          <section className="rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-3.5 sm:p-4">
            <div className="mb-3 flex items-center justify-between gap-2">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                Top Tasks
              </h2>
              <button
                onClick={() => onNavigate('todos')}
                className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-zinc-300 hover:text-white"
              >
                Open List <ArrowRight className="h-3 w-3" />
              </button>
            </div>

            <form onSubmit={addQuickTask} className="mb-3 flex gap-1.5">
              <input
                type="text"
                value={quickTask}
                onChange={(e) => setQuickTask(e.target.value)}
                placeholder="Quick add task..."
                className="min-w-0 flex-1 rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-1.5 text-xs text-zinc-100 placeholder-zinc-600 outline-none focus:border-white/25"
              />
              <button
                type="submit"
                className="shrink-0 rounded-lg bg-zinc-100 px-2.5 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-white"
              >
                <Plus className="h-3.5 w-3.5" />
              </button>
            </form>

            {openTodos.length === 0 ? (
              <p className="py-3 text-center text-xs text-zinc-600">All caught up.</p>
            ) : (
              <div className="space-y-1.5">
                {openTodos.map((t) => (
                  <button
                    key={t.id}
                    onClick={() => toggleTodo(t)}
                    className="flex w-full min-w-0 items-center gap-2.5 rounded-lg border border-white/[0.06] bg-[#111115] px-3 py-2 text-left text-xs transition hover:border-white/15"
                  >
                    <span className="h-3.5 w-3.5 shrink-0 rounded border border-white/25" />
                    <span className="min-w-0 flex-1 truncate text-zinc-200">{t.title}</span>
                    {t.due_date && (
                      <span className="shrink-0 font-mono text-[10px] text-zinc-500">
                        {t.due_date}
                      </span>
                    )}
                  </button>
                ))}
              </div>
            )}
          </section>

          {/* Daily Habits */}
          <section className="rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-3.5 sm:p-4">
            <h2 className="mb-3 text-xs font-semibold uppercase tracking-wider text-zinc-400">
              Today's Habits
            </h2>
            {habits.length === 0 ? (
              <p className="text-xs text-zinc-500">Add habits in the To-Do tab to track streaks.</p>
            ) : (
              <div className="space-y-1.5">
                {habits.map((h) => (
                  <button
                    key={h.id}
                    onClick={() => toggleHabit(h.id)}
                    className="flex w-full min-w-0 items-center justify-between gap-2 rounded-lg border border-white/[0.06] bg-[#111115] px-3 py-2 text-xs transition hover:border-white/15"
                  >
                    <span className="flex min-w-0 flex-1 items-center gap-2">
                      <span
                        className={`flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded border ${
                          h.completedToday
                            ? 'border-emerald-500 bg-emerald-500 text-zinc-950'
                            : 'border-white/25 text-transparent'
                        }`}
                      >
                        <Check className="h-2.5 w-2.5" />
                      </span>
                      <span
                        className={`truncate ${
                          h.completedToday ? 'text-emerald-300' : 'text-zinc-200'
                        }`}
                      >
                        {h.title}
                      </span>
                    </span>
                    <span className="inline-flex shrink-0 items-center gap-1 font-mono text-[11px] text-amber-300">
                      <Flame className="h-3 w-3" />
                      {h.streak}d
                    </span>
                  </button>
                ))}
              </div>
            )}
          </section>

          {/* Sleep Pulse Quick Toggle */}
          <section className="flex items-center justify-between gap-3 rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-3.5 sm:p-4">
            <button
              onClick={() => onNavigate('sleep')}
              className="flex min-w-0 items-center gap-2.5 text-left"
            >
              {sleepData?.activeSession ? (
                <Moon className="h-4 w-4 shrink-0 text-indigo-300" />
              ) : (
                <Sun className="h-4 w-4 shrink-0 text-zinc-400" />
              )}
              <div className="min-w-0">
                <div className="text-xs font-semibold text-zinc-100">
                  {sleepData?.activeSession ? 'Sleeping Now' : 'Sleep Tracker'}
                </div>
                <div className="truncate font-mono text-[10px] text-zinc-500">
                  {sleepData?.stats.avgDurationMins
                    ? `14d avg: ${Math.floor(sleepData.stats.avgDurationMins / 60)}h ${sleepData.stats.avgDurationMins % 60}m`
                    : 'Tap before bed & on wakeup'}
                </div>
              </div>
            </button>
            <button
              onClick={toggleSleepNow}
              className="shrink-0 rounded-lg bg-zinc-100 px-3 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-white"
            >
              {sleepData?.activeSession ? 'Woke Up' : 'Sleep'}
            </button>
          </section>

          {/* Quick Expense Log */}
          <section className="rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-3.5 sm:p-4">
            <div className="mb-3 flex items-center justify-between gap-2">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                Quick Expense ({sym})
              </h2>
              <button
                onClick={() => onNavigate('expenses')}
                className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-zinc-300 hover:text-white"
              >
                Ledger <ArrowRight className="h-3 w-3" />
              </button>
            </div>
            <form onSubmit={addQuickExpense} className="flex gap-1.5">
              <input
                type="text"
                value={quickExpTitle}
                onChange={(e) => {
                  setQuickExpTitle(e.target.value);
                  if (expError) setExpError('');
                }}
                placeholder="Item (e.g. Chai)"
                disabled={expSaving}
                className="min-w-0 flex-1 rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-1.5 text-xs text-zinc-100 placeholder-zinc-600 disabled:opacity-60"
              />
              <input
                type="number"
                min="0.01"
                step="0.01"
                value={quickExpAmt}
                onChange={(e) => {
                  setQuickExpAmt(e.target.value);
                  if (expError) setExpError('');
                }}
                placeholder={sym}
                disabled={expSaving}
                className="w-16 shrink-0 rounded-lg border border-white/[0.09] bg-[#111115] px-2 py-1.5 font-mono text-xs text-zinc-100 placeholder-zinc-600 disabled:opacity-60 sm:w-20 sm:px-2.5"
              />
              <button
                type="submit"
                disabled={expSaving}
                className="shrink-0 rounded-lg bg-zinc-100 px-3 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-white disabled:opacity-50"
              >
                {expSaving ? '...' : 'Add'}
              </button>
            </form>
            {expError && <p className="mt-2 text-[11px] text-rose-400">{expError}</p>}
            {expFeedback && <p className="mt-2 text-[11px] text-emerald-400">{expFeedback}</p>}
            {txData.transactions.length > 0 && (
              <div className="mt-3 space-y-1 border-t border-white/[0.06] pt-2.5">
                {txData.transactions.slice(0, 3).map((t) => (
                  <div key={t.id} className="flex items-center justify-between gap-2 text-[11px]">
                    <span className="min-w-0 truncate text-zinc-300">
                      {t.title}{' '}
                      <span className="font-mono text-[10px] text-zinc-500">· {t.date}</span>
                    </span>
                    <span
                      className={`shrink-0 font-mono font-medium tabular-nums ${
                        t.type === 'income' ? 'text-emerald-400' : 'text-zinc-200'
                      }`}
                    >
                      {t.type === 'income' ? '+' : '-'}
                      {formatINR(t.amount, sym)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>

      <MissedReasonModal
        open={Boolean(missedTarget)}
        subjectLabel={
          missedTarget
            ? `${missedTarget.subjectCode ? `${missedTarget.subjectCode} · ` : ''}${missedTarget.subjectName}`
            : ''
        }
        initialReason={missedTarget?.note || ''}
        onClose={() => setMissedTarget(null)}
        onConfirm={async (reason) => {
          if (!missedTarget) return;
          const item = missedTarget;
          setMissedTarget(null);
          await markClass(item, 'missed', reason);
        }}
      />

      <ReplaceLectureModal
        open={Boolean(replaceTarget)}
        semesterId={semesterId}
        date={today}
        item={replaceTarget}
        subjects={subjects}
        onClose={() => setReplaceTarget(null)}
        onSaved={async () => {
          await load();
          onDataChanged();
        }}
      />
    </div>
  );
}
