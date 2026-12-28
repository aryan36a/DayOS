import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Plus,
  Check,
  Trash2,
  Flame,
  Calendar,
  Search,
  AlertTriangle,
  Edit3,
  ExternalLink,
  BookOpen,
} from 'lucide-react';
import { api, todayISO } from '../lib/api';
import { Modal } from './Modal';
import type { Habit, Subject, TodoItem } from '../types';

interface TodosPageProps {
  semesterId: number;
  refreshSignal: number;
  onDataChanged: () => void;
}

const CATEGORIES = ['College', 'Assignments', 'Exams', 'Career', 'Personal', 'Finance'];
const PRIORITIES: { value: TodoItem['priority']; label: string; badge: string }[] = [
  { value: 'urgent', label: 'Urgent', badge: 'border-rose-500/30 bg-rose-500/10 text-rose-300' },
  { value: 'high', label: 'High', badge: 'border-amber-500/30 bg-amber-500/10 text-amber-300' },
  { value: 'medium', label: 'Medium', badge: 'border-white/[0.1] bg-white/[0.04] text-zinc-300' },
  { value: 'low', label: 'Low', badge: 'border-white/[0.06] bg-transparent text-zinc-500' },
];

export function TodosPage({ semesterId, refreshSignal, onDataChanged }: TodosPageProps) {
  const today = todayISO();
  const [todos, setTodos] = useState<TodoItem[]>([]);
  const [habits, setHabits] = useState<Habit[]>([]);
  const [subjects, setSubjects] = useState<Subject[]>([]);

  const [filter, setFilter] = useState<'open' | 'today' | 'overdue' | 'completed' | 'all'>('open');
  const [catFilter, setCatFilter] = useState('All');
  const [search, setSearch] = useState('');

  const [quickTitle, setQuickTitle] = useState('');
  const [quickDue, setQuickDue] = useState(today);
  const [quickPriority, setQuickPriority] = useState<TodoItem['priority']>('medium');
  const [quickCategory, setQuickCategory] = useState('College');
  const [quickSubjectId, setQuickSubjectId] = useState('');
  const [editing, setEditing] = useState<TodoItem | null>(null);
  const [habitTitle, setHabitTitle] = useState('');

  const load = useCallback(async () => {
    const [t, h, s] = await Promise.all([
      api.get<TodoItem[]>('/api/todos'),
      api.get<Habit[]>(`/api/habits?today=${today}`),
      api.get<Subject[]>(`/api/subjects?semesterId=${semesterId}`),
    ]);
    setTodos(t);
    setHabits(h);
    setSubjects(s);
  }, [semesterId, today]);

  useEffect(() => {
    load();
  }, [load, refreshSignal]);

  async function addTodo(e: React.FormEvent) {
    e.preventDefault();
    if (!quickTitle.trim()) return;
    await api.post('/api/todos', {
      title: quickTitle.trim(),
      dueDate: quickDue,
      priority: quickPriority,
      category: quickCategory,
      semesterId,
      subjectId: quickSubjectId ? Number(quickSubjectId) : null,
    });
    setQuickTitle('');
    await load();
    onDataChanged();
  }

  async function toggleTodo(item: TodoItem) {
    await api.patch(`/api/todos/${item.id}`, { completed: !item.completed });
    await load();
    onDataChanged();
  }

  async function deleteTodo(id: number) {
    await api.del(`/api/todos/${id}`);
    await load();
    onDataChanged();
  }

  async function saveEditTodo(e: React.FormEvent) {
    e.preventDefault();
    if (!editing) return;
    await api.patch(`/api/todos/${editing.id}`, {
      title: editing.title,
      notes: editing.notes,
      dueDate: editing.due_date,
      priority: editing.priority,
      category: editing.category,
      subjectId: editing.subject_id,
      resourceUrl: editing.resource_url || '',
    });
    setEditing(null);
    await load();
    onDataChanged();
  }

  async function addHabit(e: React.FormEvent) {
    e.preventDefault();
    if (!habitTitle.trim()) return;
    await api.post('/api/habits', { title: habitTitle.trim() });
    setHabitTitle('');
    await load();
    onDataChanged();
  }

  async function toggleHabit(id: number, date = today) {
    await api.post(`/api/habits/${id}/toggle`, { date });
    await load();
    onDataChanged();
  }

  async function deleteHabit(id: number) {
    await api.del(`/api/habits/${id}`);
    await load();
    onDataChanged();
  }

  const last7Days = useMemo(() => {
    const arr: string[] = [];
    const [y, m, d] = today.split('-').map(Number);
    for (let i = 6; i >= 0; i--) {
      const dt = new Date(y, m - 1, d - i);
      arr.push(
        `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`
      );
    }
    return arr;
  }, [today]);

  const filteredTodos = useMemo(() => {
    return todos.filter((t) => {
      if (filter === 'open' && t.completed) return false;
      if (filter === 'completed' && !t.completed) return false;
      if (filter === 'today' && (t.completed || t.due_date !== today)) return false;
      if (filter === 'overdue' && (t.completed || !t.due_date || t.due_date >= today)) return false;
      if (catFilter !== 'All' && t.category !== catFilter) return false;
      if (search.trim()) {
        const q = search.toLowerCase();
        if (
          !t.title.toLowerCase().includes(q) &&
          !(t.notes || '').toLowerCase().includes(q) &&
          !(t.subject_name || '').toLowerCase().includes(q)
        ) {
          return false;
        }
      }
      return true;
    });
  }, [todos, filter, catFilter, search, today]);

  const counts = useMemo(
    () => ({
      open: todos.filter((t) => !t.completed).length,
      today: todos.filter((t) => !t.completed && t.due_date === today).length,
      overdue: todos.filter((t) => !t.completed && t.due_date && t.due_date < today).length,
      completed: todos.filter((t) => t.completed).length,
    }),
    [todos, today]
  );

  return (
    <div className="space-y-5">
      {/* Daily Habits Strip */}
      <section className="rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-zinc-100">Daily Habits & Streaks</h2>
            <p className="text-xs text-zinc-500">Track your 7-day cadence.</p>
          </div>
          <form onSubmit={addHabit} className="flex gap-2">
            <input
              type="text"
              value={habitTitle}
              onChange={(e) => setHabitTitle(e.target.value)}
              placeholder="New habit (e.g. DSA 1 hr)"
              className="w-48 rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-1.5 text-xs text-zinc-100 placeholder-zinc-600 outline-none focus:border-white/30"
            />
            <button
              type="submit"
              className="inline-flex items-center gap-1 rounded-lg bg-zinc-100 px-3 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-white"
            >
              <Plus className="h-3.5 w-3.5" />
              Add
            </button>
          </form>
        </div>

        {habits.length === 0 ? (
          <p className="rounded-lg border border-dashed border-white/[0.08] py-5 text-center text-xs text-zinc-500">
            No daily habits yet. Add one above to start tracking streaks.
          </p>
        ) : (
          <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
            {habits.map((h) => {
              const dateSet = new Set(h.dates);
              return (
                <div
                  key={h.id}
                  className="flex flex-col justify-between gap-2.5 rounded-lg border border-white/[0.07] bg-[#111115] p-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <button
                      onClick={() => toggleHabit(h.id)}
                      className="flex min-w-0 items-center gap-2.5 text-left"
                    >
                      <span
                        className={`flex h-5 w-5 shrink-0 items-center justify-center rounded border transition ${
                          h.completedToday
                            ? 'border-emerald-500 bg-emerald-500 text-zinc-950'
                            : 'border-white/20 bg-transparent text-transparent hover:border-white/40'
                        }`}
                      >
                        <Check className="h-3 w-3" />
                      </span>
                      <span
                        className={`truncate text-xs font-medium ${
                          h.completedToday ? 'text-emerald-300' : 'text-zinc-200'
                        }`}
                      >
                        {h.title}
                      </span>
                    </button>

                    <div className="flex items-center gap-1.5">
                      <span className="inline-flex items-center gap-1 font-mono text-[11px] font-medium text-amber-300">
                        <Flame className="h-3 w-3" />
                        {h.streak}d
                      </span>
                      <button
                        onClick={() => deleteHabit(h.id)}
                        className="rounded p-1 text-zinc-600 hover:text-rose-400"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  </div>

                  <div className="flex items-center gap-1">
                    {last7Days.map((d) => {
                      const done = dateSet.has(d);
                      return (
                        <button
                          key={d}
                          onClick={() => toggleHabit(h.id, d)}
                          title={d}
                          className={`h-1.5 flex-1 rounded-full transition ${
                            done ? 'bg-emerald-400' : 'bg-white/[0.08] hover:bg-white/20'
                          }`}
                        />
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* To-Do List Section */}
      <section className="space-y-4 rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-sm font-semibold text-zinc-100">To-Do & Assignments</h2>
          <div className="relative">
            <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search tasks..."
              className="rounded-lg border border-white/[0.08] bg-[#111115] py-1.5 pl-8 pr-3 text-xs text-zinc-100 placeholder-zinc-600 outline-none focus:border-white/25"
            />
          </div>
        </div>

        {/* Quick Add Form */}
        <form
          onSubmit={addTodo}
          className="grid gap-2 rounded-lg border border-white/[0.07] bg-[#111115] p-3 sm:grid-cols-2 lg:grid-cols-12"
        >
          <input
            type="text"
            value={quickTitle}
            onChange={(e) => setQuickTitle(e.target.value)}
            placeholder="Add task, assignment, or exam prep..."
            className="min-h-[38px] rounded-lg border border-white/[0.08] bg-[#0b0b0e] px-3 py-1.5 text-xs text-zinc-100 placeholder-zinc-600 outline-none focus:border-white/25 sm:col-span-2 lg:col-span-4 lg:min-h-0"
          />
          <input
            type="date"
            value={quickDue}
            onChange={(e) => setQuickDue(e.target.value)}
            className="min-h-[38px] rounded-lg border border-white/[0.08] bg-[#0b0b0e] px-2.5 py-1.5 font-mono text-xs text-zinc-300 lg:col-span-2 lg:min-h-0"
          />
          <select
            value={quickPriority}
            onChange={(e) => setQuickPriority(e.target.value as TodoItem['priority'])}
            className="min-h-[38px] min-w-[100px] rounded-lg border border-white/[0.08] bg-[#0b0b0e] px-2.5 py-1.5 text-xs text-zinc-300 lg:col-span-2 lg:min-h-0 lg:min-w-0"
          >
            {PRIORITIES.map((p) => (
              <option key={p.value} value={p.value}>
                {p.label}
              </option>
            ))}
          </select>
          <select
            value={quickCategory}
            onChange={(e) => setQuickCategory(e.target.value)}
            className="min-h-[38px] rounded-lg border border-white/[0.08] bg-[#0b0b0e] px-2.5 py-1.5 text-xs text-zinc-300 lg:col-span-2 lg:min-h-0"
          >
            {CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
          <button
            type="submit"
            className="inline-flex min-h-[38px] items-center justify-center gap-1 rounded-lg bg-zinc-100 px-3 py-1.5 text-xs font-semibold text-zinc-950 transition hover:bg-white sm:col-span-2 lg:col-span-2 lg:min-h-0"
          >
            <Plus className="h-3.5 w-3.5" />
            Add Task
          </button>

          {subjects.length > 0 && (
            <div className="flex items-center gap-2 sm:col-span-2 lg:col-span-12">
              <span className="shrink-0 text-[11px] text-zinc-500">Subject:</span>
              <select
                value={quickSubjectId}
                onChange={(e) => setQuickSubjectId(e.target.value)}
                className="min-h-[34px] min-w-0 flex-1 rounded-md border border-white/[0.07] bg-[#0b0b0e] px-2 py-1 text-[11px] text-zinc-300 sm:flex-none lg:min-h-0"
              >
                <option value="">None</option>
                {subjects.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.code ? `${s.code} - ` : ''}
                    {s.name}
                  </option>
                ))}
              </select>
            </div>
          )}
        </form>

        {/* Filter Bar */}
        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
          <div
            data-no-swipe="true"
            className="no-scrollbar flex items-center gap-1 overflow-x-auto sm:flex-wrap"
          >
            {(
              [
                { key: 'open', label: `Open (${counts.open})` },
                { key: 'today', label: `Today (${counts.today})` },
                { key: 'overdue', label: `Overdue (${counts.overdue})` },
                { key: 'completed', label: `Done (${counts.completed})` },
                { key: 'all', label: 'All' },
              ] as const
            ).map((f) => (
              <button
                key={f.key}
                onClick={() => setFilter(f.key)}
                className={`min-h-[34px] shrink-0 whitespace-nowrap rounded-lg px-2.5 py-1 text-xs font-medium transition lg:min-h-0 ${
                  filter === f.key
                    ? 'bg-zinc-100 text-zinc-950'
                    : 'text-zinc-400 hover:bg-white/[0.05] hover:text-zinc-200'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>

          <select
            value={catFilter}
            onChange={(e) => setCatFilter(e.target.value)}
            className="min-h-[36px] w-full rounded-lg border border-white/[0.08] bg-[#111115] px-2.5 py-1 text-xs text-zinc-300 sm:w-auto lg:min-h-0"
          >
            <option value="All">All Categories</option>
            {CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </div>

        {/* Task List */}
        {filteredTodos.length === 0 ? (
          <p className="rounded-lg border border-dashed border-white/[0.08] py-10 text-center text-xs text-zinc-500">
            No tasks in this view.
          </p>
        ) : (
          <div className="divide-y divide-white/[0.06] overflow-hidden rounded-lg border border-white/[0.08] bg-[#08080a]">
            {filteredTodos.map((t) => {
              const pInfo = PRIORITIES.find((p) => p.value === t.priority) || PRIORITIES[2];
              const isOverdue = !t.completed && Boolean(t.due_date) && t.due_date < today;
              return (
                <div
                  key={t.id}
                  className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 transition hover:bg-white/[0.02]"
                >
                  <div className="flex min-w-0 flex-1 items-start gap-3">
                    <button
                      onClick={() => toggleTodo(t)}
                      className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded border transition ${
                        t.completed
                          ? 'border-emerald-500 bg-emerald-500 text-zinc-950'
                          : 'border-white/25 bg-transparent text-transparent hover:border-white/60'
                      }`}
                    >
                      <Check className="h-3 w-3" />
                    </button>

                    <div className="min-w-0">
                      <div
                        className={`text-xs font-medium ${
                          t.completed ? 'text-zinc-500 line-through' : 'text-zinc-100'
                        }`}
                      >
                        {t.title}
                      </div>
                      {t.notes && (
                        <p className="mt-0.5 line-clamp-1 text-[11px] text-zinc-400">
                          {t.notes}
                        </p>
                      )}
                      <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px]">
                        <span className={`rounded border px-1.5 py-0.5 font-medium ${pInfo.badge}`}>
                          {pInfo.label}
                        </span>
                        <span className="rounded border border-white/[0.07] bg-white/[0.03] px-1.5 py-0.5 text-zinc-400">
                          {t.category}
                        </span>
                        {t.subject_name && (
                          <span className="rounded border border-white/[0.07] px-1.5 py-0.5 font-mono text-zinc-300">
                            {t.subject_code || t.subject_name}
                          </span>
                        )}
                        {t.assignment_title && (
                          <span className="inline-flex items-center gap-1 rounded border border-indigo-400/25 bg-indigo-500/10 px-1.5 py-0.5 text-indigo-300">
                            <BookOpen className="h-2.5 w-2.5" />
                            {t.assignment_title}
                          </span>
                        )}
                        {t.resource_url && (
                          <a
                            href={t.resource_url}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 rounded border border-sky-500/25 bg-sky-500/10 px-1.5 py-0.5 text-sky-300 hover:bg-sky-500/20"
                          >
                            <ExternalLink className="h-2.5 w-2.5" />
                            Resource
                          </a>
                        )}
                        {t.due_date && (
                          <span
                            className={`inline-flex items-center gap-1 font-mono ${
                              isOverdue ? 'text-rose-400' : 'text-zinc-500'
                            }`}
                          >
                            {isOverdue ? (
                              <AlertTriangle className="h-2.5 w-2.5" />
                            ) : (
                              <Calendar className="h-2.5 w-2.5" />
                            )}
                            {t.due_date}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-1">
                    <button
                      onClick={() => setEditing(t)}
                      className="rounded p-1.5 text-zinc-500 hover:bg-white/[0.05] hover:text-zinc-200"
                    >
                      <Edit3 className="h-3.5 w-3.5" />
                    </button>
                    <button
                      onClick={() => deleteTodo(t.id)}
                      className="rounded p-1.5 text-zinc-500 hover:bg-white/[0.05] hover:text-rose-400"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Edit Task Modal */}
      <Modal open={Boolean(editing)} onClose={() => setEditing(null)} title="Edit Task">
        {editing && (
          <form onSubmit={saveEditTodo} className="space-y-3.5">
            <div>
              <label className="mb-1 block text-[11px] font-medium text-zinc-400">Title</label>
              <input
                type="text"
                required
                value={editing.title}
                onChange={(e) => setEditing({ ...editing, title: e.target.value })}
                className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 text-sm text-zinc-100"
              />
            </div>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
              <div>
                <label className="mb-1 block text-[11px] font-medium text-zinc-400">Due Date</label>
                <input
                  type="date"
                  value={editing.due_date}
                  onChange={(e) => setEditing({ ...editing, due_date: e.target.value })}
                  className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-2.5 py-2 text-xs text-zinc-100"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-medium text-zinc-400">Priority</label>
                <select
                  value={editing.priority}
                  onChange={(e) =>
                    setEditing({ ...editing, priority: e.target.value as TodoItem['priority'] })
                  }
                  className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-2.5 py-2 text-xs text-zinc-100"
                >
                  {PRIORITIES.map((p) => (
                    <option key={p.value} value={p.value}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-medium text-zinc-400">Category</label>
                <select
                  value={editing.category}
                  onChange={(e) => setEditing({ ...editing, category: e.target.value })}
                  className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-2.5 py-2 text-xs text-zinc-100"
                >
                  {CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-zinc-400">
                Resource URL
              </label>
              <input
                type="url"
                placeholder="https://..."
                value={editing.resource_url || ''}
                onChange={(e) => setEditing({ ...editing, resource_url: e.target.value })}
                className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 text-xs text-zinc-100"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-zinc-400">Notes</label>
              <textarea
                rows={3}
                value={editing.notes}
                onChange={(e) => setEditing({ ...editing, notes: e.target.value })}
                className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 text-sm text-zinc-100"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditing(null)}
                className="rounded-lg px-3 py-1.5 text-xs text-zinc-400 hover:bg-white/[0.05]"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="rounded-lg bg-zinc-100 px-4 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-white"
              >
                Save Task
              </button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
}
