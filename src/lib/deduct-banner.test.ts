import assert from 'node:assert/strict';
import test from 'node:test';
import { selectDeductBanner } from './deduct-banner.ts';

test('the banner follows the newest today event id and ignores a toast flag', () => {
  const events = [
    { id: 'older', localDate: '2026-11-29', createdAt: '2026-11-29T01:00:00.000Z', kind: 'deduction' },
    { id: 'newer', localDate: '2026-11-29', createdAt: '2026-11-29T02:00:00.000Z', kind: 'reversal' },
    { id: 'yesterday', localDate: '2026-11-28', createdAt: '2026-11-28T12:00:00.000Z', kind: 'deduction' },
  ];
  assert.equal(selectDeductBanner(events, '2026-11-29', new Set())?.id, 'newer');
  assert.equal(selectDeductBanner(events, '2026-11-29', new Set(['newer'])), null);
  assert.equal(selectDeductBanner(events, '2026-11-30', new Set()), null);
  assert.equal(selectDeductBanner([], '2026-11-29', new Set()), null);
});
