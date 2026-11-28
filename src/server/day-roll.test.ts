import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { dayRollLog, dayRollRejectLog, text } from '../lib/i18n.ts';
import { localDateISO, startOfLocalDateUtc } from '../lib/time.ts';
import { app } from './app.ts';
import { ensureDayRolled, rollDueFamilies } from './day-roll.ts';
import {
  addTask,
  awardStarburst,
  checkIn,
  kidState,
  parentState,
  redeem,
  resolveRedemption,
  setTimezone,
} from './data.ts';
import { HttpError, PARENT_SESSION_COOKIE, PARENT_SESSION_SECONDS, sha256 } from './http.ts';
import { handleScheduled } from './scheduled.ts';
import { createDb, ORIGIN, SECRET } from './testing.ts';

const NOW = new Date('2026-11-29T01:00:00.000Z');
const HK = 'Asia/Hong_Kong';
const TODAY = '2026-11-29';
const YESTERDAY = '2026-11-28';
const DAY_START = '2026-11-28T16:00:00.000Z';

test('a null reset cursor only records today', async () => {
  const { env, sqlite } = createDb();
  insertRedemption(sqlite, 'red_old', '2026-11-28T10:00:00.000Z');
  const outcome = await ensureDayRolled(env.DB, 'fam_demo', NOW);
  assert.equal(outcome, 'initialized');
  assert.equal(balance(sqlite), 12);
  assert.equal(cursor(sqlite), TODAY);
  assert.equal(redemption(sqlite, 'red_old').status, 'pending');
  assert.equal(redemption(sqlite, 'red_old').resolution_source, null);
  assert.equal(dayRollMessages(sqlite).length, 0);
  assert.equal(await ensureDayRolled(env.DB, 'fam_demo', NOW), 'noop');
  assert.equal(balance(sqlite), 12);
});

test('a previous local date clears stars, declines old pending, and keeps history', async () => {
  const { env, sqlite } = createDb();
  sqlite.prepare(`UPDATE families SET star_balance = 30, star_reset_local_date = ? WHERE id = 'fam_demo'`).run(YESTERDAY);
  sqlite
    .prepare(
      `INSERT INTO checkins (id, family_id, task_id, child_id, local_date, points, created_at)
       VALUES ('check_old', 'fam_demo', 'task_brush', 'chi_demo', ?, 2, '2026-11-28T02:00:00.000Z')`,
    )
    .run(YESTERDAY);
  insertRedemption(sqlite, 'red_old', '2026-11-28T15:00:00.000Z', 'pending', 8, '听一集故事');
  insertRedemption(sqlite, 'red_boundary', DAY_START);
  insertRedemption(sqlite, 'red_today', NOW.toISOString());
  sqlite
    .prepare(
      `INSERT INTO redemptions (id, family_id, reward_id, reward_name, cost, status, requested_at, resolved_at, resolved_by_parent_id)
       VALUES ('red_done', 'fam_demo', 'reward_ice', '吃冰淇淋', 10, 'approved', '2026-11-27T01:00:00.000Z', '2026-11-27T02:00:00.000Z', 'par_demo_1')`,
    )
    .run();
  const seed = sqlite.prepare(`SELECT message FROM activity_log WHERE id = 'log_seed_init'`).get() as { message: string };

  assert.equal(await ensureDayRolled(env.DB, 'fam_demo', NOW), 'rolled');
  assert.equal(balance(sqlite), 0);
  assert.equal(cursor(sqlite), TODAY);
  const old = redemption(sqlite, 'red_old');
  assert.equal(old.status, 'rejected');
  assert.equal(old.resolution_source, 'day_roll');
  assert.equal(old.resolved_by_parent_id, null);
  assert.equal(old.resolved_at, NOW.toISOString());
  assert.equal(redemption(sqlite, 'red_boundary').status, 'pending');
  assert.equal(redemption(sqlite, 'red_today').status, 'pending');
  const done = redemption(sqlite, 'red_done');
  assert.equal(done.status, 'approved');
  assert.equal(done.resolution_source, null);
  assert.equal(done.resolved_by_parent_id, 'par_demo_1');
  const kept = sqlite.prepare(`SELECT local_date, points FROM checkins WHERE id = 'check_old'`).get() as {
    local_date: string;
    points: number;
  };
  assert.equal(kept.local_date, YESTERDAY);
  assert.equal(kept.points, 2);
  assert.equal((sqlite.prepare(`SELECT message FROM activity_log WHERE id = 'log_seed_init'`).get() as { message: string }).message, seed.message);
  assert.deepEqual(dayRollMessages(sqlite), [dayRollLog(TODAY, HK, 30, 1)]);
  assert.deepEqual(dayRollRejectMessages(sqlite), [dayRollRejectLog('听一集故事', 8)]);
  for (const message of [...dayRollMessages(sqlite), ...dayRollRejectMessages(sqlite)]) {
    assert.equal(message.includes('返还'), false);
    assert.equal(message.includes('returned'), false);
    assert.equal(message.includes('退回'), false);
  }

  assert.equal((await checkIn(env.DB, 'fam_demo', 'chi_demo', 'task_brush', 'en', NOW)).already, false);
  assert.equal(balance(sqlite), 2);
  const state = await kidState(env.DB, 'fam_demo', 'chi_demo', NOW);
  assert.equal(state.tasks.find((task) => task.id === 'task_brush')?.count, 1);
  assert.equal(countCheckins(sqlite, 'task_brush', YESTERDAY), 1);
  assert.equal(countCheckins(sqlite, 'task_brush', TODAY), 1);
  const logged = dayRollMessages(sqlite).length;
  insertRedemption(sqlite, 'red_after', NOW.toISOString());
  assert.equal(await ensureDayRolled(env.DB, 'fam_demo', NOW), 'noop');
  assert.equal(balance(sqlite), 2);
  assert.equal(dayRollMessages(sqlite).length, logged);
  assert.equal(redemption(sqlite, 'red_after').status, 'pending');
  assert.equal(redemption(sqlite, 'red_boundary').status, 'pending');
});

