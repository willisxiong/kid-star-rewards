import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { text } from '../lib/i18n.ts';
import { parseDeductionNote } from '../lib/validate.ts';
import { app } from './app.ts';
import {
  addDeductionItem,
  archiveDeductionItem,
  deductStars,
  kidState,
  parentState,
  undoDeduction,
  updateDeductionItem,
} from './data.ts';
import { HttpError, PARENT_SESSION_COOKIE, PARENT_SESSION_SECONDS, sha256 } from './http.ts';
import { createDb, ORIGIN, SECRET } from './testing.ts';

const DAY1 = new Date('2026-11-28T04:00:00.000Z');
const DAY2 = new Date('2026-11-29T04:00:00.000Z');

test('migration 0006 creates empty tables and does not rewrite existing rows', () => {
  const sqlite = new DatabaseSync(':memory:');
  for (const file of ['0001_schema.sql', '0002_seed_demo.sql', '0003_passkeys.sql', '0004_daily_checkin_and_starburst.sql', '0005_daily_star_reset.sql']) {
    sqlite.exec(readFileSync(new URL(`../../migrations/${file}`, import.meta.url), 'utf8'));
  }
  sqlite.prepare(`UPDATE families SET star_balance = 42, star_reset_local_date = '2026-11-28' WHERE id = 'fam_demo'`).run();
  sqlite
    .prepare(
      `INSERT INTO checkins (id, family_id, task_id, child_id, local_date, points, created_at)
       VALUES ('check_keep', 'fam_demo', 'task_eat', 'chi_demo', '2026-11-28', 2, '2026-11-28T01:00:00.000Z')`,
    )
    .run();
  const beforeLog = sqlite.prepare(`SELECT message FROM activity_log WHERE id = 'log_seed_init'`).get();
  const sql = readFileSync(new URL('../../migrations/0006_parent_deductions.sql', import.meta.url), 'utf8');
  const executable = sql.replace(/--.*$/gm, '');
  assert.doesNotMatch(executable, /\bUPDATE\b/i);
  assert.doesNotMatch(executable, /\bDELETE\b/i);
  assert.doesNotMatch(executable, /star_balance/);
  assert.doesNotMatch(executable, /INSERT\s+INTO\s+deduction/i);
  sqlite.exec(sql);
  assert.equal(balance(sqlite), 42);
  assert.equal((sqlite.prepare(`SELECT star_reset_local_date AS d FROM families WHERE id = 'fam_demo'`).get() as { d: string }).d, '2026-11-28');
  assert.equal((sqlite.prepare(`SELECT points FROM checkins WHERE id = 'check_keep'`).get() as { points: number }).points, 2);
  assert.deepEqual(sqlite.prepare(`SELECT message FROM activity_log WHERE id = 'log_seed_init'`).get(), beforeLog);
  assert.equal(count(sqlite, 'deduction_items'), 0);
  assert.equal(count(sqlite, 'deductions'), 0);
  assert.throws(() => sqlite.prepare(`INSERT INTO deduction_items (id, family_id, name, cost, created_at) VALUES ('x', 'fam_demo', 'Late', 0, 't')`).run());
});

test('parents can create, edit, and archive deduct items without deleting the row', async () => {
  const { env, sqlite } = createDb();
  await addDeductionItem(env.DB, 'fam_demo', 'Toys not put away', 2, 'en');
  const created = await parentState(env.DB, 'fam_demo', 'willis.parent1@example.com', 'par_demo_1');
  assert.equal(created.deductionItems.length, 1);
  assert.equal(created.deductionItems[0]?.name, 'Toys not put away');
  assert.equal(created.deductionItems[0]?.cost, 2);
  const id = created.deductionItems[0]!.id;
  await updateDeductionItem(env.DB, 'fam_demo', id, 'Toys still out', 4, 'zh-CN');
  const edited = await parentState(env.DB, 'fam_demo', 'willis.parent1@example.com', 'par_demo_1');
  assert.equal(edited.deductionItems[0]?.name, 'Toys still out');
  assert.equal(edited.deductionItems[0]?.cost, 4);
  await archiveDeductionItem(env.DB, 'fam_demo', id, 'en');
  const archived = await parentState(env.DB, 'fam_demo', 'willis.parent1@example.com', 'par_demo_1');
  assert.equal(archived.deductionItems.length, 0);
  const row = sqlite.prepare(`SELECT name, cost, active FROM deduction_items WHERE id = ?`).get(id) as {
    name: string;
    cost: number;
    active: number;
  };
  assert.equal(row.active, 0);
  assert.equal(row.name, 'Toys still out');
  assert.equal(row.cost, 4);
  await expectError(updateDeductionItem(env.DB, 'fam_demo', id, 'Nope', 1, 'en'), 404);
  const logs = messages(sqlite);
  assert.match(logs[0], /Archived deduct item/);
  assert.match(logs[1], /编辑扣分事项/);
  assert.match(logs[2], /Added deduct item/);
  assert.equal(logs[0].includes('\n'), false);
});

