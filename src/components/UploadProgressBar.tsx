import { formatBytes, UploadProgress } from '../lib/api';

interface UploadProgressBarProps {
  progress: UploadProgress | null;
  label?: string;
  compact?: boolean;
  className?: string;
}

/**
 * Displays upload progress with percentage, transferred bytes, and an animated bar.
 */
export function UploadProgressBar({
  progress,
  label = 'Uploading...',
  compact = false,
  className = '',
}: UploadProgressBarProps) {
  if (!progress) return null;

  const percent = Math.max(0, Math.min(100, progress.percent));
  const hasByteTotals = progress.total > 1;
  const statusLabel = percent >= 100 ? 'Processing on server...' : label;

  return (
    <div
      className={`rounded-lg border border-white/[0.08] bg-[#0b0b0e] ${
        compact ? 'px-2.5 py-2' : 'px-3 py-2.5'
      } ${className}`}
    >
      <div className="mb-1.5 flex items-center justify-between gap-2 text-[11px]">
        <span className="truncate font-medium text-zinc-200">{statusLabel}</span>
        <span className="shrink-0 font-mono tabular-nums text-zinc-400">
          {hasByteTotals ? `${formatBytes(progress.loaded)} / ${formatBytes(progress.total)} · ` : ''}
          <span className="text-emerald-400">{percent}%</span>
        </span>
      </div>
      <div
        role="progressbar"
        aria-valuenow={percent}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label={statusLabel}
        className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.07]"
      >
        <div
          className="h-full rounded-full bg-emerald-400 transition-[width] duration-150 ease-out"
          style={{ width: `${percent}%` }}
        />
      </div>
    </div>
  );
}