test('stars earned after the roll are not cleared by a second reset', async () => {
  const { env, sqlite } = createDb();
  sqlite.prepare(`UPDATE families SET star_balance = 100, star_reset_local_date = ? WHERE id = 'fam_demo'`).run(YESTERDAY);
  const checked = await checkIn(env.DB, 'fam_demo', 'chi_demo', 'task_brush', 'en', NOW);
  assert.equal(checked.already, false);
  assert.equal(balance(sqlite), 2);
  assert.equal(cursor(sqlite), TODAY);
  assert.equal(await ensureDayRolled(env.DB, 'fam_demo', NOW), 'noop');
  assert.equal(balance(sqlite), 2);
  assert.equal(countCheckins(sqlite, 'task_brush', TODAY), 1);
});

test('an awarded Star Burst stays spent and hidden after the balance is cleared', async () => {
  const { env, sqlite } = createDb();
  await addTask(env.DB, 'fam_demo', 'Math prize', 50, 'en', { kind: 'starburst' });
  const firstId = (sqlite.prepare(`SELECT id FROM tasks WHERE name = 'Math prize'`).get() as { id: string }).id;
  await awardStarburst(env.DB, 'fam_demo', 'par_demo_1', firstId, 'en', NOW);
  assert.equal(balance(sqlite), 62);
  sqlite.prepare(`UPDATE families SET star_reset_local_date = ? WHERE id = 'fam_demo'`).run(YESTERDAY);
  await expectStatus(awardStarburst(env.DB, 'fam_demo', 'par_demo_1', firstId, 'en', NOW), 409);
  assert.equal(balance(sqlite), 0);
  assert.equal((sqlite.prepare(`SELECT COUNT(*) AS n FROM starburst_awards WHERE task_id = ?`).get(firstId) as { n: number }).n, 1);
  const hidden = await kidState(env.DB, 'fam_demo', 'chi_demo', NOW);
  assert.equal(hidden.tasks.some((task) => task.id === firstId), false);
  const catalog = await parentState(env.DB, 'fam_demo', 'willis.parent1@example.com', 'par_demo_1', NOW);
  assert.equal(catalog.tasks.find((task) => task.id === firstId)?.awarded, true);

  await addTask(env.DB, 'fam_demo', 'Science prize', 40, 'en', { kind: 'starburst' });
  const secondId = (sqlite.prepare(`SELECT id FROM tasks WHERE name = 'Science prize'`).get() as { id: string }).id;
  assert.equal((await kidState(env.DB, 'fam_demo', 'chi_demo', NOW)).tasks.some((task) => task.id === secondId), true);
  await awardStarburst(env.DB, 'fam_demo', 'par_demo_1', secondId, 'zh-CN', NOW);
  assert.equal(balance(sqlite), 40);
  assert.equal((await kidState(env.DB, 'fam_demo', 'chi_demo', NOW)).tasks.some((task) => task.id === secondId), false);
  await expectStatus(awardStarburst(env.DB, 'fam_demo', 'par_demo_1', secondId, 'en', NOW), 409);
  assert.equal(balance(sqlite), 40);
});