test('catalog deduct, one-time deduct, note, per-event cost, and save-to-catalog', async () => {
  const { env, sqlite } = createDb();
  await addDeductionItem(env.DB, 'fam_demo', 'Toys not put away', 2, 'en');
  const itemId = (await parentState(env.DB, 'fam_demo', 'a@b.c', 'par_demo_1', DAY1)).deductionItems[0]!.id;
  const deducted = await deductStars(
    env.DB,
    'fam_demo',
    'par_demo_1',
    { itemId, name: null, cost: 5, note: 'Let’s use a gentle voice next time.', saveToCatalog: false },
    'en',
    DAY1,
  );
  assert.equal(deducted.cost, 5);
  assert.equal(deducted.name, 'Toys not put away');
  assert.equal(balance(sqlite), 7);
  await updateDeductionItem(env.DB, 'fam_demo', itemId, 'Renamed later', 9, 'en');
  const again = await deductStars(
    env.DB,
    'fam_demo',
    'par_demo_2',
    { itemId, name: null, cost: 1, note: null, saveToCatalog: false },
    'en',
    DAY1,
  );
  assert.equal(again.name, 'Renamed later');
  assert.equal(balance(sqlite), 6);
  const saved = await deductStars(
    env.DB,
    'fam_demo',
    'par_demo_1',
    { itemId: null, name: 'Late bedtime', cost: 3, note: '  Bed early  ', saveToCatalog: true },
    'zh-CN',
    DAY1,
  );
  assert.equal(saved.name, 'Late bedtime');
  assert.equal(balance(sqlite), 3);
  const plain = await deductStars(
    env.DB,
    'fam_demo',
    'par_demo_1',
    { itemId: null, name: 'One snack', cost: 1, note: '', saveToCatalog: false },
    'en',
    DAY1,
  );
  assert.equal(plain.name, 'One snack');
  assert.equal(balance(sqlite), 2);

  const rows = sqlite
    .prepare(`SELECT item_name, cost, note, item_id, local_date, parent_id FROM deductions WHERE reversal_of IS NULL ORDER BY created_at, rowid`)
    .all() as { item_name: string; cost: number; note: string | null; item_id: string | null; local_date: string; parent_id: string }[];
  assert.equal(rows.length, 4);
  assert.deepEqual(
    rows.map((row) => row.item_name),
    ['Toys not put away', 'Renamed later', 'Late bedtime', 'One snack'],
  );
  assert.equal(rows[0].cost, 5);
  assert.equal(rows[0].note, 'Let’s use a gentle voice next time.');
  assert.equal(rows[0].item_id, itemId);
  assert.equal(rows[0].local_date, '2026-11-28');
  assert.equal(rows[1].parent_id, 'par_demo_2');
  assert.equal(rows[1].cost, 1);
  assert.equal(rows[2].note, 'Bed early');
  assert.ok(rows[2].item_id);
  assert.equal(rows[3].item_id, null);
  assert.equal(rows[3].note, null);
  const catalogCost = sqlite.prepare(`SELECT cost FROM deduction_items WHERE id = ?`).get(itemId) as { cost: number };
  assert.equal(catalogCost.cost, 9);
  const savedItem = sqlite.prepare(`SELECT name, cost, active FROM deduction_items WHERE id = ?`).get(rows[2].item_id) as {
    name: string;
    cost: number;
    active: number;
  };
  assert.equal(savedItem.name, 'Late bedtime');
  assert.equal(savedItem.cost, 3);
  assert.equal(savedItem.active, 1);
  const snack = messages(sqlite).find((message) => message.includes('One snack'));
  assert.match(snack ?? '', /Deducted 1 star for “One snack”/);
  assert.equal((snack ?? '').includes('\n'), false);
  assert.match(messages(sqlite).join('\n'), /因「Late bedtime」扣除 3 星/);
  assert.match(messages(sqlite).join('\n'), /新增扣分事项「Late bedtime」/);
});

