import React, { useState } from 'react';
import {
  Upload,
  FileSpreadsheet,
  Image as ImageIcon,
  Download,
  Plus,
  Trash2,
  CheckCircle2,
  AlertCircle,
} from 'lucide-react';
import { Modal } from './Modal';
import { UploadProgressBar } from './UploadProgressBar';
import {
  api,
  DAY_SHORT,
  parseTimetableText,
  SAMPLE_TIMETABLE_CSV,
  type ParsedTimetableRow,
  type UploadProgress,
} from '../lib/api';

interface TimetableUploadModalProps {
  open: boolean;
  onClose: () => void;
  semesterId: number;
  semesterName: string;
  onImported: () => void;
}

export function TimetableUploadModal({
  open,
  onClose,
  semesterId,
  semesterName,
  onImported,
}: TimetableUploadModalProps) {
  const [tab, setTab] = useState<'file' | 'image'>('file');
  const [pasteText, setPasteText] = useState('');
  const [rows, setRows] = useState<ParsedTimetableRow[]>([]);
  const [replaceExisting, setReplaceExisting] = useState(false);
  const [refFileUrl, setRefFileUrl] = useState<string | null>(null);
  const [refIsPdf, setRefIsPdf] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [fileReadProgress, setFileReadProgress] = useState<UploadProgress | null>(null);
  const [error, setError] = useState('');
  const [successMsg, setSuccessMsg] = useState('');

  const [draft, setDraft] = useState<ParsedTimetableRow>({
    dayOfWeek: 1,
    startTime: '09:00',
    endTime: '10:00',
    code: '',
    name: '',
    slotType: 'Lecture',
    room: '',
    instructor: '',
    targetPct: 75,
  });

  function handleFileUpload(e: React.ChangeEvent<HTMLInputElement>) {
    setError('');
    setSuccessMsg('');
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';
    setFileReadProgress({ loaded: 0, total: file.size || 1, percent: 0 });
    const reader = new FileReader();
    reader.onprogress = (ev) => {
      if (ev.lengthComputable && ev.total > 0) {
        setFileReadProgress({
          loaded: ev.loaded,
          total: ev.total,
          percent: Math.min(100, Math.round((ev.loaded / ev.total) * 100)),
        });
      }
    };
    reader.onload = () => {
      const content = String(reader.result || '');
      setPasteText(content);
      const parsed = parseTimetableText(content);
      if (parsed.length === 0) {
        setError('Could not detect timetable rows. Check column order or download the CSV template.');
      } else {
        setRows(parsed);
      }
      setFileReadProgress(null);
    };
    reader.onerror = () => {
      setError('Failed to read file.');
      setFileReadProgress(null);
    };
    reader.readAsText(file);
  }

  function handleRefFileUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (refFileUrl) URL.revokeObjectURL(refFileUrl);
    const url = URL.createObjectURL(file);
    setRefFileUrl(url);
    setRefIsPdf(file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf'));
  }

  function handleParsePaste() {
    setError('');
    const parsed = parseTimetableText(pasteText);
    if (parsed.length === 0) {
      setError('No valid rows found. Use CSV/TSV/JSON format or check the template.');
      return;
    }
    setRows(parsed);
  }

  function downloadTemplate() {
    const blob = new Blob([SAMPLE_TIMETABLE_CSV], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `semester-${semesterId}-timetable-template.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function addDraftRow() {
    if (!draft.name.trim()) {
      setError('Enter a subject name first.');
      return;
    }
    setError('');
    setRows((prev) => [...prev, { ...draft, name: draft.name.trim(), code: draft.code.trim(), instructor: draft.instructor.trim() }]);
    setDraft((d) => ({ ...d, startTime: d.endTime, endTime: '11:00', name: '', code: '', room: '', instructor: '' }));
  }

  function updateRow(idx: number, patch: Partial<ParsedTimetableRow>) {
    setRows((prev) => prev.map((r, i) => (i === idx ? { ...r, ...patch } : r)));
  }

  function removeRow(idx: number) {
    setRows((prev) => prev.filter((_, i) => i !== idx));
  }

  async function handleImport() {
    if (rows.length === 0) {
      setError('Add or parse at least one timetable slot first.');
      return;
    }
    setSubmitting(true);
    setError('');
    try {
      const res = await api.post<{ createdSubjects: number; createdSlots: number }>(
        '/api/timetable/import',
        {
          semesterId,
          replaceExisting,
          items: rows,
        }
      );
      setSuccessMsg(
        `Imported ${res.createdSlots} slots and ${res.createdSubjects} new subject(s) into ${semesterName}.`
      );
      onImported();
      setTimeout(() => {
        setSuccessMsg('');
        onClose();
      }, 900);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Import failed');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`Upload Timetable — ${semesterName}`}
      subtitle="Import CSV / JSON / Excel paste, or view your timetable image/PDF side-by-side."
      maxWidth="max-w-5xl"
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex rounded-lg border border-white/[0.08] bg-[#111115] p-1">
            <button
              type="button"
              onClick={() => setTab('file')}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition ${
                tab === 'file' ? 'bg-zinc-100 text-zinc-950' : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <FileSpreadsheet className="h-3.5 w-3.5" />
              CSV / JSON / Paste
            </button>
            <button
              type="button"
              onClick={() => setTab('image')}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition ${
                tab === 'image' ? 'bg-zinc-100 text-zinc-950' : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <ImageIcon className="h-3.5 w-3.5" />
              Image / PDF Side-by-Side
            </button>
          </div>

          <button
            type="button"
            onClick={downloadTemplate}
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.1] bg-white/[0.04] px-3 py-1.5 text-xs font-medium text-zinc-200 transition hover:bg-white/[0.08]"
          >
            <Download className="h-3.5 w-3.5" />
            CSV Template
          </button>
        </div>

        {tab === 'file' ? (
          <div className="grid gap-4 md:grid-cols-2">
            <label className="flex cursor-pointer flex-col items-center justify-center rounded-xl border border-dashed border-white/[0.15] bg-[#111115]/60 p-6 text-center transition hover:border-white/30 hover:bg-[#111115]">
              <Upload className="mb-2 h-7 w-7 text-zinc-400" />
              <span className="text-xs font-semibold text-zinc-200">
                Click to upload .CSV, .TSV, or .JSON
              </span>
              <span className="mt-1 text-[11px] text-zinc-500">
                Day, Start, End, Code, Subject, Type, Room, Instructor
              </span>
              <input
                type="file"
                accept=".csv,.tsv,.json,.txt"
                onChange={handleFileUpload}
                className="hidden"
              />
            </label>

            {fileReadProgress && (
              <UploadProgressBar compact progress={fileReadProgress} label="Reading timetable file..." />
            )}

            <div className="flex flex-col gap-2">
              <textarea
                rows={4}
                value={pasteText}
                onChange={(e) => setPasteText(e.target.value)}
                placeholder="Or paste rows directly from Excel / Google Sheets / CSV..."
                className="w-full flex-1 rounded-xl border border-white/[0.09] bg-[#111115] p-3 font-mono text-xs text-zinc-200 placeholder-zinc-600 outline-none focus:border-white/30"
              />
              <button
                type="button"
                onClick={handleParsePaste}
                className="self-end rounded-lg border border-white/[0.1] bg-white/[0.06] px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-white/[0.1]"
              >
                Parse Pasted Text
              </button>
            </div>
          </div>
        ) : (
          <div className="grid gap-4 lg:grid-cols-2">
            <div className="flex flex-col rounded-xl border border-white/[0.08] bg-[#08080a] p-3">
              <div className="mb-2 flex items-center justify-between">
                <span className="text-xs font-medium text-zinc-300">Timetable Reference</span>
                <label className="cursor-pointer rounded-md border border-white/[0.1] bg-white/[0.04] px-2.5 py-1 text-[11px] font-medium text-zinc-200 hover:bg-white/[0.09]">
                  Choose Image / PDF
                  <input
                    type="file"
                    accept="image/*,.pdf"
                    onChange={handleRefFileUpload}
                    className="hidden"
                  />
                </label>
              </div>
              {refFileUrl ? (
                refIsPdf ? (
                  <iframe
                    src={refFileUrl}
                    title="Timetable PDF"
                    className="h-72 w-full rounded-lg border border-white/[0.08] bg-black"
                  />
                ) : (
                  <div className="max-h-72 overflow-auto rounded-lg border border-white/[0.08] bg-black p-1">
                    <img src={refFileUrl} alt="Uploaded timetable" className="w-full rounded object-contain" />
                  </div>
                )
              ) : (
                <div className="flex h-64 flex-col items-center justify-center text-center text-xs text-zinc-500">
                  <ImageIcon className="mb-2 h-7 w-7 text-zinc-600" />
                  Upload your timetable screenshot or PDF here to read it while adding slots.
                </div>
              )}
            </div>

            <div className="rounded-xl border border-white/[0.08] bg-[#111115]/70 p-4">
              <h4 className="mb-3 text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
                Quick Add Slot to Queue
              </h4>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                <select
                  value={draft.dayOfWeek}
                  onChange={(e) => setDraft({ ...draft, dayOfWeek: Number(e.target.value) })}
                  className="rounded-lg border border-white/[0.09] bg-[#0b0b0e] px-2.5 py-1.5 text-xs text-zinc-100"
                >
                  {[1, 2, 3, 4, 5, 6, 0].map((d) => (
                    <option key={d} value={d}>
                      {DAY_SHORT[d]}
                    </option>
                  ))}
                </select>
                <input
                  type="time"
                  value={draft.startTime}
                  onChange={(e) => setDraft({ ...draft, startTime: e.target.value })}
                  className="rounded-lg border border-white/[0.09] bg-[#0b0b0e] px-2.5 py-1.5 text-xs text-zinc-100"
                />
                <input
                  type="time"
                  value={draft.endTime}
                  onChange={(e) => setDraft({ ...draft, endTime: e.target.value })}
                  className="rounded-lg border border-white/[0.09] bg-[#0b0b0e] px-2.5 py-1.5 text-xs text-zinc-100"
                />
                <input
                  type="text"
                  placeholder="Code (CS601)"
                  value={draft.code}
                  onChange={(e) => setDraft({ ...draft, code: e.target.value })}
                  className="rounded-lg border border-white/[0.09] bg-[#0b0b0e] px-2.5 py-1.5 text-xs text-zinc-100"
                />
                <input
                  type="text"
                  placeholder="Subject Name *"
                  value={draft.name}
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                  className="col-span-2 rounded-lg border border-white/[0.09] bg-[#0b0b0e] px-2.5 py-1.5 text-xs text-zinc-100"
                />
                <select
                  value={draft.slotType}
                  onChange={(e) => setDraft({ ...draft, slotType: e.target.value })}
                  className="rounded-lg border border-white/[0.09] bg-[#0b0b0e] px-2.5 py-1.5 text-xs text-zinc-100"
                >
                  <option value="Lecture">Lecture</option>
                  <option value="Lab">Lab</option>
                  <option value="Tutorial">Tutorial</option>
                </select>
                <input
                  type="text"
                  placeholder="Room (LH-201)"
                  value={draft.room}
                  onChange={(e) => setDraft({ ...draft, room: e.target.value })}
                  className="rounded-lg border border-white/[0.09] bg-[#0b0b0e] px-2.5 py-1.5 text-xs text-zinc-100"
                />
                <input
                  type="text"
                  placeholder="Professor"
                  value={draft.instructor}
                  onChange={(e) => setDraft({ ...draft, instructor: e.target.value })}
                  className="rounded-lg border border-white/[0.09] bg-[#0b0b0e] px-2.5 py-1.5 text-xs text-zinc-100"
                />
              </div>
              <button
                type="button"
                onClick={addDraftRow}
                className="mt-3 inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-white/[0.1] bg-white/[0.06] px-3 py-2 text-xs font-medium text-zinc-100 hover:bg-white/[0.12]"
              >
                <Plus className="h-3.5 w-3.5" />
                Add Slot to Import Queue
              </button>
            </div>
          </div>
        )}

        {rows.length > 0 && (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                Preview & Edit ({rows.length} slots)
              </h4>
              <label className="flex cursor-pointer items-center gap-2 text-xs text-zinc-400">
                <input
                  type="checkbox"
                  checked={replaceExisting}
                  onChange={(e) => setReplaceExisting(e.target.checked)}
                  className="h-3.5 w-3.5 rounded border-white/20 bg-[#111115] accent-white"
                />
                Replace existing slots in {semesterName}
              </label>
            </div>

            <div className="max-h-60 overflow-auto rounded-lg border border-white/[0.08]">
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 bg-[#111115] text-[11px] uppercase text-zinc-500">
                  <tr>
                    <th className="px-2.5 py-2">Day</th>
                    <th className="px-2.5 py-2">Start</th>
                    <th className="px-2.5 py-2">End</th>
                    <th className="px-2.5 py-2">Code</th>
                    <th className="px-2.5 py-2">Subject</th>
                    <th className="px-2.5 py-2">Type</th>
                    <th className="px-2.5 py-2">Room</th>
                    <th className="px-2.5 py-2">Faculty</th>
                    <th className="px-2.5 py-2"></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.06] bg-[#08080a]">
                  {rows.map((r, idx) => (
                    <tr key={idx}>
                      <td className="px-2 py-1.5">
                        <select
                          value={r.dayOfWeek}
                          onChange={(e) => updateRow(idx, { dayOfWeek: Number(e.target.value) })}
                          className="rounded border border-white/[0.08] bg-[#111115] px-1.5 py-1 text-xs"
                        >
                          {[1, 2, 3, 4, 5, 6, 0].map((d) => (
                            <option key={d} value={d}>
                              {DAY_SHORT[d]}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="px-2 py-1.5">
                        <input
                          type="time"
                          value={r.startTime}
                          onChange={(e) => updateRow(idx, { startTime: e.target.value })}
                          className="rounded border border-white/[0.08] bg-[#111115] px-1.5 py-1 text-xs"
                        />
                      </td>
                      <td className="px-2 py-1.5">
                        <input
                          type="time"
                          value={r.endTime}
                          onChange={(e) => updateRow(idx, { endTime: e.target.value })}
                          className="rounded border border-white/[0.08] bg-[#111115] px-1.5 py-1 text-xs"
                        />
                      </td>
                      <td className="px-2 py-1.5">
                        <input
                          type="text"
                          value={r.code}
                          onChange={(e) => updateRow(idx, { code: e.target.value })}
                          className="w-20 rounded border border-white/[0.08] bg-[#111115] px-1.5 py-1 text-xs"
                        />
                      </td>
                      <td className="px-2 py-1.5">
                        <input
                          type="text"
                          value={r.name}
                          onChange={(e) => updateRow(idx, { name: e.target.value })}
                          className="w-40 rounded border border-white/[0.08] bg-[#111115] px-1.5 py-1 text-xs"
                        />
                      </td>
                      <td className="px-2 py-1.5">
                        <select
                          value={r.slotType}
                          onChange={(e) => updateRow(idx, { slotType: e.target.value })}
                          className="rounded border border-white/[0.08] bg-[#111115] px-1.5 py-1 text-xs"
                        >
                          <option value="Lecture">Lecture</option>
                          <option value="Lab">Lab</option>
                          <option value="Tutorial">Tutorial</option>
                        </select>
                      </td>
                      <td className="px-2 py-1.5">
                        <input
                          type="text"
                          value={r.room}
                          onChange={(e) => updateRow(idx, { room: e.target.value })}
                          className="w-20 rounded border border-white/[0.08] bg-[#111115] px-1.5 py-1 text-xs"
                        />
                      </td>
                      <td className="px-2 py-1.5">
                        <input
                          type="text"
                          value={r.instructor}
                          placeholder="Optional"
                          onChange={(e) => updateRow(idx, { instructor: e.target.value })}
                          className="w-36 rounded border border-white/[0.08] bg-[#111115] px-1.5 py-1 text-xs"
                        />
                      </td>
                      <td className="px-2 py-1.5 text-right">
                        <button
                          type="button"
                          onClick={() => removeRow(idx)}
                          className="rounded p-1 text-zinc-500 hover:bg-white/[0.06] hover:text-rose-400"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {error && (
          <div className="flex items-center gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {successMsg && (
          <div className="flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>{successMsg}</span>
          </div>
        )}

        <div className="flex justify-end gap-2 border-t border-white/[0.08] pt-4">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg px-3.5 py-2 text-xs font-medium text-zinc-400 hover:bg-white/[0.05] hover:text-zinc-200"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={submitting || rows.length === 0}
            onClick={handleImport}
            className="rounded-lg bg-zinc-100 px-4 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-white disabled:opacity-40"
          >
            {submitting ? 'Importing...' : `Import ${rows.length} Slot(s)`}
          </button>
        </div>
      </div>
    </Modal>
  );
}