test('a parent reject refunds and a day-roll decline does not', async () => {
  const { env, sqlite } = createDb();
  await ensureDayRolled(env.DB, 'fam_demo', NOW);
  await redeem(env.DB, 'fam_demo', 'reward_story', 'en', NOW);
  assert.equal(balance(sqlite), 7);
  const pendingId = (sqlite.prepare(`SELECT id FROM redemptions WHERE status = 'pending'`).get() as { id: string }).id;
  await resolveRedemption(env.DB, 'fam_demo', 'par_demo_1', pendingId, 'rejected', 'en', NOW);
  assert.equal(balance(sqlite), 12);
  assert.equal(redemption(sqlite, pendingId).resolution_source, 'parent');
  assert.match(
    (sqlite.prepare(`SELECT message FROM activity_log ORDER BY rowid DESC LIMIT 1`).get() as { message: string }).message,
    /returned/,
  );

  await redeem(env.DB, 'fam_demo', 'reward_story', 'zh-CN', NOW);
  const approveId = (sqlite.prepare(`SELECT id FROM redemptions WHERE status = 'pending'`).get() as { id: string }).id;
  assert.equal(balance(sqlite), 7);
  await resolveRedemption(env.DB, 'fam_demo', 'par_demo_1', approveId, 'approved', 'zh-CN', NOW);
  assert.equal(balance(sqlite), 7);
  assert.equal(redemption(sqlite, approveId).status, 'approved');
  assert.equal(redemption(sqlite, approveId).resolution_source, 'parent');

  sqlite.prepare(`UPDATE families SET star_balance = 30, star_reset_local_date = ? WHERE id = 'fam_demo'`).run(YESTERDAY);
  insertRedemption(sqlite, 'red_yesterday', '2026-11-28T12:00:00.000Z', 'pending', 9, '看一集动画片');
  await expectStatus(resolveRedemption(env.DB, 'fam_demo', 'par_demo_1', 'red_yesterday', 'approved', 'en', NOW), 409);
  assert.equal(balance(sqlite), 0);
  assert.equal(redemption(sqlite, 'red_yesterday').status, 'rejected');
  assert.equal(redemption(sqlite, 'red_yesterday').resolution_source, 'day_roll');
  await expectStatus(resolveRedemption(env.DB, 'fam_demo', 'par_demo_2', 'red_yesterday', 'rejected', 'zh-CN', NOW), 409);
  assert.equal(balance(sqlite), 0);
  assert.equal(redemption(sqlite, 'red_yesterday').resolution_source, 'day_roll');
  assert.equal(redemption(sqlite, 'red_yesterday').resolved_by_parent_id, null);
});

test('redeem rolls the day before it deducts stars', async () => {
  const { env, sqlite } = createDb();
  sqlite.prepare(`UPDATE families SET star_balance = 100, star_reset_local_date = ? WHERE id = 'fam_demo'`).run(YESTERDAY);
  insertRedemption(sqlite, 'red_old', '2026-11-28T08:00:00.000Z');
  await expectStatus(redeem(env.DB, 'fam_demo', 'reward_story', 'en', NOW), 400);
  assert.equal(balance(sqlite), 0);
  assert.equal(redemption(sqlite, 'red_old').status, 'rejected');
  assert.equal(redemption(sqlite, 'red_old').resolution_source, 'day_roll');
  assert.equal((sqlite.prepare(`SELECT COUNT(*) AS n FROM redemptions WHERE requested_at >= ?`).get(DAY_START) as { n: number }).n, 0);
});