test('insufficient balance and a zero balance write no record, log, or balance change', async () => {
  const { env, sqlite } = createDb();
  await addDeductionItem(env.DB, 'fam_demo', 'Fighting with sibling', 3, 'en');
  const itemId = (await parentState(env.DB, 'fam_demo', 'a@b.c', 'par_demo_1')).deductionItems[0]!.id;
  sqlite.prepare(`UPDATE families SET star_balance = 2 WHERE id = 'fam_demo'`).run();
  const logsBefore = count(sqlite, 'activity_log');
  await expectError(
    deductStars(env.DB, 'fam_demo', 'par_demo_1', { itemId, name: null, cost: 3, note: 'nope', saveToCatalog: false }, 'en'),
    400,
    'deductNeedStars',
  );
  assert.equal(balance(sqlite), 2);
  assert.equal(count(sqlite, 'deductions'), 0);
  assert.equal(count(sqlite, 'activity_log'), logsBefore);

  sqlite.prepare(`UPDATE families SET star_balance = 0 WHERE id = 'fam_demo'`).run();
  await expectError(
    deductStars(
      env.DB,
      'fam_demo',
      'par_demo_1',
      { itemId: null, name: 'Anything', cost: 1, note: null, saveToCatalog: true },
      'en',
    ),
    400,
    'deductNeedStars',
  );
  assert.equal(balance(sqlite), 0);
  assert.equal(count(sqlite, 'deductions'), 0);
  assert.equal(count(sqlite, 'deduction_items'), 1);
  assert.equal(count(sqlite, 'activity_log'), logsBefore);
  assert.equal((sqlite.prepare(`SELECT MIN(star_balance) AS n FROM families`).get() as { n: number }).n >= 0, true);
});

test('the same catalog item can be deducted more than once in a day', async () => {
  const { env, sqlite } = createDb();
  await addDeductionItem(env.DB, 'fam_demo', 'Not brushing teeth', 2, 'en');
  const itemId = (await parentState(env.DB, 'fam_demo', 'a@b.c', 'par_demo_1', DAY1)).deductionItems[0]!.id;
  const input = { itemId, name: null, cost: 2, note: null, saveToCatalog: false } as const;
  await deductStars(env.DB, 'fam_demo', 'par_demo_1', input, 'en', DAY1);
  await deductStars(env.DB, 'fam_demo', 'par_demo_1', input, 'en', DAY1);
  assert.equal(balance(sqlite), 8);
  assert.equal(count(sqlite, 'deductions'), 2);
  const state = await parentState(env.DB, 'fam_demo', 'a@b.c', 'par_demo_1', DAY1);
  assert.equal(state.deductions.filter((event) => event.kind === 'deduction' && event.localDate === '2026-11-28').length, 2);
});

test('after the day roll the catalog and history stay, today is empty, and undo is rejected', async () => {
  const { env, sqlite } = createDb();
  await addDeductionItem(env.DB, 'fam_demo', 'Toys not put away', 2, 'en');
  const itemId = (await parentState(env.DB, 'fam_demo', 'a@b.c', 'par_demo_1', DAY1)).deductionItems[0]!.id;
  await deductStars(
    env.DB,
    'fam_demo',
    'par_demo_1',
    { itemId, name: null, cost: 2, note: 'Put them in the box.', saveToCatalog: false },
    'en',
    DAY1,
  );
  assert.equal(balance(sqlite), 10);
  const before = sqlite.prepare(`SELECT item_name, cost, note, local_date, undone_at FROM deductions`).get() as {
    item_name: string;
    cost: number;
    note: string;
    local_date: string;
    undone_at: string | null;
  };
  await expectError(undoDeduction(env.DB, 'fam_demo', 'par_demo_1', deductionId(sqlite), 'en', DAY2), 409, 'deductionUndoClosed');
  assert.equal(balance(sqlite), 0);
  assert.equal(count(sqlite, 'deductions'), 1);
  const after = sqlite.prepare(`SELECT item_name, cost, note, local_date, undone_at FROM deductions`).get() as typeof before;
  assert.deepEqual(after, before);
  const parent = await parentState(env.DB, 'fam_demo', 'a@b.c', 'par_demo_1', DAY2);
  assert.equal(parent.balance, 0);
  assert.equal(parent.deductionItems.length, 1);
  assert.equal(parent.deductionItems[0]?.name, 'Toys not put away');
  assert.equal(parent.deductions.filter((event) => event.localDate === parent.localDate).length, 0);
  assert.equal(parent.deductions.some((event) => event.localDate === '2026-11-28' && event.name === 'Toys not put away'), true);
  const kid = await kidState(env.DB, 'fam_demo', 'chi_demo', DAY2);
  assert.equal(kid.balance, 0);
  assert.equal('deductionItems' in kid, false);
  assert.equal('toast' in kid, false);
  assert.equal(kid.deductions.filter((event) => event.localDate === kid.localDate).length, 0);
  assert.equal(kid.deductions[0]?.name, 'Toys not put away');
  assert.equal(kid.deductions[0]?.cost, 2);
  assert.equal(kid.deductions[0]?.note, 'Put them in the box.');
  assert.equal(kid.localDate, '2026-11-29');
});

