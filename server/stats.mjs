import { queryAll, runSql } from './db.mjs';

/**
 * Computes attendance metrics and bunk/recovery counts for a subject or aggregate.
 * Formula:
 * - conducted = attended + missed (cancelled classes do not count toward conducted)
 * - if pct >= target: max skippable classes = floor((attended - targetFraction * conducted) / targetFraction)
 * - if pct < target: classes needed straight = ceil((targetFraction * conducted - attended) / (1 - targetFraction))
 */
export function computeAttendanceStats(attended, missed, cancelled, targetPct = 75) {
  const conducted = attended + missed;
  const pct = conducted > 0 ? Math.round((attended / conducted) * 1000) / 10 : 100;
  const target = Math.min(99, Math.max(1, Number(targetPct) || 75)) / 100;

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
    percentage: pct,
    targetPct: Math.round(target * 100),
    canSkip,
    mustAttend,
    status:
      conducted === 0
        ? 'neutral'
        : pct >= target * 100
        ? 'safe'
        : pct >= target * 100 - 10
        ? 'warning'
        : 'danger',
  };
}

export async function recalcGoalProgress(goalId) {
  const milestones = await queryAll(
    'SELECT completed FROM goal_milestones WHERE goal_id = ?',
    [goalId]
  );
  if (milestones.length === 0) return null;
  const done = milestones.filter((m) => m.completed === 1).length;
  const pct = Math.round((done / milestones.length) * 100);
  const newStatus = pct === 100 ? 'completed' : 'active';
  await runSql('UPDATE goals SET progress = ?, status = ? WHERE id = ?', [pct, newStatus, goalId]);
  return { progress: pct, status: newStatus };
}
