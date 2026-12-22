export interface AggregateAttendanceStats {
  attended: number;
  missed: number;
  cancelled: number;
  conducted: number;
  percentage: number;
  targetPct: number;
  canSkip: number;
  mustAttend: number;
  status: 'neutral' | 'safe' | 'warning' | 'danger';
}

export function computeAggregateAttendance(
  subjects: Array<{ stats: { attended: number; missed: number; cancelled: number } }>,
  targetPct = 75
): AggregateAttendanceStats {
  let attended = 0;
  let missed = 0;
  let cancelled = 0;
  for (const s of subjects) {
    attended += s.stats.attended;
    missed += s.stats.missed;
    cancelled += s.stats.cancelled;
  }
  const conducted = attended + missed;
  const percentage = conducted > 0 ? Math.round((attended / conducted) * 1000) / 10 : 100;
  const clampedTarget = Math.min(99, Math.max(1, Number(targetPct) || 75));
  const target = clampedTarget / 100;

  let canSkip = 0;
  let mustAttend = 0;

  if (conducted > 0) {
    if (attended / conducted >= target) {
      canSkip = Math.max(0, Math.floor((attended - target * conducted) / target));
    } else {
      mustAttend = Math.max(1, Math.ceil((target * conducted - attended) / (1 - target)));
    }
  }

  return {
    attended,
    missed,
    cancelled,
    conducted,
    percentage,
    targetPct: Math.round(clampedTarget),
    canSkip,
    mustAttend,
    status:
      conducted === 0
        ? 'neutral'
        : percentage >= clampedTarget
        ? 'safe'
        : percentage >= clampedTarget - 10
        ? 'warning'
        : 'danger',
  };
}