test('same-day undo restores the stars and keeps both records', async () => {
  const { env, sqlite } = createDb();
  await deductStars(
    env.DB,
    'fam_demo',
    'par_demo_1',
    { itemId: null, name: 'Fighting with sibling', cost: 3, note: 'Gentle voice.', saveToCatalog: false },
    'en',
    DAY1,
  );
  assert.equal(balance(sqlite), 9);
  const original = deductionId(sqlite);
  const undone = await undoDeduction(env.DB, 'fam_demo', 'par_demo_2', original, 'zh-CN', DAY1);
  assert.equal(undone.cost, 3);
  assert.equal(balance(sqlite), 12);
  await expectError(undoDeduction(env.DB, 'fam_demo', 'par_demo_1', original, 'en', DAY1), 409, 'deductionAlreadyUndone');
  assert.equal(balance(sqlite), 12);
  const rows = sqlite.prepare(`SELECT item_name, cost, undone_at, reversal_of, parent_id FROM deductions ORDER BY created_at, rowid`).all() as {
    item_name: string;
    cost: number;
    undone_at: string | null;
    reversal_of: string | null;
    parent_id: string;
  }[];
  assert.equal(rows.length, 2);
  assert.equal(rows[0].reversal_of, null);
  assert.ok(rows[0].undone_at);
  assert.equal(rows[1].reversal_of, original);
  assert.equal(rows[1].parent_id, 'par_demo_2');
  assert.equal(rows[1].cost, 3);
  assert.equal(rows[0].item_name, rows[1].item_name);
  const kid = await kidState(env.DB, 'fam_demo', 'chi_demo', DAY1);
  assert.equal('deductionItems' in kid, false);
  const deduction = kid.deductions.find((event) => event.kind === 'deduction');
  const reversal = kid.deductions.find((event) => event.kind === 'reversal');
  assert.equal(deduction?.undone, true);
  assert.equal(deduction?.localDate, '2026-11-28');
  assert.equal(reversal?.cost, 3);
  assert.equal(reversal?.reversalOf, original);
  assert.equal(kid.balance, 12);
  assert.match(messages(sqlite)[0], /撤销扣分「Fighting with sibling」，加回 3 星/);
  assert.equal(messages(sqlite)[0].includes('\n'), false);
  assert.notEqual(text('en').deductNeedStars, text('en').needStars);
  assert.equal(text('en').bannerDeduct('Fighting with sibling', 3, kid.balance).includes('punished'), false);
  assert.equal(text('zh-CN').bannerDeduct('吵架', 3, 9).includes('你被惩罚了'), false);
  assert.match(text('en').bannerUndo(3, 12), /3 stars were added back\. You now have 12 stars\./);
  assert.match(text('zh-CN').bannerDeduct('还没把玩具收好', 2, 10), /因为「还没把玩具收好」，被扣了 2 颗星。现在还有 10 颗星。/);
});

