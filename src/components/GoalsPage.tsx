import React, { useCallback, useEffect, useState } from 'react';
import { Target, Plus, Check, Trash2, Pin, Calendar, Flag, ChevronRight } from 'lucide-react';
import { api } from '../lib/api';
import { Modal } from './Modal';
import type { Goal, Semester } from '../types';

interface GoalsPageProps {
  semesters: Semester[];
  activeSemester: number;
  refreshSignal: number;
  onDataChanged: () => void;
}

const HORIZONS: { key: Goal['horizon']; label: string; subtitle: string }[] = [
  { key: 'short', label: 'Short-Term', subtitle: 'Week / Month' },
  { key: 'mid', label: 'Mid-Term', subtitle: 'Semester / 3–6m' },
  { key: 'long', label: 'Long-Term', subtitle: 'Degree / 1+ Yr' },
];

const GOAL_CATEGORIES = ['Academic', 'Career & Placements', 'Skill', 'Fitness', 'Financial', 'Personal'];

export function GoalsPage({
  semesters,
  activeSemester,
  refreshSignal,
  onDataChanged,
}: GoalsPageProps) {
  const [goals, setGoals] = useState<Goal[]>([]);
  const [horizonFilter, setHorizonFilter] = useState<'all' | Goal['horizon']>('all');
  const [showModal, setShowModal] = useState(false);

  const [form, setForm] = useState({
    title: '',
    description: '',
    horizon: 'short' as Goal['horizon'],
    category: 'Academic',
    semesterId: String(activeSemester),
    targetDate: '',
    pinned: true,
    milestonesText: '',
  });

  const [newMilestoneByGoal, setNewMilestoneByGoal] = useState<Record<number, string>>({});

  const load = useCallback(async () => {
    const data = await api.get<Goal[]>('/api/goals');
    setGoals(data);
  }, []);

  useEffect(() => {
    load();
  }, [load, refreshSignal]);

  async function handleCreateGoal(e: React.FormEvent) {
    e.preventDefault();
    if (!form.title.trim()) return;
    const milestones = form.milestonesText
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);

    await api.post('/api/goals', {
      title: form.title.trim(),
      description: form.description,
      horizon: form.horizon,
      category: form.category,
      semesterId: form.semesterId ? Number(form.semesterId) : null,
      targetDate: form.targetDate,
      pinned: form.pinned,
      milestones,
    });
    setForm({
      title: '',
      description: '',
      horizon: 'short',
      category: 'Academic',
      semesterId: String(activeSemester),
      targetDate: '',
      pinned: true,
      milestonesText: '',
    });
    setShowModal(false);
    await load();
    onDataChanged();
  }

  async function togglePin(goal: Goal) {
    await api.patch(`/api/goals/${goal.id}`, { pinned: !goal.pinned });
    await load();
    onDataChanged();
  }

  async function updateProgress(goal: Goal, progress: number) {
    await api.patch(`/api/goals/${goal.id}`, { progress });
    await load();
    onDataChanged();
  }

  async function deleteGoal(id: number) {
    await api.del(`/api/goals/${id}`);
    await load();
    onDataChanged();
  }

  async function addMilestone(goalId: number) {
    const title = (newMilestoneByGoal[goalId] || '').trim();
    if (!title) return;
    await api.post(`/api/goals/${goalId}/milestones`, { title });
    setNewMilestoneByGoal((prev) => ({ ...prev, [goalId]: '' }));
    await load();
    onDataChanged();
  }

  async function toggleMilestone(milestoneId: number, current: number) {
    await api.patch(`/api/milestones/${milestoneId}`, { completed: current ? 0 : 1 });
    await load();
    onDataChanged();
  }

  async function deleteMilestone(milestoneId: number) {
    await api.del(`/api/milestones/${milestoneId}`);
    await load();
    onDataChanged();
  }

  const visibleGoals =
    horizonFilter === 'all' ? goals : goals.filter((g) => g.horizon === horizonFilter);

  return (
    <div className="space-y-5">
      {/* Horizon Summary */}
      <div className="grid gap-3 md:grid-cols-3">
        {HORIZONS.map((h) => {
          const list = goals.filter((g) => g.horizon === h.key);
          const avg =
            list.length > 0
              ? Math.round(list.reduce((a, g) => a + g.progress, 0) / list.length)
              : 0;
          const active = horizonFilter === h.key;
          return (
            <button
              key={h.key}
              onClick={() => setHorizonFilter(active ? 'all' : h.key)}
              className={`rounded-xl border p-4 text-left transition ${
                active
                  ? 'border-white/30 bg-[#111115]'
                  : 'border-white/[0.08] bg-[#0b0b0e] hover:border-white/[0.16]'
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="font-mono text-[11px] uppercase tracking-wider text-zinc-400">
                  {h.label}
                </span>
                <span className="font-mono text-xs font-semibold text-zinc-200">{avg}%</span>
              </div>
              <div className="mt-2 text-base font-semibold text-zinc-100">
                {list.length} Goal{list.length === 1 ? '' : 's'}
              </div>
              <div className="text-[11px] text-zinc-500">{h.subtitle}</div>
              <div className="mt-3 h-1 w-full overflow-hidden rounded-full bg-white/[0.07]">
                <div
                  className="h-full rounded-full bg-zinc-100 transition-all duration-500"
                  style={{ width: `${avg}%` }}
                />
              </div>
            </button>
          );
        })}
      </div>

      {/* Filter & CTA */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1">
          <button
            onClick={() => setHorizonFilter('all')}
            className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
              horizonFilter === 'all'
                ? 'bg-zinc-100 text-zinc-950'
                : 'text-zinc-400 hover:bg-white/[0.05]'
            }`}
          >
            All ({goals.length})
          </button>
          {HORIZONS.map((h) => (
            <button
              key={h.key}
              onClick={() => setHorizonFilter(h.key)}
              className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                horizonFilter === h.key
                  ? 'bg-zinc-100 text-zinc-950'
                  : 'text-zinc-400 hover:bg-white/[0.05]'
              }`}
            >
              {h.label}
            </button>
          ))}
        </div>

        <button
          onClick={() => setShowModal(true)}
          className="inline-flex items-center gap-1.5 rounded-lg bg-zinc-100 px-3.5 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-white"
        >
          <Plus className="h-3.5 w-3.5" />
          New Goal
        </button>
      </div>

      {/* Goals Grid */}
      {visibleGoals.length === 0 ? (
        <div className="rounded-xl border border-dashed border-white/[0.1] bg-[#0b0b0e] p-12 text-center">
          <Target className="mx-auto mb-2 h-7 w-7 text-zinc-600" />
          <p className="text-xs font-medium text-zinc-300">No goals in this horizon yet.</p>
          <p className="mt-1 text-[11px] text-zinc-500">
            Create Short-Term sprints, Semester 6 targets, or Long-Term ambitions.
          </p>
        </div>
      ) : (
        <div className="grid gap-3 lg:grid-cols-2">
          {visibleGoals.map((g) => {
            const hMeta = HORIZONS.find((h) => h.key === g.horizon) || HORIZONS[0];
            return (
              <div
                key={g.id}
                className="flex min-w-0 flex-col justify-between rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-4"
              >
                <div>
                  <div className="flex items-start justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="rounded border border-white/[0.1] bg-white/[0.04] px-2 py-0.5 font-mono text-[10px] text-zinc-300">
                          {hMeta.label}
                        </span>
                        <span className="rounded border border-white/[0.06] px-2 py-0.5 text-[10px] text-zinc-400">
                          {g.category}
                        </span>
                        {g.semester_id && (
                          <span className="font-mono text-[10px] text-zinc-500">
                            Sem {g.semester_id}
                          </span>
                        )}
                      </div>
                      <h3 className="text-sm font-semibold text-zinc-100">{g.title}</h3>
                      {g.description && <p className="text-xs text-zinc-500">{g.description}</p>}
                    </div>

                    <div className="flex items-center gap-1">
                      <button
                        onClick={() => togglePin(g)}
                        title="Pin to Today"
                        className={`rounded p-1.5 transition ${
                          g.pinned ? 'text-amber-300' : 'text-zinc-600 hover:text-zinc-300'
                        }`}
                      >
                        <Pin className="h-3.5 w-3.5" />
                      </button>
                      <button
                        onClick={() => deleteGoal(g.id)}
                        className="rounded p-1.5 text-zinc-600 hover:text-rose-400"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  {/* Progress Bar */}
                  <div className="mt-3">
                    <div className="mb-1 flex items-center justify-between text-[11px]">
                      <span className="text-zinc-500">
                        {g.milestones.length > 0
                          ? `${g.milestones.filter((m) => m.completed).length}/${g.milestones.length} milestones`
                          : 'Manual progress'}
                      </span>
                      <span className="font-mono font-semibold text-zinc-200">{g.progress}%</span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.07]">
                      <div
                        className={`h-full rounded-full transition-all duration-500 ${
                          g.progress === 100 ? 'bg-emerald-400' : 'bg-zinc-100'
                        }`}
                        style={{ width: `${g.progress}%` }}
                      />
                    </div>
                    {g.milestones.length === 0 && (
                      <input
                        type="range"
                        min={0}
                        max={100}
                        step={5}
                        value={g.progress}
                        onChange={(e) => updateProgress(g, Number(e.target.value))}
                        className="mt-2 w-full accent-zinc-200"
                      />
                    )}
                  </div>

                  {/* Milestones */}
                  <div className="mt-3 space-y-1">
                    {g.milestones.map((m) => (
                      <div
                        key={m.id}
                        className="group flex items-center justify-between gap-2 rounded-lg border border-white/[0.05] bg-[#111115] px-2.5 py-1.5 text-xs"
                      >
                        <button
                          onClick={() => toggleMilestone(m.id, m.completed)}
                          className="flex min-w-0 flex-1 items-center gap-2 text-left"
                        >
                          <span
                            className={`flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded border ${
                              m.completed
                                ? 'border-emerald-500 bg-emerald-500 text-zinc-950'
                                : 'border-white/25 text-transparent'
                            }`}
                          >
                            <Check className="h-2.5 w-2.5" />
                          </span>
                          <span
                            className={`truncate ${
                              m.completed ? 'text-zinc-500 line-through' : 'text-zinc-200'
                            }`}
                          >
                            {m.title}
                          </span>
                        </button>
                        <button
                          onClick={() => deleteMilestone(m.id)}
                          className="text-zinc-600 opacity-0 transition hover:text-rose-400 group-hover:opacity-100"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="mt-3 space-y-2 border-t border-white/[0.06] pt-3">
                  <div className="flex gap-1.5">
                    <input
                      type="text"
                      value={newMilestoneByGoal[g.id] || ''}
                      onChange={(e) =>
                        setNewMilestoneByGoal((prev) => ({ ...prev, [g.id]: e.target.value }))
                      }
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          addMilestone(g.id);
                        }
                      }}
                      placeholder="Add milestone..."
                      className="flex-1 rounded-lg border border-white/[0.08] bg-[#111115] px-2.5 py-1 text-xs text-zinc-200 placeholder-zinc-600 outline-none focus:border-white/25"
                    />
                    <button
                      type="button"
                      onClick={() => addMilestone(g.id)}
                      className="rounded-lg border border-white/[0.08] bg-[#111115] px-2 py-1 text-zinc-300 hover:border-white/20"
                    >
                      <ChevronRight className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  {g.target_date && (
                    <div className="flex items-center gap-1.5 font-mono text-[10px] text-zinc-500">
                      <Calendar className="h-3 w-3" />
                      Target: {g.target_date}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Create Goal Modal */}
      <Modal
        open={showModal}
        onClose={() => setShowModal(false)}
        title="New Goal"
        subtitle="Set Short-Term sprints, Semester targets, or Long-Term milestones."
      >
        <form onSubmit={handleCreateGoal} className="space-y-3.5">
          <div>
            <label className="mb-1 block text-[11px] font-medium text-zinc-400">Title *</label>
            <input
              type="text"
              required
              placeholder="Score 9.0+ SGPA in Semester 6"
              value={form.title}
              onChange={(e) => setForm({ ...form, title: e.target.value })}
              className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 text-sm text-zinc-100"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-[11px] font-medium text-zinc-400">Horizon</label>
              <select
                value={form.horizon}
                onChange={(e) => setForm({ ...form, horizon: e.target.value as Goal['horizon'] })}
                className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 text-xs text-zinc-100"
              >
                <option value="short">Short-Term (Week / Month)</option>
                <option value="mid">Mid-Term (Semester / 3–6m)</option>
                <option value="long">Long-Term (1+ Year / Degree)</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-zinc-400">Category</label>
              <select
                value={form.category}
                onChange={(e) => setForm({ ...form, category: e.target.value })}
                className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 text-xs text-zinc-100"
              >
                {GOAL_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-[11px] font-medium text-zinc-400">Semester</label>
              <select
                value={form.semesterId}
                onChange={(e) => setForm({ ...form, semesterId: e.target.value })}
                className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 text-xs text-zinc-100"
              >
                <option value="">General</option>
                {semesters.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-zinc-400">Target Date</label>
              <input
                type="date"
                value={form.targetDate}
                onChange={(e) => setForm({ ...form, targetDate: e.target.value })}
                className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 text-xs text-zinc-100"
              />
            </div>
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-medium text-zinc-400">Description</label>
            <textarea
              rows={2}
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
              className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 text-xs text-zinc-100"
            />
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-medium text-zinc-400">
              Milestones (one per line, optional)
            </label>
            <textarea
              rows={3}
              placeholder={'Finish unit 1-3 notes\nSolve 5 past papers'}
              value={form.milestonesText}
              onChange={(e) => setForm({ ...form, milestonesText: e.target.value })}
              className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 text-xs text-zinc-100"
            />
          </div>

          <label className="flex cursor-pointer items-center gap-2 text-xs text-zinc-400">
            <input
              type="checkbox"
              checked={form.pinned}
              onChange={(e) => setForm({ ...form, pinned: e.target.checked })}
              className="h-3.5 w-3.5 rounded border-white/20 bg-[#111115] accent-white"
            />
            <Flag className="h-3.5 w-3.5 text-amber-300" />
            Pin to Today overview
          </label>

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
              Create Goal
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
