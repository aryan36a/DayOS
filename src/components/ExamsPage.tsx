import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Plus,
  Upload,
  Trash2,
  Edit3,
  Clock,
  MapPin,
  FileCheck2,
  Download,
  Award,
} from 'lucide-react';
import { api, DAY_SHORT, formatTime12, todayISO, type UploadProgress } from '../lib/api';
import { Modal } from './Modal';
import { UploadProgressBar } from './UploadProgressBar';
import type { Exam, Subject } from '../types';

interface ExamsPageProps {
  semesterId: number;
  semesterName: string;
  refreshSignal: number;
  onDataChanged: () => void;
}

const EXAM_TYPES = ['CCE1', 'CCE2', 'CCE3', 'Midsem', 'Endsem', 'Practical', 'Viva'];

const SAMPLE_EXAM_CSV = `Date,Start,End,Code,Subject,ExamType,Room,MaxMarks,ReplaceMode
2027-01-18,10:30,11:30,ML,Machine Learning,CCE1,312(PPCRC),30,overlap
2027-01-19,10:30,11:30,SEM,Software Engineering and Modelling,CCE1,312(PPCRC),30,overlap
2027-01-20,10:30,11:30,DS,Distributed System,CCE1,312(PPCRC),30,overlap
2027-01-21,10:30,11:30,DVA,Data Visualization and Analytics,CCE1,312(PPCRC),30,overlap
2027-01-22,11:30,12:30,GC,Green Computing,CCE1,312(PPCRC),30,overlap`;

function formatDayAndDate(iso: string): { day: string; short: string } {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  return {
    day: DAY_SHORT[dt.getDay()],
    short: dt.toLocaleDateString('en-IN', { month: 'short', day: 'numeric' }),
  };
}