test('deduction writes require a parent passkey, and the child payload has no catalog', async () => {
  const { env, sqlite } = createDb();
  const child = await childCookie(env);
  for (const path of ['/api/parent/deduction-items', '/api/parent/deductions', '/api/parent/deductions/some-id/undo']) {
    const response = await app.fetch(post(path, { name: 'Late', cost: 1 }, child), env);
    assert.equal(response.status, 401);
  }
  const parent = await parentCookie(sqlite, 'par_demo_1');
  const locked = await app.fetch(post('/api/parent/deduction-items', { name: 'Late', cost: 1 }, parent), env);
  assert.equal(locked.status, 403);
  assert.equal(((await locked.json()) as { error: string }).error, 'passkey_required');

  grantPasskey(sqlite, 'par_demo_1');
  const created = await app.fetch(post('/api/parent/deduction-items', { name: 'Toys not put away', cost: 2 }, parent), env);
  assert.equal(created.status, 200);
  const createdBody = (await created.json()) as { toast: string; state: { deductionItems: { id: string }[]; balance: number } };
  assert.equal(createdBody.toast, text('en').deductionItemAdded);
  const itemId = createdBody.state.deductionItems[0]!.id;

  const zhParent = `${parent}; ks_lang=zh-CN`;
  const deducted = await app.fetch(
    post('/api/parent/deductions', { itemId, cost: 2, note: 'Put them away together.' }, zhParent),
    env,
  );
  assert.equal(deducted.status, 200);
  const deductedBody = (await deducted.json()) as { toast: string; state: { balance: number; deductions: { id: string; note: string | null }[] } };
  assert.equal(deductedBody.toast, '已扣除 2 颗星');
  assert.equal(deductedBody.state.balance, 10);
  assert.match(messages(sqlite)[0], /因「Toys not put away」扣除 2 星/);
  assert.equal(messages(sqlite)[0].includes('Deducted'), false);

  const english = await app.fetch(new Request(`${ORIGIN}/api/parent/state`, { headers: { cookie: parent } }), env);
  const englishBody = (await english.json()) as { logs: { text: string }[] };
  assert.match(englishBody.logs[0].text, /因「Toys not put away」扣除 2 星/);

  const kidResponse = await app.fetch(new Request(`${ORIGIN}/api/kid/state`, { headers: { cookie: child } }), env);
  assert.equal(kidResponse.status, 200);
  const kidBody = (await kidResponse.json()) as Record<string, unknown> & {
    balance: number;
    deductions: { id: string; name: string; cost: number; createdAt: string; note: string | null; kind: string }[];
  };
  assert.equal(kidBody.balance, 10);
  assert.equal('deductionItems' in kidBody, false);
  assert.equal('toast' in kidBody, false);
  assert.equal('banner' in kidBody, false);
  assert.equal(kidBody.deductions[0]?.name, 'Toys not put away');
  assert.equal(kidBody.deductions[0]?.cost, 2);
  assert.equal(kidBody.deductions[0]?.note, 'Put them away together.');
  assert.equal(typeof kidBody.deductions[0]?.id, 'string');
  assert.equal(typeof kidBody.deductions[0]?.createdAt, 'string');

  grantPasskey(sqlite, 'par_demo_2', 'pk_parent_2');
  const other = await parentCookie(sqlite, 'par_demo_2');
  const edited = await app.fetch(
    request('PATCH', `/api/parent/deduction-items/${itemId}`, { name: 'Toys not put away', cost: 4 }, other),
    env,
  );
  assert.equal(edited.status, 200);
  const short = await app.fetch(post('/api/parent/deductions', { itemId, cost: 99 }, other), env);
  assert.equal(short.status, 400);
  const shortBody = (await short.json()) as { error: string; message: string };
  assert.equal(shortBody.error, 'error');
  assert.equal(shortBody.message, text('en').deductNeedStars);
  assert.notEqual(shortBody.message, text('en').needStars);

  const missing = await app.fetch(post('/api/parent/deductions', { name: '', cost: 1 }, parent), env);
  assert.equal(missing.status, 400);
  const longNote = await app.fetch(post('/api/parent/deductions', { itemId, cost: 1, note: 'x'.repeat(81) }, parent), env);
  assert.equal(longNote.status, 400);
  const longBody = (await longNote.json()) as { message: string };
  assert.equal(longBody.message, text('en').deductionNoteInvalid);
  assert.equal(parseDeductionNote('  hello \n there  '), 'hello   there');
  assert.equal(parseDeductionNote('   '), null);
  assert.equal(parseDeductionNote('y'.repeat(80))?.length, 80);
  assert.equal(parseDeductionNote('y'.repeat(81)), undefined);

  const removed = await app.fetch(request('DELETE', `/api/parent/deduction-items/${itemId}`, {}, parent), env);
  assert.equal(removed.status, 200);
  const afterArchive = await app.fetch(post('/api/parent/deductions', { itemId, cost: 1 }, parent), env);
  assert.equal(afterArchive.status, 404);
  assert.equal(count(sqlite, 'deduction_items'), 1);
  assert.equal((sqlite.prepare(`SELECT active FROM deduction_items WHERE id = ?`).get(itemId) as { active: number }).active, 0);
});