test('changing timezone does not clear stars or decline redemptions', async () => {
  const { env, sqlite } = createDb();
  const target = differentZone(HK, NOW);
  const targetToday = localDateISO(target, NOW);
  sqlite.prepare(`UPDATE families SET star_balance = 25, star_reset_local_date = ? WHERE id = 'fam_demo'`).run(TODAY);
  insertRedemption(sqlite, 'red_open', NOW.toISOString(), 'pending', 5, '听一集故事');
  await setTimezone(env.DB, 'fam_demo', target, 'en', NOW);
  assert.equal(balance(sqlite), 25);
  assert.equal(cursor(sqlite), targetToday);
  assert.equal(redemption(sqlite, 'red_open').status, 'pending');
  assert.equal(redemption(sqlite, 'red_open').resolution_source, null);
  assert.equal(dayRollMessages(sqlite).length, 0);
  assert.equal(await ensureDayRolled(env.DB, 'fam_demo', NOW), 'noop');
  assert.equal(balance(sqlite), 25);
  assert.equal(redemption(sqlite, 'red_open').status, 'pending');
  const state = await parentState(env.DB, 'fam_demo', 'willis.parent1@example.com', 'par_demo_1', NOW);
  assert.equal(state.balance, 25);
  assert.equal(state.pending.length, 1);

  sqlite.prepare(`UPDATE families SET timezone = ?, star_balance = 25, star_reset_local_date = NULL WHERE id = 'fam_demo'`).run(HK);
  await setTimezone(env.DB, 'fam_demo', target, 'zh-CN', NOW);
  assert.equal(cursor(sqlite), null);
  assert.equal(balance(sqlite), 25);
  assert.equal(redemption(sqlite, 'red_open').status, 'pending');
  assert.equal(await ensureDayRolled(env.DB, 'fam_demo', NOW), 'initialized');
  assert.equal(cursor(sqlite), targetToday);
  assert.equal(balance(sqlite), 25);
  assert.equal(redemption(sqlite, 'red_open').status, 'pending');

  sqlite.prepare(`UPDATE families SET timezone = ?, star_reset_local_date = ? WHERE id = 'fam_demo'`).run(HK, TODAY);
  await setTimezone(env.DB, 'fam_demo', 'Asia/Shanghai', 'en', NOW);
  assert.equal(cursor(sqlite), TODAY);
  assert.equal(balance(sqlite), 25);
  assert.equal(redemption(sqlite, 'red_open').status, 'pending');
});

test('only the family whose local date has changed is reset', async () => {
  const { env, sqlite } = createDb();
  const instant = new Date('2026-11-28T16:30:00.000Z');
  assert.equal(localDateISO(HK, instant), '2026-11-29');
  assert.equal(localDateISO('America/Los_Angeles', instant), '2026-11-28');
  sqlite.prepare(`UPDATE families SET star_balance = 11, star_reset_local_date = '2026-11-28' WHERE id = 'fam_demo'`).run();
  insertFamily(sqlite, 'fam_la', 'America/Los_Angeles', 9, 'STAR-9001', '2026-11-28');
  insertFamily(sqlite, 'fam_new', HK, 4, 'STAR-9002', null);
  insertRedemption(sqlite, 'red_la', '2026-11-28T15:00:00.000Z', 'pending', 3, 'Story', 'fam_la');
  const result = await rollDueFamilies(env.DB, instant);
  assert.deepEqual(result.rolled, ['fam_demo']);
  assert.deepEqual(result.initialized, ['fam_new']);
  assert.equal(balance(sqlite), 0);
  assert.equal(cursor(sqlite), '2026-11-29');
  assert.equal(familyBalance(sqlite, 'fam_la'), 9);
  assert.equal(familyCursor(sqlite, 'fam_la'), '2026-11-28');
  assert.equal(redemption(sqlite, 'red_la').status, 'pending');
  assert.equal(familyBalance(sqlite, 'fam_new'), 4);
  assert.equal(familyCursor(sqlite, 'fam_new'), '2026-11-29');

  const again = createDb();
  again.sqlite.prepare(`UPDATE families SET star_balance = 11, star_reset_local_date = '2026-11-28' WHERE id = 'fam_demo'`).run();
  insertFamily(again.sqlite, 'fam_la', 'America/Los_Angeles', 9, 'STAR-9001', '2026-11-28');
  await handleScheduled({ scheduledTime: instant.getTime(), cron: '* * * * *' }, { DB: again.env.DB });
  assert.equal(balance(again.sqlite), 0);
  assert.equal(familyBalance(again.sqlite, 'fam_la'), 9);
  await handleScheduled({}, {});
});

