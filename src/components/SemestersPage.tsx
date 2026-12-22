import { useState } from 'react';
import { Award, CheckCircle2, Clock, ArrowRight, Edit3, Archive } from 'lucide-react';
import { api, todayISO } from '../lib/api';
import { Modal } from './Modal';
import type { Semester, SemestersResponse } from '../types';

interface SemestersPageProps {
  data: SemestersResponse;
  onRefresh: () => void;
  onOpenSemesterTimetable: (semesterId: number) => void;
}

export function SemestersPage({
  data,
  onRefresh,
  onOpenSemesterTimetable,
}: SemestersPageProps) {
  const [editing, setEditing] = useState<Semester | null>(null);
  const [editingPriorCgpa, setEditingPriorCgpa] = useState(false);
  const [priorCgpaDraft, setPriorCgpaDraft] = useState(
    data.priorCgpa !== null && data.priorCgpa !== undefined ? String(data.priorCgpa) : '7.03'
  );
  const [showTransitionModal, setShowTransitionModal] = useState(false);
  const [transitionForm, setTransitionForm] = useState({
    targetSemesterNumber: data.activeSemester + 1,
    sgpa: '',
    credits: '',
    endDate: todayISO(),
    startDate: todayISO(),
    notes: '',
  });
  const [transitionError, setTransitionError] = useState('');
  const [transitionSaving, setTransitionSaving] = useState(false);
  const [form, setForm] = useState({
    name: '',
    status: 'active' as 'completed' | 'active' | 'upcoming',
    sgpa: '',
    credits: '',
    start_date: '',
    end_date: '',
    notes: '',
  });

  function openEdit(sem: Semester) {
    setEditing(sem);
    setForm({
      name: sem.name,
      status: sem.status,
      sgpa: sem.sgpa !== null && sem.sgpa !== undefined ? String(sem.sgpa) : '',
      credits: sem.credits !== null && sem.credits !== undefined ? String(sem.credits) : '',
      start_date: sem.start_date || '',
      end_date: sem.end_date || '',
      notes: sem.notes || '',
    });
  }

  async function saveEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!editing) return;
    await api.patch(`/api/semesters/${editing.id}`, {
      name: form.name,
      status: form.status,
      sgpa: form.sgpa === '' ? null : Number(form.sgpa),
      credits: form.credits === '' ? null : Number(form.credits),
      start_date: form.start_date,
      end_date: form.end_date,
      notes: form.notes,
    });
    setEditing(null);
    onRefresh();
  }

  async function activateSemester(id: number) {
    await api.post(`/api/semesters/${id}/activate`);
    onRefresh();
  }

  async function savePriorCgpa(e: React.FormEvent) {
    e.preventDefault();
    await api.patch('/api/settings', {
      priorCgpa: priorCgpaDraft === '' ? null : Number(priorCgpaDraft),
    });
    setEditingPriorCgpa(false);
    onRefresh();
  }

  function openTransitionModal() {
    const activeSemObj = data.semesters.find((s) => s.id === data.activeSemester);
    setTransitionForm({
      targetSemesterNumber: data.activeSemester + 1,
      sgpa:
        activeSemObj?.sgpa !== null && activeSemObj?.sgpa !== undefined
          ? String(activeSemObj.sgpa)
          : '',
      credits:
        activeSemObj?.credits !== null && activeSemObj?.credits !== undefined
          ? String(activeSemObj.credits)
          : '',
      endDate: activeSemObj?.end_date || todayISO(),
      startDate: todayISO(),
      notes: activeSemObj?.notes || '',
    });
    setTransitionError('');
    setShowTransitionModal(true);
  }

  async function handleTransitionSemester(e: React.FormEvent) {
    e.preventDefault();
    setTransitionSaving(true);
    setTransitionError('');
    try {
      await api.post(`/api/semesters/${data.activeSemester}/transition`, {
        targetSemesterNumber: Number(transitionForm.targetSemesterNumber),
        sgpa: transitionForm.sgpa === '' ? null : Number(transitionForm.sgpa),
        credits: transitionForm.credits === '' ? null : Number(transitionForm.credits),
        endDate: transitionForm.endDate,
        startDate: transitionForm.startDate,
        notes: transitionForm.notes,
      });
      setShowTransitionModal(false);
      onRefresh();
    } catch (err) {
      setTransitionError(err instanceof Error ? err.message : 'Failed to transition semester');
    } finally {
      setTransitionSaving(false);
    }
  }

  const pctDegree = Math.round((data.completedCount / Math.max(1, data.totalSemesters)) * 100);

  return (
    <div className="space-y-5">
      {/* Degree Progress Banner */}
      <div className="rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <span className="font-mono text-[11px] uppercase tracking-wider text-zinc-500">
              {data.totalSemesters}-Semester Degree Track
            </span>
            <h1 className="mt-1 text-lg font-semibold tracking-tight text-zinc-100">
              Semester {data.activeSemester} of {data.totalSemesters}
            </h1>
            <p className="mt-0.5 text-xs text-zinc-500">
              {data.completedCount} completed · {data.totalSemesters - data.completedCount} remaining
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div className="rounded-lg border border-white/[0.07] bg-[#111115] px-4 py-2.5 text-center">
              <div className="flex items-center justify-center gap-1.5 font-mono text-base font-semibold tabular-nums text-zinc-100">
                {data.cgpa !== null ? data.cgpa.toFixed(2) : '—'}
                <button
                  onClick={() => {
                    setPriorCgpaDraft(
                      data.priorCgpa !== null && data.priorCgpa !== undefined
                        ? String(data.priorCgpa)
                        : '7.03'
                    );
                    setEditingPriorCgpa(true);
                  }}
                  title="Edit Sem 1-4 CGPA baseline"
                  className="text-zinc-500 hover:text-zinc-200"
                >
                  <Edit3 className="h-3 w-3" />
                </button>
              </div>
              <div className="text-[10px] text-zinc-500">
                CGPA (Sem 1–{data.priorCgpaSems}: {data.priorCgpa ?? '—'})
              </div>
            </div>
            <div className="rounded-lg border border-white/[0.07] bg-[#111115] px-4 py-2.5 text-center">
              <div className="font-mono text-base font-semibold tabular-nums text-emerald-400">
                {pctDegree}%
              </div>
              <div className="text-[10px] text-zinc-500">Completed</div>
            </div>
            <button
              onClick={openTransitionModal}
              className="inline-flex items-center gap-1.5 rounded-lg bg-zinc-100 px-3.5 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-white"
            >
              <Archive className="h-3.5 w-3.5" />
              Start New Semester
            </button>
          </div>
        </div>

        {/* 8-Step Progress Bar */}
        <div className="mt-4 grid grid-cols-4 gap-1.5 sm:grid-cols-8">
          {data.semesters.map((s) => (
            <div
              key={s.id}
              className={`rounded-lg border px-2 py-1.5 text-center font-mono text-[11px] font-medium transition ${
                s.isCurrent
                  ? 'border-zinc-100 bg-zinc-100 text-zinc-950'
                  : s.status === 'completed'
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                  : 'border-white/[0.06] bg-[#111115] text-zinc-500'
              }`}
            >
              S{s.id}
            </div>
          ))}
        </div>
      </div>

      {/* Semester Cards Grid */}
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
        {data.semesters.map((sem) => (
          <div
            key={sem.id}
            className={`flex flex-col justify-between rounded-xl border p-4 transition ${
              sem.isCurrent
                ? 'border-white/25 bg-[#101014]'
                : 'border-white/[0.08] bg-[#0b0b0e]'
            }`}
          >
            <div>
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold text-zinc-100">{sem.name}</h3>
                  <span
                    className={`mt-1 inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[10px] font-medium capitalize ${
                      sem.isCurrent
                        ? 'bg-zinc-100 text-zinc-950'
                        : sem.status === 'completed'
                        ? 'border border-emerald-500/25 bg-emerald-500/10 text-emerald-300'
                        : 'border border-white/[0.07] bg-[#111115] text-zinc-500'
                    }`}
                  >
                    {sem.status === 'completed' ? (
                      <CheckCircle2 className="h-3 w-3" />
                    ) : sem.isCurrent ? (
                      <Award className="h-3 w-3" />
                    ) : (
                      <Clock className="h-3 w-3" />
                    )}
                    {sem.isCurrent ? 'Active' : sem.status}
                  </span>
                </div>
                <button
                  onClick={() => openEdit(sem)}
                  className="rounded-md p-1 text-zinc-500 hover:bg-white/[0.05] hover:text-zinc-200"
                >
                  <Edit3 className="h-3.5 w-3.5" />
                </button>
              </div>

              <div className="mt-3 grid grid-cols-3 gap-2 rounded-lg border border-white/[0.05] bg-[#111115] p-2 text-center">
                <div>
                  <div className="font-mono text-xs font-semibold text-zinc-100">
                    {sem.sgpa !== null && sem.sgpa !== undefined ? sem.sgpa : '—'}
                  </div>
                  <div className="text-[10px] text-zinc-500">SGPA</div>
                </div>
                <div>
                  <div className="font-mono text-xs font-semibold text-zinc-100">
                    {sem.subjectCount}
                  </div>
                  <div className="text-[10px] text-zinc-500">Subjects</div>
                </div>
                <div>
                  <div className="font-mono text-xs font-semibold text-emerald-400">
                    {sem.attendance.conducted > 0 ? `${sem.attendance.percentage}%` : '—'}
                  </div>
                  <div className="text-[10px] text-zinc-500">Attend.</div>
                </div>
              </div>

              {sem.notes && (
                <p className="mt-2.5 line-clamp-2 text-[11px] text-zinc-500">{sem.notes}</p>
              )}
            </div>

            <div className="mt-3 flex items-center justify-between gap-2 border-t border-white/[0.06] pt-3">
              {!sem.isCurrent ? (
                <button
                  onClick={() => activateSemester(sem.id)}
                  className="text-xs font-medium text-zinc-300 hover:text-white"
                >
                  Set Active
                </button>
              ) : (
                <span className="font-mono text-[10px] text-zinc-400">Current</span>
              )}

              <button
                onClick={() => onOpenSemesterTimetable(sem.id)}
                className="inline-flex items-center gap-1 rounded-md border border-white/[0.08] bg-[#111115] px-2.5 py-1 text-[11px] font-medium text-zinc-200 hover:border-white/20"
              >
                Schedule
                <ArrowRight className="h-3 w-3" />
              </button>
            </div>
          </div>
        ))}
      </div>

      {/* Edit Semester Modal */}
      <Modal
        open={Boolean(editing)}
        onClose={() => setEditing(null)}
        title={`Edit ${editing?.name ?? ''}`}
      >
        <form onSubmit={saveEdit} className="space-y-3.5">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-[11px] font-medium text-zinc-400">Name</label>
              <input
                type="text"
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 text-sm text-zinc-100"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-zinc-400">Status</label>
              <select
                value={form.status}
                onChange={(e) =>
                  setForm({ ...form, status: e.target.value as 'completed' | 'active' | 'upcoming' })
                }
                className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 text-sm text-zinc-100"
              >
                <option value="completed">Completed</option>
                <option value="active">Active</option>
                <option value="upcoming">Upcoming</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-[11px] font-medium text-zinc-400">SGPA</label>
              <input
                type="number"
                step="0.01"
                min="0"
                max="10"
                placeholder="8.75"
                value={form.sgpa}
                onChange={(e) => setForm({ ...form, sgpa: e.target.value })}
                className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 text-sm text-zinc-100"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-zinc-400">Credits</label>
              <input
                type="number"
                step="0.5"
                min="0"
                placeholder="22"
                value={form.credits}
                onChange={(e) => setForm({ ...form, credits: e.target.value })}
                className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 text-sm text-zinc-100"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-[11px] font-medium text-zinc-400">Start Date</label>
              <input
                type="date"
                value={form.start_date}
                onChange={(e) => setForm({ ...form, start_date: e.target.value })}
                className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 text-xs text-zinc-100"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-zinc-400">End Date</label>
              <input
                type="date"
                value={form.end_date}
                onChange={(e) => setForm({ ...form, end_date: e.target.value })}
                className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 text-xs text-zinc-100"
              />
            </div>
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-medium text-zinc-400">Notes</label>
            <textarea
              rows={2}
              value={form.notes}
              onChange={(e) => setForm({ ...form, notes: e.target.value })}
              className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 text-sm text-zinc-100"
            />
          </div>

          <div className="flex justify-end gap-2 pt-2">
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
              Save Changes
            </button>
          </div>
        </form>
      </Modal>

      {/* Edit Prior CGPA Modal */}
      <Modal
        open={editingPriorCgpa}
        onClose={() => setEditingPriorCgpa(false)}
        title={`Edit Sem 1–${data.priorCgpaSems} Baseline CGPA`}
        maxWidth="max-w-sm"
      >
        <form onSubmit={savePriorCgpa} className="space-y-3.5">
          <div>
            <label className="mb-1 block text-[11px] font-medium text-zinc-400">
              Combined CGPA for Sem 1–{data.priorCgpaSems}
            </label>
            <input
              type="number"
              step="0.01"
              min="0"
              max="10"
              value={priorCgpaDraft}
              onChange={(e) => setPriorCgpaDraft(e.target.value)}
              className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 font-mono text-sm text-zinc-100"
            />
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setEditingPriorCgpa(false)}
              className="rounded-lg px-3 py-1.5 text-xs text-zinc-400 hover:bg-white/[0.05]"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-lg bg-zinc-100 px-4 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-white"
            >
              Save CGPA
            </button>
          </div>
        </form>
      </Modal>

      {/* Archive & Start New Semester Modal */}
      <Modal
        open={showTransitionModal}
        onClose={() => setShowTransitionModal(false)}
        title={`Archive Sem ${data.activeSemester} & Start New Semester`}
        subtitle="Marks your current semester as completed and switches DayOS to the next semester. All attendance, subjects, exams, and files stay archived."
      >
        <form onSubmit={handleTransitionSemester} className="space-y-3.5">
          {transitionError && (
            <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
              {transitionError}
            </div>
          )}

          <div className="rounded-lg border border-white/[0.08] bg-[#111115] p-3">
            <p className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
              1. Archive Semester {data.activeSemester}
            </p>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
              <div>
                <label className="mb-1 block text-[11px] font-medium text-zinc-400">
                  Final SGPA (opt)
                </label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  max="10"
                  placeholder="e.g. 8.40"
                  value={transitionForm.sgpa}
                  onChange={(e) =>
                    setTransitionForm({ ...transitionForm, sgpa: e.target.value })
                  }
                  className="w-full rounded-lg border border-white/[0.09] bg-[#0b0b0e] px-2.5 py-1.5 font-mono text-xs text-zinc-100"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-medium text-zinc-400">
                  Credits (opt)
                </label>
                <input
                  type="number"
                  step="0.5"
                  min="0"
                  placeholder="22"
                  value={transitionForm.credits}
                  onChange={(e) =>
                    setTransitionForm({ ...transitionForm, credits: e.target.value })
                  }
                  className="w-full rounded-lg border border-white/[0.09] bg-[#0b0b0e] px-2.5 py-1.5 font-mono text-xs text-zinc-100"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-medium text-zinc-400">
                  End Date
                </label>
                <input
                  type="date"
                  value={transitionForm.endDate}
                  onChange={(e) =>
                    setTransitionForm({ ...transitionForm, endDate: e.target.value })
                  }
                  className="w-full rounded-lg border border-white/[0.09] bg-[#0b0b0e] px-2.5 py-1.5 font-mono text-xs text-zinc-100"
                />
              </div>
            </div>
            <div className="mt-2.5">
              <label className="mb-1 block text-[11px] font-medium text-zinc-400">
                Archive Notes (optional)
              </label>
              <input
                type="text"
                placeholder="e.g. Sem 6 completed, results awaited"
                value={transitionForm.notes}
                onChange={(e) =>
                  setTransitionForm({ ...transitionForm, notes: e.target.value })
                }
                className="w-full rounded-lg border border-white/[0.09] bg-[#0b0b0e] px-2.5 py-1.5 text-xs text-zinc-100"
              />
            </div>
          </div>

          <div className="rounded-lg border border-emerald-500/20 bg-emerald-500/[0.05] p-3">
            <p className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-emerald-300">
              2. Activate Next Semester
            </p>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-[11px] font-medium text-zinc-400">
                  Next Semester *
                </label>
                <select
                  value={transitionForm.targetSemesterNumber}
                  onChange={(e) =>
                    setTransitionForm({
                      ...transitionForm,
                      targetSemesterNumber: Number(e.target.value),
                    })
                  }
                  className="w-full rounded-lg border border-white/[0.09] bg-[#0b0b0e] py-1.5 pl-2.5 pr-7 text-xs text-zinc-100"
                >
                  {data.semesters
                    .filter((s) => s.id !== data.activeSemester)
                    .map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name} ({s.status})
                      </option>
                    ))}
                  {!data.semesters.some((s) => s.id === data.totalSemesters + 1) && (
                    <option value={data.totalSemesters + 1}>
                      Semester {data.totalSemesters + 1} (New)
                    </option>
                  )}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-medium text-zinc-400">
                  Start Date
                </label>
                <input
                  type="date"
                  value={transitionForm.startDate}
                  onChange={(e) =>
                    setTransitionForm({ ...transitionForm, startDate: e.target.value })
                  }
                  className="w-full rounded-lg border border-white/[0.09] bg-[#0b0b0e] px-2.5 py-1.5 font-mono text-xs text-zinc-100"
                />
              </div>
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={() => setShowTransitionModal(false)}
              className="rounded-lg px-3 py-1.5 text-xs text-zinc-400 hover:bg-white/[0.05]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={transitionSaving}
              className="inline-flex items-center gap-1.5 rounded-lg bg-zinc-100 px-4 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-white disabled:opacity-50"
            >
              {transitionSaving
                ? 'Switching...'
                : `Archive Sem ${data.activeSemester} & Start Sem ${transitionForm.targetSemesterNumber}`}
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
