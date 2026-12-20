import { useState, useEffect } from 'react';
import { Modal } from './Modal';

export const MISSED_REASON_PRESETS = [
  'Health / Sick',
  'Overslept',
  'Self-Study / Prep',
  'Assignment / Lab Work',
  'Personal / Family',
  'Travel / Commute',
  'College Event / Fest',
  'Needed Break',
];

interface MissedReasonModalProps {
  open: boolean;
  subjectLabel: string;
  initialReason?: string;
  onClose: () => void;
  onConfirm: (reason: string) => void;
}

export function MissedReasonModal({
  open,
  subjectLabel,
  initialReason = '',
  onClose,
  onConfirm,
}: MissedReasonModalProps) {
  const [reason, setReason] = useState(initialReason);

  useEffect(() => {
    if (open) setReason(initialReason);
  }, [open, initialReason]);

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Reason for Not Attending"
      subtitle={subjectLabel}
      maxWidth="max-w-md"
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onConfirm(reason.trim());
        }}
        className="space-y-4"
      >
        <div className="flex flex-wrap gap-1.5">
          {MISSED_REASON_PRESETS.map((preset) => {
            const active = reason === preset;
            return (
              <button
                type="button"
                key={preset}
                onClick={() => setReason(active ? '' : preset)}
                className={`rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                  active
                    ? 'border-rose-500/40 bg-rose-500/20 text-rose-200'
                    : 'border-white/[0.08] bg-[#111115] text-zinc-300 hover:border-white/20'
                }`}
              >
                {preset}
              </button>
            );
          })}
        </div>

        <div>
          <label className="mb-1 block text-[11px] font-medium text-zinc-400">
            Custom reason (optional)
          </label>
          <input
            type="text"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Type a custom reason or pick above..."
            className="w-full rounded-lg border border-white/[0.09] bg-[#111115] px-3 py-2 text-xs text-zinc-100 placeholder-zinc-600 outline-none focus:border-white/25"
          />
        </div>

        <div className="flex justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg px-3 py-1.5 text-xs text-zinc-400 hover:bg-white/[0.05]"
          >
            Cancel
          </button>
          <button
            type="submit"
            className="rounded-lg bg-rose-500 px-4 py-1.5 text-xs font-semibold text-white hover:bg-rose-400"
          >
            Mark Not Attended
          </button>
        </div>
      </form>
    </Modal>
  );
}