test('kid and parent pages keep the deduction surfaces and do not clamp to zero', () => {
  const parent = readFileSync(new URL('../pages/parent.astro', import.meta.url), 'utf8');
  const kid = readFileSync(new URL('../pages/kid.astro', import.meta.url), 'utf8');
  const client = readFileSync(new URL('../scripts/kid.ts', import.meta.url), 'utf8');
  const sheet = readFileSync(new URL('../scripts/parent-deduct.ts', import.meta.url), 'utf8');
  assert.match(parent, /id="deduct-sheet"/);
  assert.match(parent, /id="deduct-history"/);
  assert.match(parent, /midnightResetParent/);
  assert.match(kid, /id="deduct-banner"/);
  assert.match(kid, /id="today-deduct-section"/);
  assert.match(kid, /id="earlier-deduct-section"/);
  assert.match(kid, /midnightResetKid/);
  assert.match(client, /selectDeductBanner/);
  assert.match(client, /ks-deduct-dismissed/);
  assert.equal(client.includes('WebSocket'), false);
  assert.equal(client.includes('EventSource'), false);
  assert.equal(sheet.includes('window.confirm'), false);
  assert.equal(sheet.includes('floor'), false);
  assert.match(text('en').deductShort(3, 2), /Not enough stars/);
  assert.equal(text('en').deductShort(3, 2).includes('will deduct'), false);
  assert.equal(text('zh-CN').rewardCostPlaceholder, '所需星数');
  assert.equal(text('en').rewardCostPlaceholder, 'Stars');
});

async function expectError(promise: Promise<unknown>, status: number, key?: string): Promise<void> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof HttpError);
    assert.equal(error.status, status);
    if (key) assert.equal(error.key, key);
    return;
  }
  assert.fail(`expected HTTP ${status}`);
}

function balance(sqlite: DatabaseSync): number {
  return (sqlite.prepare(`SELECT star_balance AS n FROM families WHERE id = 'fam_demo'`).get() as { n: number }).n;
}

function count(sqlite: DatabaseSync, table: string): number {
  return (sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
}

function messages(sqlite: DatabaseSync): string[] {
  return (sqlite.prepare(`SELECT message FROM activity_log ORDER BY created_at DESC, rowid DESC`).all() as { message: string }[]).map(
    (row) => row.message,
  );
}

function deductionId(sqlite: DatabaseSync): string {
  return (sqlite.prepare(`SELECT id FROM deductions WHERE reversal_of IS NULL ORDER BY created_at, rowid LIMIT 1`).get() as { id: string }).id;
}

function post(path: string, body: unknown, cookie: string): Request {
  return request('POST', path, body, cookie);
}

function request(method: string, path: string, body: unknown, cookie: string): Request {
  return new Request(`${ORIGIN}${path}`, {
    method,
    headers: { 'content-type': 'application/json', origin: ORIGIN, cookie },
    body: JSON.stringify(body),
  });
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
  return cookie.split(';')[0]!;
}

async function parentCookie(sqlite: DatabaseSync, parentId: string): Promise<string> {
  const token = `parent-${crypto.randomUUID()}`;
  const now = new Date().toISOString();
  const expires = new Date(Date.now() + PARENT_SESSION_SECONDS * 1000).toISOString();
  sqlite
    .prepare(
      `INSERT INTO sessions (id, token_hash, role, family_id, parent_id, expires_at, created_at)
       VALUES (?, ?, 'parent', 'fam_demo', ?, ?, ?)`,
    )
    .run(crypto.randomUUID(), await sha256(`${SECRET}:${token}`), parentId, expires, now);
  return `${PARENT_SESSION_COOKIE}=${encodeURIComponent(token)}`;
}

function grantPasskey(sqlite: DatabaseSync, parentId: string, id = 'pk_count_only'): void {
  sqlite
    .prepare(
      `INSERT INTO parent_passkeys (id, parent_id, credential_id, public_key, sign_count, created_at)
       VALUES (?, ?, ?, 'not-a-real-key', 0, ?)`,
    )
    .run(id, parentId, `cred-${id}`, new Date().toISOString());
}