test('HTTP routes roll the day before they read or write the balance', async () => {
  const { env, sqlite } = createDb();
  const now = new Date();
  const today = localDateISO(HK, now);
  const yesterday = previousDate(today);
  const dayStart = startOfLocalDateUtc(HK, today).toISOString();
  const before = new Date(Date.parse(dayStart) - 60_000).toISOString();
  const child = await childCookie(env);
  const parent = await parentCookie(sqlite);
  grantPasskey(sqlite);

  arm(sqlite, yesterday, 80);
  insertRedemption(sqlite, 'red_kid', before);
  const kid = await app.fetch(get('/api/kid/state', child), env);
  assert.equal(kid.status, 200);
  assert.equal(((await kid.json()) as { balance: number }).balance, 0);
  assert.equal(redemption(sqlite, 'red_kid').resolution_source, 'day_roll');

  arm(sqlite, yesterday, 80);
  insertRedemption(sqlite, 'red_parent', before);
  const parentView = await app.fetch(get('/api/parent/state', parent), env);
  const parentBody = (await parentView.json()) as { balance: number; pending: unknown[]; logs: { text: string }[] };
  assert.equal(parentBody.balance, 0);
  assert.equal(parentBody.pending.length, 0);
  assert.match(parentBody.logs[0].text, /no refund/);
  assert.equal(parentBody.logs[0].text.includes('returned'), false);

  arm(sqlite, yesterday, 100);
  const checked = await app.fetch(post('/api/kid/checkin', { taskId: 'task_brush' }, child), env);
  const checkedBody = (await checked.json()) as { already: boolean; state: { balance: number } };
  assert.equal(checkedBody.already, false);
  assert.equal(checkedBody.state.balance, 2);

  arm(sqlite, yesterday, 100);
  const redeemed = await app.fetch(post('/api/kid/redeem', { rewardId: 'reward_story' }, child), env);
  assert.equal(redeemed.status, 400);
  assert.equal(((await redeemed.json()) as { message: string }).message, text('en').needStars);
  assert.equal(balance(sqlite), 0);
  assert.equal((sqlite.prepare(`SELECT COUNT(*) AS n FROM redemptions WHERE status = 'pending'`).get() as { n: number }).n, 0);

  arm(sqlite, yesterday, 40);
  insertRedemption(sqlite, 'red_late', before, 'pending', 6, '买一个玩具');
  const approved = await app.fetch(post('/api/parent/redemptions/red_late/approve', {}, parent), env);
  assert.equal(approved.status, 409);
  assert.equal(((await approved.json()) as { message: string }).message, text('en').alreadyResolved);
  assert.equal(balance(sqlite), 0);
  assert.equal(redemption(sqlite, 'red_late').resolution_source, 'day_roll');
  const rejected = await app.fetch(post('/api/parent/redemptions/red_late/reject', {}, `${parent}; ks_lang=zh-CN`), env);
  assert.equal(rejected.status, 409);
  assert.equal(balance(sqlite), 0);
  assert.equal(((await rejected.json()) as { message: string }).message, text('zh-CN').alreadyResolved);
  assert.equal(redemption(sqlite, 'red_late').resolution_source, 'day_roll');

  await addTask(env.DB, 'fam_demo', 'Math prize', 50, 'en', { kind: 'starburst' });
  const burstId = (sqlite.prepare(`SELECT id FROM tasks WHERE name = 'Math prize'`).get() as { id: string }).id;
  arm(sqlite, yesterday, 100);
  const awarded = await app.fetch(post(`/api/parent/tasks/${burstId}/award`, {}, parent), env);
  const awardedBody = (await awarded.json()) as { state: { balance: number } };
  assert.equal(awarded.status, 200);
  assert.equal(awardedBody.state.balance, 50);
  const again = await app.fetch(post(`/api/parent/tasks/${burstId}/award`, {}, parent), env);
  assert.equal(again.status, 409);
  assert.equal(balance(sqlite), 50);

  arm(sqlite, today, 12);
  await redeem(env.DB, 'fam_demo', 'reward_ice', 'en', now);
  assert.equal(balance(sqlite), 2);
  const openId = (sqlite.prepare(`SELECT id FROM redemptions WHERE status = 'pending'`).get() as { id: string }).id;
  const parentReject = await app.fetch(post(`/api/parent/redemptions/${openId}/reject`, {}, parent), env);
  const rejectBody = (await parentReject.json()) as { toast: string; state: { balance: number } };
  assert.equal(parentReject.status, 200);
  assert.equal(rejectBody.toast, text('en').rejected);
  assert.equal(rejectBody.state.balance, 12);
  assert.equal(redemption(sqlite, openId).resolution_source, 'parent');

  const zone = differentZone(HK, now);
  arm(sqlite, localDateISO(HK, now), 25);
  insertRedemption(sqlite, 'red_zone', now.toISOString());
  const shifted = await app.fetch(patch('/api/parent/family', { timezone: zone }, parent), env);
  const shiftedBody = (await shifted.json()) as { toast: string; state: { balance: number; pending: unknown[] } };
  assert.equal(shifted.status, 200);
  assert.equal(shiftedBody.toast, text('en').timezoneSaved);
  assert.equal(shiftedBody.state.balance, 25);
  assert.equal(shiftedBody.state.pending.length, 1);
  assert.equal(cursor(sqlite), localDateISO(zone, now));
  assert.equal(redemption(sqlite, 'red_zone').status, 'pending');
  assert.equal(dayRollMessages(sqlite).some((message) => message.includes(localDateISO(zone, now))), false);
});