export function ExamsPage({
  semesterId,
  semesterName,
  refreshSignal,
  onDataChanged,
}: ExamsPageProps) {
  const today = todayISO();
  const [exams, setExams] = useState<Exam[]>([]);
  const [subjects, setSubjects] = useState<Subject[]>([]);

  // Add / Edit Exam Modal
  const [showModal, setShowModal] = useState(false);
  const [editing, setEditing] = useState<Exam | null>(null);
  const [form, setForm] = useState({
    subjectId: '',
    examType: 'CCE1',
    title: '',
    date: today,
    startTime: '10:30',
    endTime: '11:30',
    room: '312(PPCRC)',
    maxMarks: '30',
    obtainedMarks: '',
    replaceMode: 'overlap' as 'overlap' | 'full_day' | 'none',
    notes: '',
  });

  // Inline quick score edit
  const [editingScoreId, setEditingScoreId] = useState<number | null>(null);
  const [scoreDraft, setScoreDraft] = useState('');

  // Import Exam Timetable Modal
  const [showImport, setShowImport] = useState(false);
  const [importText, setImportText] = useState('');
  const [importError, setImportError] = useState('');
  const [csvUploadProgress, setCsvUploadProgress] = useState<UploadProgress | null>(null);

  const load = useCallback(async () => {
    const [exs, subs] = await Promise.all([
      api.get<Exam[]>(`/api/exams?semesterId=${semesterId}`),
      api.get<Subject[]>(`/api/subjects?semesterId=${semesterId}`),
    ]);
    setExams(exs);
    setSubjects(subs);
  }, [semesterId]);

  useEffect(() => {
    load();
  }, [load, refreshSignal]);

  function openAddModal(presetSubjectId?: number, presetType?: string) {
    setEditing(null);
    setForm({
      subjectId: presetSubjectId
        ? String(presetSubjectId)
        : subjects[0]?.id
        ? String(subjects[0].id)
        : '',
      examType: presetType || 'CCE1',
      title: '',
      date: today,
      startTime: '10:30',
      endTime: '11:30',
      room: '312(PPCRC)',
      maxMarks: presetType === 'Endsem' ? '70' : '30',
      obtainedMarks: '',
      replaceMode: 'overlap',
      notes: '',
    });
    setShowModal(true);
  }

  function openEditModal(ex: Exam) {
    setEditing(ex);
    setForm({
      subjectId: String(ex.subject_id),
      examType: ex.exam_type,
      title: ex.title || '',
      date: ex.date,
      startTime: ex.start_time,
      endTime: ex.end_time,
      room: ex.room || '',
      maxMarks: String(ex.max_marks),
      obtainedMarks: ex.obtained_marks !== null && ex.obtained_marks !== undefined ? String(ex.obtained_marks) : '',
      replaceMode: ex.replace_mode || 'overlap',
      notes: ex.notes || '',
    });
    setShowModal(true);
  }

  async function saveExam(e: React.FormEvent) {
    e.preventDefault();
    if (!form.subjectId || !form.date) return;
    const payload = {
      semesterId,
      subjectId: Number(form.subjectId),
      examType: form.examType,
      title: form.title,
      date: form.date,
      startTime: form.startTime,
      endTime: form.endTime,
      room: form.room,
      maxMarks: Number(form.maxMarks) || 30,
      obtainedMarks: form.obtainedMarks === '' ? null : Number(form.obtainedMarks),
      replaceMode: form.replaceMode,
      notes: form.notes,
    };

    if (editing) {
      await api.patch(`/api/exams/${editing.id}`, payload);
    } else {
      await api.post('/api/exams', payload);
    }
    setShowModal(false);
    await load();
    onDataChanged();
  }

  async function deleteExam(id: number) {
    await api.del(`/api/exams/${id}`);
    await load();
    onDataChanged();
  }

  async function commitInlineScore(ex: Exam) {
    const val = scoreDraft.trim();
    await api.patch(`/api/exams/${ex.id}`, {
      obtainedMarks: val === '' ? null : Number(val),
    });
    setEditingScoreId(null);
    await load();
    onDataChanged();
  }

  function downloadExamTemplate() {
    const blob = new Blob([SAMPLE_EXAM_CSV], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `sem-${semesterId}-exam-timetable-template.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function handleImportExams(e: React.FormEvent) {
    e.preventDefault();
    setImportError('');
    const lines = importText
      .trim()
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) {
      setImportError('Paste CSV rows or upload a CSV file first.');
      return;
    }

    const startIdx = lines[0].toLowerCase().includes('date') ? 1 : 0;
    const items = [];
    for (let i = startIdx; i < lines.length; i++) {
      const cols = lines[i].split(',').map((c) => c.trim());
      if (cols.length < 5) continue;
      items.push({
        date: cols[0],
        startTime: cols[1],
        endTime: cols[2],
        code: cols[3],
        name: cols[4],
        examType: cols[5] || 'CCE1',
        room: cols[6] || '',
        maxMarks: Number(cols[7]) || 30,
        replaceMode: cols[8] || 'overlap',
      });
    }

    if (items.length === 0) {
      setImportError('No valid rows detected. Check the CSV template format.');
      return;
    }

    await api.post('/api/exams/import', { semesterId, items });
    setImportText('');
    setShowImport(false);
    await load();
    onDataChanged();
  }

  // Marks summary
  const gradedExams = useMemo(
    () => exams.filter((e) => e.obtained_marks !== null && e.obtained_marks !== undefined),
    [exams]
  );
  const totalObtained = gradedExams.reduce((a, e) => a + Number(e.obtained_marks), 0);
  const totalMax = gradedExams.reduce((a, e) => a + Number(e.max_marks), 0);
  const overallPct = totalMax > 0 ? Math.round((totalObtained / totalMax) * 1000) / 10 : null;
  const upcomingCount = exams.filter((e) => e.date >= today).length;

  // Subject × Assessment Matrix
  const matrixRows = useMemo(() => {
    return subjects.map((sub) => {
      const subExams = exams.filter((e) => e.subject_id === sub.id);
      const findByType = (tp: string) => subExams.find((e) => e.exam_type === tp);
      const others = subExams.filter((e) => !['CCE1', 'CCE2', 'CCE3'].includes(e.exam_type));

      const gradedSub = subExams.filter(
        (e) => e.obtained_marks !== null && e.obtained_marks !== undefined
      );
      const subObt = gradedSub.reduce((a, e) => a + Number(e.obtained_marks), 0);
      const subMax = gradedSub.reduce((a, e) => a + Number(e.max_marks), 0);
      const subPct = subMax > 0 ? Math.round((subObt / subMax) * 1000) / 10 : null;

      return {
        subject: sub,
        cce1: findByType('CCE1'),
        cce2: findByType('CCE2'),
        cce3: findByType('CCE3'),
        others,
        subObt,
        subMax,
        subPct,
      };
    });
  }, [subjects, exams]);

  function renderScoreCell(ex: Exam | undefined, subjectId: number, examType: string) {
    if (!ex) {
      return (
        <button
          onClick={() => openAddModal(subjectId, examType)}
          className="whitespace-nowrap rounded border border-dashed border-white/[0.08] px-2 py-1 text-[10px] text-zinc-600 transition hover:border-white/25 hover:text-zinc-300"
        >
          + {examType}
        </button>
      );
    }

    if (editingScoreId === ex.id) {
      return (
        <input
          type="number"
          step="0.5"
          min="0"
          max={ex.max_marks}
          autoFocus
          value={scoreDraft}
          onChange={(e) => setScoreDraft(e.target.value)}
          onBlur={() => commitInlineScore(ex)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commitInlineScore(ex);
            if (e.key === 'Escape') setEditingScoreId(null);
          }}
          className="w-16 rounded border border-white/30 bg-[#111115] px-1.5 py-1 font-mono text-xs text-zinc-100 outline-none"
        />
      );
    }

    const hasScore = ex.obtained_marks !== null && ex.obtained_marks !== undefined;
    const pct = hasScore ? (Number(ex.obtained_marks) / ex.max_marks) * 100 : 0;

    return (
      <button
        onClick={() => {
          setEditingScoreId(ex.id);
          setScoreDraft(hasScore ? String(ex.obtained_marks) : '');
        }}
        title="Click to enter / edit marks"
        className={`whitespace-nowrap rounded-md border px-2 py-1 font-mono text-[11px] transition ${
          hasScore
            ? pct >= 75
              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
              : pct >= 40
              ? 'border-white/[0.1] bg-[#111115] text-zinc-100'
              : 'border-rose-500/30 bg-rose-500/10 text-rose-300'
            : 'border-white/[0.07] bg-[#111115] text-zinc-500 hover:border-white/25 hover:text-zinc-200'
        }`}
      >
        {hasScore ? `${ex.obtained_marks}/${ex.max_marks}` : `—/${ex.max_marks}`}
      </button>
    );
  }

  return (
    <div className="space-y-5">
      {/* Header Banner */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-5">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg border border-white/[0.1] bg-[#111115] text-zinc-100">
            <FileCheck2 className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-base font-semibold tracking-tight text-zinc-100">
              {semesterName} Exams & Marks Tracker
            </h1>
            <p className="text-xs text-zinc-500">
              Exams (CCE1 / CCE2 / CCE3 / Endsem) automatically replace conflicting lectures in your schedule.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => setShowImport(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.1] bg-[#111115] px-3 py-1.5 text-xs font-medium text-zinc-200 hover:border-white/25"
          >
            <Upload className="h-3.5 w-3.5" />
            Import Exam CSV
          </button>
          <button
            onClick={() => openAddModal()}
            disabled={subjects.length === 0}
            className="inline-flex items-center gap-1.5 rounded-lg bg-zinc-100 px-3.5 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-white disabled:opacity-40"
          >
            <Plus className="h-3.5 w-3.5" />
            Add Exam
          </button>
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-4">
          <div className="text-[11px] text-zinc-500">Scheduled Exams</div>
          <div className="mt-1 font-mono text-xl font-semibold text-zinc-100">{exams.length}</div>
          <div className="mt-1 text-[11px] text-zinc-500">{upcomingCount} upcoming</div>
        </div>
        <div className="rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-4">
          <div className="text-[11px] text-zinc-500">Total Marks Obtained</div>
          <div className="mt-1 font-mono text-xl font-semibold text-zinc-100">
            {totalMax > 0 ? `${totalObtained} / ${totalMax}` : '—'}
          </div>
          <div className="mt-1 text-[11px] text-zinc-500">{gradedExams.length} graded</div>
        </div>
        <div className="rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-4">
          <div className="flex items-center justify-between text-[11px] text-zinc-500">
            <span>Overall Marks %</span>
            <Award className="h-3.5 w-3.5 text-emerald-400" />
          </div>
          <div className="mt-1 font-mono text-xl font-semibold text-emerald-400">
            {overallPct !== null ? `${overallPct}%` : '—'}
          </div>
          <div className="mt-1 text-[11px] text-zinc-500">Click any score below to update</div>
        </div>
      </div>

      {/* Marks Tracker Matrix (Subject × CCE1 / CCE2 / CCE3) */}
      <section className="rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-5">
        <div className="mb-3 flex items-center justify-between">
          <div>
            <h2 className="text-sm font-semibold text-zinc-100">Marks Tracker (CCE1 / CCE2 / CCE3)</h2>
            <p className="text-[11px] text-zinc-500">
              Click any cell to enter or edit marks inline.
            </p>
          </div>
        </div>

        {subjects.length === 0 ? (
          <p className="rounded-lg border border-dashed border-white/[0.08] py-8 text-center text-xs text-zinc-500">
            Add or import subjects in Classes first.
          </p>
        ) : (
          <div className="overflow-x-auto rounded-lg border border-white/[0.07]">
            <table className="w-full min-w-[640px] text-left text-xs">
              <thead className="bg-[#111115] font-mono text-[10px] uppercase text-zinc-400">
                <tr>
                  <th className="min-w-[170px] px-3 py-2.5">Subject</th>
                  <th className="whitespace-nowrap px-3 py-2.5">CCE1</th>
                  <th className="whitespace-nowrap px-3 py-2.5">CCE2</th>
                  <th className="whitespace-nowrap px-3 py-2.5">CCE3</th>
                  <th className="whitespace-nowrap px-3 py-2.5">Endsem / Other</th>
                  <th className="whitespace-nowrap px-3 py-2.5">Total</th>
                  <th className="whitespace-nowrap px-3 py-2.5 text-right">%</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.06] bg-[#08080a]">
                {matrixRows.map(({ subject, cce1, cce2, cce3, others, subObt, subMax, subPct }) => (
                  <tr key={subject.id} className="hover:bg-white/[0.02]">
                    <td className="px-3 py-2.5">
                      <div className="flex items-center gap-2">
                        <span
                          className="h-2 w-2 shrink-0 rounded-full"
                          style={{ backgroundColor: subject.color }}
                        />
                        <div>
                          <div className="font-medium text-zinc-100">
                            {subject.code ? `${subject.code} · ` : ''}
                            {subject.name}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="px-3 py-2.5">{renderScoreCell(cce1, subject.id, 'CCE1')}</td>
                    <td className="px-3 py-2.5">{renderScoreCell(cce2, subject.id, 'CCE2')}</td>
                    <td className="px-3 py-2.5">{renderScoreCell(cce3, subject.id, 'CCE3')}</td>
                    <td className="px-3 py-2.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {others.map((o) => (
                          <span key={o.id} className="inline-flex items-center gap-1">
                            <span className="font-mono text-[10px] text-zinc-500">{o.exam_type}:</span>
                            {renderScoreCell(o, subject.id, o.exam_type)}
                          </span>
                        ))}
                        {others.length === 0 && renderScoreCell(undefined, subject.id, 'Endsem')}
                      </div>
                    </td>
                    <td className="px-3 py-2.5 font-mono text-xs text-zinc-200">
                      {subMax > 0 ? `${subObt}/${subMax}` : '—'}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono text-xs font-semibold text-zinc-100">
                      {subPct !== null ? `${subPct}%` : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Exam Timetable List */}
      <section className="rounded-xl border border-white/[0.08] bg-[#0b0b0e] p-5">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-zinc-100">Exam Timetable ({exams.length})</h2>
        </div>

        {exams.length === 0 ? (
          <p className="rounded-lg border border-dashed border-white/[0.08] py-10 text-center text-xs text-zinc-500">
            No exams scheduled yet. Click <strong>Add Exam</strong> or <strong>Import Exam CSV</strong>.
          </p>
        ) : (
          <div className="divide-y divide-white/[0.06] overflow-hidden rounded-lg border border-white/[0.07] bg-[#08080a]">
            {exams.map((ex) => {
              const { day, short } = formatDayAndDate(ex.date);
              const isToday = ex.date === today;
              const isPast = ex.date < today;
              const hasScore = ex.obtained_marks !== null && ex.obtained_marks !== undefined;
              return (
                <div
                  key={ex.id}
                  className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs"
                >
                  <div className="flex items-start gap-3">
                    <div
                      className="mt-1 h-8 w-1 shrink-0 rounded-full"
                      style={{ backgroundColor: ex.subject_color }}
                    />
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="rounded border border-indigo-400/30 bg-indigo-500/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-indigo-300">
                          {ex.exam_type}
                        </span>
                        <span className="font-semibold text-zinc-100">
                          {ex.subject_code ? `${ex.subject_code} · ` : ''}
                          {ex.subject_name}
                        </span>
                        {isToday && (
                          <span className="rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-[9px] font-bold uppercase text-zinc-950">
                            Today
                          </span>
                        )}
                        <span className="rounded border border-white/[0.07] bg-[#111115] px-1.5 py-0.5 text-[10px] text-zinc-400">
                          {ex.replace_mode === 'full_day'
                            ? 'Replaces full day'
                            : ex.replace_mode === 'overlap'
                            ? 'Replaces overlapping class'
                            : 'Keeps lectures'}
                        </span>
                      </div>

                      <div className="mt-1 flex flex-wrap items-center gap-3 font-mono text-[11px] text-zinc-500">
                        <span>
                          {day}, {short} ({ex.date})
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <Clock className="h-3 w-3" />
                          {formatTime12(ex.start_time)} – {formatTime12(ex.end_time)}
                        </span>
                        {ex.room && (
                          <span className="inline-flex items-center gap-1">
                            <MapPin className="h-3 w-3" />
                            {ex.room}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <span
                      className={`rounded-md border px-2.5 py-1 font-mono text-[11px] font-semibold ${
                        hasScore
                          ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                          : isPast
                          ? 'border-amber-500/30 bg-amber-500/10 text-amber-300'
                          : 'border-white/[0.08] bg-[#111115] text-zinc-400'
                      }`}
                    >
                      {hasScore
                        ? `${ex.obtained_marks} / ${ex.max_marks}`
                        : `Max ${ex.max_marks}`}
                    </span>
                    <button
                      onClick={() => openEditModal(ex)}
                      className="rounded p-1.5 text-zinc-500 hover:bg-white/[0.05] hover:text-zinc-200"
                    >
                      <Edit3 className="h-3.5 w-3.5" />
                    </button>
                    <button
                      onClick={() => deleteExam(ex.id)}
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

      {/* Modal: Add / Edit Exam */}
      <Modal
        open={showModal}
        onClose={() => setShowModal(false)}
        title={editing ? 'Edit Exam' : 'Add Exam to Timetable'}
        subtitle="Automatically replaces conflicting timetable lectures on the exam date."
      >
        <form onSubmit={saveExam} className="space-y-3.5">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-[11px] font-medium text-zinc-400">Subject *</label>
              <select
                required
                value={form.subjectId}
                onChange={(e) => setForm({ ...form, subjectId: e.target.value })}
                className="w-full rounded-lg border border-white/[0.09] bg-[#111115] py-2 pl-2.5 pr-7 text-xs text-zinc-100"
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
            <div>
              <label className="mb-1 block text-[11px] font-medium text-zinc-400">Exam Type</label>
              <select
                value={form.examType}
                onChange={(e) => setForm({ ...form, examType: e.target.value })}
                className="w-full rounded-lg border border-white/[0.09] bg-[#111115] py-2 pl-2.5 pr-7 text-xs text-zinc-100"
              >
                {EXAM_TYPES.map((tp) => (
                  <option key={tp} value={tp}>
                    {tp}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <label className="mb-1 block text-[11px] font-medium text-zinc-400">Date *</label>
              <input
                type="date"
                required
                value={form.date}
                onChange={(e) => setForm({ ...form, date: e.target.value })}
                className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-2.5 py-2 font-mono text-xs text-zinc-100"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-zinc-400">Start *</label>
              <input
                type="time"
                required
                value={form.startTime}
                onChange={(e) => setForm({ ...form, startTime: e.target.value })}
                className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-2.5 py-2 font-mono text-xs text-zinc-100"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-zinc-400">End *</label>
              <input
                type="time"
                required
                value={form.endTime}
                onChange={(e) => setForm({ ...form, endTime: e.target.value })}
                className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-2.5 py-2 font-mono text-xs text-zinc-100"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <label className="mb-1 block text-[11px] font-medium text-zinc-400">Room</label>
              <input
                type="text"
                placeholder="312(PPCRC)"
                value={form.room}
                onChange={(e) => setForm({ ...form, room: e.target.value })}
                className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-2.5 py-2 text-xs text-zinc-100"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-zinc-400">Max Marks</label>
              <input
                type="number"
                min="1"
                step="0.5"
                value={form.maxMarks}
                onChange={(e) => setForm({ ...form, maxMarks: e.target.value })}
                className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-2.5 py-2 font-mono text-xs text-zinc-100"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-zinc-400">
                Marks Scored
              </label>
              <input
                type="number"
                min="0"
                step="0.5"
                placeholder="Pending"
                value={form.obtainedMarks}
                onChange={(e) => setForm({ ...form, obtainedMarks: e.target.value })}
                className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-2.5 py-2 font-mono text-xs text-zinc-100"
              />
            </div>
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-medium text-zinc-400">
              Timetable Replacement
            </label>
            <select
              value={form.replaceMode}
              onChange={(e) =>
                setForm({
                  ...form,
                  replaceMode: e.target.value as 'overlap' | 'full_day' | 'none',
                })
              }
              className="w-full rounded-lg border border-white/[0.09] bg-[#111115] py-2 pl-2.5 pr-7 text-xs text-zinc-100"
            >
              <option value="overlap">Replace overlapping lectures at this time</option>
              <option value="full_day">Replace all lectures on this exam day</option>
              <option value="none">Do not replace lectures</option>
            </select>
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-medium text-zinc-400">
              Syllabus / Notes (optional)
            </label>
            <input
              type="text"
              placeholder="e.g. Unit 1 & Unit 2"
              value={form.notes}
              onChange={(e) => setForm({ ...form, notes: e.target.value })}
              className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 text-xs text-zinc-100"
            />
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
              {editing ? 'Update Exam' : 'Save Exam'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Modal: Import Exam Timetable CSV */}
      <Modal
        open={showImport}
        onClose={() => setShowImport(false)}
        title={`Import Exam Timetable — ${semesterName}`}
        subtitle="Paste CSV rows or download the template (Date,Start,End,Code,Subject,ExamType,Room,MaxMarks,ReplaceMode)."
        maxWidth="max-w-2xl"
      >
        <form onSubmit={handleImportExams} className="space-y-3.5">
          <div className="flex items-center justify-between">
            <label className="cursor-pointer rounded-lg border border-white/[0.1] bg-[#111115] px-3 py-1.5 text-xs font-medium text-zinc-200 hover:border-white/25">
              Upload .CSV File
              <input
                type="file"
                accept=".csv,.txt"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (!file) return;
                  e.target.value = '';
                  setCsvUploadProgress({ loaded: 0, total: file.size || 1, percent: 0 });
                  const reader = new FileReader();
                  reader.onprogress = (ev) => {
                    if (ev.lengthComputable && ev.total > 0) {
                      setCsvUploadProgress({
                        loaded: ev.loaded,
                        total: ev.total,
                        percent: Math.min(100, Math.round((ev.loaded / ev.total) * 100)),
                      });
                    }
                  };
                  reader.onload = () => {
                    setImportText(String(reader.result || ''));
                    setCsvUploadProgress(null);
                  };
                  reader.onerror = () => {
                    setImportError('Failed to read CSV file');
                    setCsvUploadProgress(null);
                  };
                  reader.readAsText(file);
                }}
                className="hidden"
              />
            </label>
            <button
              type="button"
              onClick={downloadExamTemplate}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.1] bg-white/[0.04] px-3 py-1.5 text-xs text-zinc-200 hover:bg-white/[0.08]"
            >
              <Download className="h-3.5 w-3.5" />
              Download Template
            </button>
          </div>

          {csvUploadProgress && (
            <UploadProgressBar compact progress={csvUploadProgress} label="Reading CSV file..." />
          )}

          <textarea
            rows={7}
            value={importText}
            onChange={(e) => setImportText(e.target.value)}
            placeholder={SAMPLE_EXAM_CSV}
            className="w-full rounded-xl border border-white/[0.09] bg-[#111115] p-3 font-mono text-xs text-zinc-200 placeholder-zinc-600"
          />

          {importError && <p className="text-xs text-rose-400">{importError}</p>}

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowImport(false)}
              className="rounded-lg px-3 py-1.5 text-xs text-zinc-400 hover:bg-white/[0.05]"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-lg bg-zinc-100 px-4 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-white"
            >
              Import Exams
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
