import { localDateISO, startOfLocalDateUtc } from '../lib/time';
import type { D1Database, D1Prepared, D1Result } from './d1';

export type DayRollOutcome = 'initialized' | 'rolled' | 'noop';

function changes(result: D1Result | undefined): number {
  return Number(result?.meta.changes ?? 0);
}

/**
 * Idempotent family day roll.
 * A NULL cursor is set to today's local date and does not clear stars or redemptions.
 * A cursor already equal to today is a no-op.
 * Otherwise one batch clears the balance and declines pending redemptions requested
 * before today's local midnight, without refunding stars.
 */
export async function ensureDayRolled(db: D1Database, familyId: string, now = new Date()): Promise<DayRollOutcome> {
  const family = await db
    .prepare('SELECT timezone, star_reset_local_date FROM families WHERE id = ?')
    .bind(familyId)
    .first<{ timezone: string; star_reset_local_date: string | null }>();
  if (!family) return 'noop';
  const today = localDateISO(family.timezone, now);
  if (family.star_reset_local_date === today) return 'noop';
  if (family.star_reset_local_date == null) {
    const updated = await db
      .prepare('UPDATE families SET star_reset_local_date = ? WHERE id = ? AND star_reset_local_date IS NULL')
      .bind(today, familyId)
      .run();
    return changes(updated) ? 'initialized' : 'noop';
  }

  const dayStart = startOfLocalDateUtc(family.timezone, today).toISOString();
  const resolvedAt = now.toISOString();
  const results = await db.batch([
    summaryLog(db, familyId, today, dayStart, resolvedAt),
    redemptionLogs(db, familyId, today, dayStart, resolvedAt),
    rejectPending(db, familyId, today, dayStart, resolvedAt),
    clearBalance(db, familyId, today),
  ]);
  return changes(results[3]) ? 'rolled' : 'noop';
}

export async function rollDueFamilies(
  db: D1Database,
  now = new Date(),
): Promise<{ rolled: string[]; initialized: string[] }> {
  const listed = await db.prepare('SELECT id FROM families ORDER BY id').all<{ id: string }>();
  const rolled: string[] = [];
  const initialized: string[] = [];
  for (const row of listed.results ?? []) {
    const outcome = await ensureDayRolled(db, row.id, now);
    if (outcome === 'rolled') rolled.push(row.id);
    else if (outcome === 'initialized') initialized.push(row.id);
  }
  return { rolled, initialized };
}

function summaryLog(db: D1Database, familyId: string, today: string, dayStart: string, resolvedAt: string): D1Prepared {
  return db
    .prepare(
      `INSERT INTO activity_log (id, family_id, message, created_at)
       SELECT lower(hex(randomblob(16))),
              id,
              'Day roll (' || ? || ', ' || timezone || '): cleared ' || star_balance ||
              ' stars and declined ' ||
              (SELECT COUNT(*) FROM redemptions r
               WHERE r.family_id = families.id AND r.status = 'pending' AND r.requested_at < ?) ||
              ' pending redemption(s) with no refund.' || char(10) ||
              '换日重置（' || ? || '，' || timezone || '）：余额 ' || star_balance ||
              ' 星清零，自动拒绝 ' ||
              (SELECT COUNT(*) FROM redemptions r
               WHERE r.family_id = families.id AND r.status = 'pending' AND r.requested_at < ?) ||
              ' 笔待审核兑换（不退星）。',
              ?
       FROM families
       WHERE id = ?
         AND star_reset_local_date IS NOT NULL
         AND star_reset_local_date <> ?`,
    )
    .bind(today, dayStart, today, dayStart, resolvedAt, familyId, today);
}

function redemptionLogs(db: D1Database, familyId: string, today: string, dayStart: string, resolvedAt: string): D1Prepared {
  return db
    .prepare(
      `INSERT INTO activity_log (id, family_id, message, created_at)
       SELECT lower(hex(randomblob(16))),
              family_id,
              'Day roll declined “' || reward_name || '” (' || cost || ' stars, no refund).' || char(10) ||
              '换日自动拒绝兑换「' || reward_name || '」（' || cost || ' 星，不退星）',
              ?
       FROM redemptions
       WHERE family_id = ?
         AND status = 'pending'
         AND requested_at < ?
         AND EXISTS (
           SELECT 1 FROM families
           WHERE families.id = redemptions.family_id
             AND families.star_reset_local_date IS NOT NULL
             AND families.star_reset_local_date <> ?
         )`,
    )
    .bind(resolvedAt, familyId, dayStart, today);
}

function rejectPending(db: D1Database, familyId: string, today: string, dayStart: string, resolvedAt: string): D1Prepared {
  return db
    .prepare(
      `UPDATE redemptions
       SET status = 'rejected',
           resolved_at = ?,
           resolved_by_parent_id = NULL,
           resolution_source = 'day_roll'
       WHERE family_id = ?
         AND status = 'pending'
         AND requested_at < ?
         AND EXISTS (
           SELECT 1 FROM families
           WHERE id = ?
             AND star_reset_local_date IS NOT NULL
             AND star_reset_local_date <> ?
         )`,
    )
    .bind(resolvedAt, familyId, dayStart, familyId, today);
}

function clearBalance(db: D1Database, familyId: string, today: string): D1Prepared {
  return db
    .prepare(
      `UPDATE families
       SET star_reset_local_date = ?,
           star_balance = 0
       WHERE id = ?
         AND star_reset_local_date IS NOT NULL
         AND star_reset_local_date <> ?`,
    )
    .bind(today, familyId, today);
}