test('migration 0005 adds columns and does not rewrite existing rows', () => {
  const sqlite = new DatabaseSync(':memory:');
  for (const file of ['0001_schema.sql', '0002_seed_demo.sql', '0003_passkeys.sql', '0004_daily_checkin_and_starburst.sql']) {
    sqlite.exec(readFileSync(new URL(`../../migrations/${file}`, import.meta.url), 'utf8'));
  }
  sqlite.prepare(`UPDATE families SET star_balance = 42 WHERE id = 'fam_demo'`).run();
  sqlite
    .prepare(
      `INSERT INTO checkins (id, family_id, task_id, child_id, local_date, points, created_at)
       VALUES ('check_keep', 'fam_demo', 'task_eat', 'chi_demo', '2026-11-18', 2, '2026-11-18T01:00:00.000Z')`,
    )
    .run();
  sqlite
    .prepare(
      `INSERT INTO redemptions (id, family_id, reward_name, cost, status, requested_at, resolved_at, resolved_by_parent_id)
       VALUES ('red_keep', 'fam_demo', '听一集故事', 5, 'pending', '2026-11-18T01:00:00.000Z', NULL, NULL)`,
    )
    .run();
  sqlite
    .prepare(
      `INSERT INTO redemptions (id, family_id, reward_name, cost, status, requested_at, resolved_at, resolved_by_parent_id)
       VALUES ('red_past', 'fam_demo', '吃冰淇淋', 10, 'approved', '2026-11-17T01:00:00.000Z', '2026-11-17T02:00:00.000Z', 'par_demo_1')`,
    )
    .run();
  sqlite
    .prepare(
      `INSERT INTO starburst_awards (id, family_id, task_id, child_id, parent_id, points, created_at)
       VALUES ('award_keep', 'fam_demo', 'task_homework', 'chi_demo', 'par_demo_1', 5, '2026-11-18T03:00:00.000Z')`,
    )
    .run();
  const beforeLog = sqlite.prepare(`SELECT message, created_at FROM activity_log WHERE id = 'log_seed_init'`).get();
  const sql = readFileSync(new URL('../../migrations/0005_daily_star_reset.sql', import.meta.url), 'utf8');
  const executable = sql.replace(/--.*$/gm, '');
  assert.doesNotMatch(executable, /star_balance/);
  assert.doesNotMatch(executable, /\bUPDATE\b/i);
  assert.doesNotMatch(executable, /\bDELETE\b/i);
  assert.doesNotMatch(executable, /checkins/i);
  assert.doesNotMatch(executable, /starburst_awards/i);
  assert.doesNotMatch(executable, /activity_log/i);
  sqlite.exec(sql);

  assert.equal(familyBalance(sqlite, 'fam_demo'), 42);
  assert.equal(familyCursor(sqlite, 'fam_demo'), null);
  const keptCheckin = sqlite.prepare(`SELECT local_date, points FROM checkins WHERE id = 'check_keep'`).get() as {
    local_date: string;
    points: number;
  };
  assert.equal(keptCheckin.local_date, '2026-11-18');
  assert.equal(keptCheckin.points, 2);
  const keptPending = redemption(sqlite, 'red_keep');
  assert.equal(keptPending.status, 'pending');
  assert.equal(keptPending.resolution_source, null);
  assert.equal(keptPending.resolved_by_parent_id, null);
  const keptPast = redemption(sqlite, 'red_past');
  assert.equal(keptPast.status, 'approved');
  assert.equal(keptPast.resolution_source, null);
  assert.equal(keptPast.resolved_by_parent_id, 'par_demo_1');
  assert.equal((sqlite.prepare(`SELECT COUNT(*) AS n FROM starburst_awards WHERE id = 'award_keep'`).get() as { n: number }).n, 1);
  assert.deepEqual(sqlite.prepare(`SELECT message, created_at FROM activity_log WHERE id = 'log_seed_init'`).get(), beforeLog);
  const familyColumns = (sqlite.prepare(`PRAGMA table_info(families)`).all() as { name: string }[]).map((column) => column.name);
  const redemptionColumns = (sqlite.prepare(`PRAGMA table_info(redemptions)`).all() as { name: string }[]).map((column) => column.name);
  assert.equal(familyColumns.includes('star_reset_local_date'), true);
  assert.equal(redemptionColumns.includes('resolution_source'), true);
  assert.throws(() => sqlite.prepare(`UPDATE redemptions SET resolution_source = 'system' WHERE id = 'red_keep'`).run());
});

