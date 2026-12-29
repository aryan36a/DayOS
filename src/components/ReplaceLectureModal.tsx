import { useEffect, useState } from 'react';
import { RotateCcw } from 'lucide-react';
import { api, formatTime12 } from '../lib/api';
import { Modal } from './Modal';
import type { DailyScheduleItem, Subject } from '../types';

interface ReplaceLectureModalProps {
  open: boolean;
  semesterId: number;
  date: string;
  item: DailyScheduleItem | null;
  subjects: Subject[];
  onClose: () => void;
  onSaved: () => Promise<void> | void;
}

export function ReplaceLectureModal({
  open,
  semesterId,
  date,
  item,
  subjects,
  onClose,
  onSaved,
}: ReplaceLectureModalProps) {
  const [subjectId, setSubjectId] = useState('');
  const [slotType, setSlotType] = useState('Lecture');
  const [room, setRoom] = useState('');
  const [instructor, setInstructor] = useState('');
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open || !item) return;
    setError('');
    setSaving(false);
    setSubjectId(item.isReplaced ? String(item.subjectId) : '');
    setSlotType(item.slotType || 'Lecture');
    setRoom(item.room || '');
    setInstructor(item.isReplaced ? item.instructor || '' : '');
    setNote(item.replaceNote || '');
  }, [open, item]);

  const origId = item?.isReplaced ? item.originalSubjectId : item?.subjectId;
  const origCode = item?.isReplaced ? item.originalSubjectCode : item?.subjectCode;
  const origName = item?.isReplaced ? item.originalSubjectName : item?.subjectName;

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (!item || item.slotId === null) return;
    if (!subjectId) {
      setError('Please select a replacement subject.');
      return;
    }
    setSaving(true);
    setError('');
    try {
      await api.post('/api/timetable/slot-overrides', {
        semesterId,
        slotId: item.slotId,
        date,
        subjectId: Number(subjectId),
        slotType,
        room,
        instructor,
        note,
      });
      await onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to replace lecture');
    } finally {
      setSaving(false);
    }
  }

  async function handleRestore() {
    if (!item || item.slotId === null) return;
    setSaving(true);
    setError('');
    try {
      await api.del(
        `/api/timetable/slot-overrides/${item.slotId}?semesterId=${semesterId}&date=${encodeURIComponent(date)}`
      );
      await onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to restore original lecture');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      open={open && Boolean(item)}
      onClose={onClose}
      title={item?.isReplaced ? 'Edit Replaced Lecture' : 'Replace Lecture for This Day'}
      subtitle={
        item
          ? `${origCode ? `${origCode} · ` : ''}${origName} · ${formatTime12(item.startTime)}${
              item.endTime ? `–${formatTime12(item.endTime)}` : ''
            } (${date})`
          : ''
      }
      maxWidth="max-w-md"
    >
      <form onSubmit={handleSave} className="space-y-3.5">
        <div className="rounded-lg border border-sky-500/25 bg-sky-500/[0.07] px-3 py-2 text-[11px] leading-relaxed text-sky-200">
          Only affects <span className="font-mono font-semibold">{date}</span>. Your weekly
          timetable stays unchanged.
          {item && item.status !== 'unmarked' && (
            <span className="block pt-0.5 text-sky-300/90">
              Current attendance mark (<span className="capitalize">{item.status}</span>) will move
              to the selected subject.
            </span>
          )}
        </div>

        <div>
          <label className="mb-1 block text-[11px] font-medium text-zinc-400">
            Replacement Subject *
          </label>
          <select
            required
            value={subjectId}
            onChange={(e) => {
              setSubjectId(e.target.value);
              setError('');
            }}
            className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 text-xs text-zinc-100"
          >
            <option value="">Select subject</option>
            {subjects.map((s) => (
              <option key={s.id} value={s.id}>
                {s.code ? `${s.code} – ` : ''}
                {s.name}
                {s.id === origId ? ' (original)' : ''}
              </option>
            ))}
          </select>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="mb-1 block text-[11px] font-medium text-zinc-400">Type</label>
            <select
              value={slotType}
              onChange={(e) => setSlotType(e.target.value)}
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
              placeholder={item?.originalRoom || item?.room || 'Room'}
              value={room}
              onChange={(e) => setRoom(e.target.value)}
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
            placeholder="Uses selected subject's professor if blank"
            value={instructor}
            onChange={(e) => setInstructor(e.target.value)}
            className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 text-xs text-zinc-100"
          />
        </div>

        <div>
          <label className="mb-1 block text-[11px] font-medium text-zinc-400">
            Reason / Note (optional)
          </label>
          <input
            type="text"
            placeholder="e.g. Faculty swap, substitute lecture"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 text-xs text-zinc-100"
          />
        </div>

        {error && (
          <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-[11px] text-rose-300">
            {error}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
          <div>
            {item?.isReplaced && (
              <button
                type="button"
                disabled={saving}
                onClick={handleRestore}
                className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.1] bg-[#111115] px-3 py-1.5 text-xs font-medium text-zinc-300 transition hover:border-rose-500/40 hover:text-rose-300 disabled:opacity-40"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Restore Original
              </button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={saving}
              onClick={onClose}
              className="rounded-lg px-3 py-1.5 text-xs text-zinc-400 hover:bg-white/[0.05]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving || !subjectId}
              className="rounded-lg bg-sky-400 px-4 py-1.5 text-xs font-semibold text-zinc-950 transition hover:bg-sky-300 disabled:opacity-40"
            >
              {saving ? 'Saving…' : item?.isReplaced ? 'Update Replacement' : 'Replace for This Day'}
            </button>
          </div>
        </div>
      </form>
    </Modal>
  );
}