test('reset warnings sit on the kid and parent views and the worker entry stays guarded', () => {
  const kid = readFileSync(new URL('../pages/kid.astro', import.meta.url), 'utf8');
  const parent = readFileSync(new URL('../pages/parent.astro', import.meta.url), 'utf8');
  const readme = readFileSync(new URL('../../README.md', import.meta.url), 'utf8');
  const source = readFileSync(new URL('./day-roll.ts', import.meta.url), 'utf8');
  const config = readFileSync(new URL('../../wrangler.jsonc', import.meta.url), 'utf8');
  assert.match(kid, /midnightResetKid/);
  assert.match(parent, /midnightResetParent/);
  assert.match(parent, /id="timezone"/);
  assert.match(parent, /id="tz-reset-note"/);
  assert.match(parent, /id="balance-reset-note"/);
  assert.match(readme, /day_roll/);
  assert.match(readme, /next local midnight/);
  assert.match(source, /star_balance = 0/);
  assert.match(source, /star_reset_local_date IS NOT NULL/);
  assert.match(source, /star_reset_local_date <> \?/);
  assert.equal(source.includes('resolveRedemption'), false);
  assert.equal(source.includes('SET star_balance = 0;'), false);
  assert.match(config, /"crons": \["\* \* \* \* \*"\]/);
  assert.equal(config.match(/95fe69c2-ef47-4183-a19f-b4fdca3349a7/g)?.length, 2);
});

function balance(sqlite: DatabaseSync): number {
  return familyBalance(sqlite, 'fam_demo');
}

function familyBalance(sqlite: DatabaseSync, familyId: string): number {
  return (sqlite.prepare(`SELECT star_balance AS n FROM families WHERE id = ?`).get(familyId) as { n: number }).n;
}

function cursor(sqlite: DatabaseSync): string | null {
  return familyCursor(sqlite, 'fam_demo');
}

function familyCursor(sqlite: DatabaseSync, familyId: string): string | null {
  return (sqlite.prepare(`SELECT star_reset_local_date AS d FROM families WHERE id = ?`).get(familyId) as { d: string | null }).d;
}

function redemption(sqlite: DatabaseSync, id: string): {
  status: string;
  resolution_source: string | null;
  resolved_by_parent_id: string | null;
  resolved_at: string | null;
} {
  return sqlite.prepare(
    `SELECT status, resolution_source, resolved_by_parent_id, resolved_at FROM redemptions WHERE id = ?`,
  ).get(id) as {
    status: string;
    resolution_source: string | null;
    resolved_by_parent_id: string | null;
    resolved_at: string | null;
  };
}

function insertRedemption(
  sqlite: DatabaseSync,
  id: string,
  requestedAt: string,
  status = 'pending',
  cost = 5,
  name = '听一集故事',
  familyId = 'fam_demo',
): void {
  sqlite
    .prepare(
      `INSERT INTO redemptions (id, family_id, reward_id, reward_name, cost, status, requested_at)
       VALUES (?, ?, 'reward_story', ?, ?, ?, ?)`,
    )
    .run(id, familyId, name, cost, status, requestedAt);
}

function insertFamily(
  sqlite: DatabaseSync,
  id: string,
  timezone: string,
  stars: number,
  code: string,
  resetDate: string | null,
): void {
  sqlite
    .prepare(
      `INSERT INTO families (id, name, timezone, family_code, star_balance, created_at, star_reset_local_date)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(id, id, timezone, code, stars, '2026-11-01T00:00:00.000Z', resetDate);
}

function dayRollMessages(sqlite: DatabaseSync): string[] {
  return (sqlite.prepare(`SELECT message FROM activity_log WHERE message LIKE 'Day roll (%' ORDER BY rowid`).all() as { message: string }[]).map(
    (row) => row.message,
  );
}

function dayRollRejectMessages(sqlite: DatabaseSync): string[] {
  return (sqlite.prepare(`SELECT message FROM activity_log WHERE message LIKE 'Day roll declined%' ORDER BY rowid`).all() as { message: string }[]).map(
    (row) => row.message,
  );
}

function countCheckins(sqlite: DatabaseSync, taskId: string, localDate: string): number {
  return (sqlite.prepare(`SELECT COUNT(*) AS n FROM checkins WHERE task_id = ? AND local_date = ?`).get(taskId, localDate) as { n: number }).n;
}

function arm(sqlite: DatabaseSync, resetDate: string, stars: number): void {
  sqlite.prepare(`DELETE FROM redemptions WHERE family_id = 'fam_demo'`).run();
  sqlite.prepare(`UPDATE families SET star_balance = ?, star_reset_local_date = ? WHERE id = 'fam_demo'`).run(stars, resetDate);
}

function previousDate(iso: string): string {
  const [year, month, day] = iso.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
}

function differentZone(current: string, now: Date): string {
  const today = localDateISO(current, now);
  const zone = ['Pacific/Kiritimati', 'Pacific/Pago_Pago', 'America/Los_Angeles'].find((item) => localDateISO(item, now) !== today);
  assert.ok(zone);
  return zone;
}

async function expectStatus(promise: Promise<unknown>, status: number): Promise<void> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof HttpError);
    assert.equal(error.status, status);
    return;
  }
  assert.fail(`expected HTTP ${status}`);
}

async function childCookie(env: Env): Promise<string> {
  const response = await app.fetch(
    new Request(`${ORIGIN}/api/auth/child`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ORIGIN },
      body: JSON.stringify({ familyCode: 'STAR-4821' }),
    }),
    env,
  );
  assert.equal(response.status, 200);
  const cookie = response.headers.getSetCookie().find((item) => item.startsWith('ks_child_session='));
  assert.ok(cookie);
  return cookie.split(';')[0];
}

async function parentCookie(sqlite: DatabaseSync): Promise<string> {
  const token = `parent-${crypto.randomUUID()}`;
  const now = new Date().toISOString();
  const expires = new Date(Date.now() + PARENT_SESSION_SECONDS * 1000).toISOString();
  sqlite
    .prepare(
      `INSERT INTO sessions (id, token_hash, role, family_id, parent_id, expires_at, created_at)
       VALUES (?, ?, 'parent', 'fam_demo', 'par_demo_1', ?, ?)`,
    )
    .run(crypto.randomUUID(), await sha256(`${SECRET}:${token}`), expires, now);
  return `${PARENT_SESSION_COOKIE}=${encodeURIComponent(token)}`;
}

function grantPasskey(sqlite: DatabaseSync): void {
  sqlite
    .prepare(
      `INSERT INTO parent_passkeys (id, parent_id, credential_id, public_key, sign_count, created_at)
       VALUES ('pk_day_roll', 'par_demo_1', 'not-a-real-credential', 'not-a-real-key', 0, ?)`,
    )
    .run(new Date().toISOString());
}

function get(path: string, cookie: string): Request {
  return new Request(`${ORIGIN}${path}`, { headers: { cookie } });
}

function post(path: string, body: unknown, cookie: string): Request {
  return new Request(`${ORIGIN}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: ORIGIN, cookie },
    body: JSON.stringify(body),
  });
}

function patch(path: string, body: unknown, cookie: string): Request {
  return new Request(`${ORIGIN}${path}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', origin: ORIGIN, cookie },
    body: JSON.stringify(body),
  });
}
