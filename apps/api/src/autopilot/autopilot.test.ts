import { test } from 'node:test';
import assert from 'node:assert/strict';
import { localHour, nextDailyRun } from './autopilot.schedule';

test('nextDailyRun finds the next local run hour', () => {
  // 2026-11-24 10:15 UTC = 15:15 in Karachi (UTC+5). Next 09:00 Karachi = 2026-11-25 04:00 UTC.
  const next = nextDailyRun(9, 'Asia/Karachi', new Date('2026-11-24T10:15:00Z'));
  assert.equal(next.toISOString(), '2026-11-25T04:00:00.000Z');
  assert.equal(localHour(next, 'Asia/Karachi'), 9);
});

test('nextDailyRun runs later the same day when the hour has not passed', () => {
  const next = nextDailyRun(18, 'UTC', new Date('2026-11-24T10:15:00Z'));
  assert.equal(next.toISOString(), '2026-11-24T18:00:00.000Z');
});

test('nextDailyRun is always in the future', () => {
  const from = new Date('2026-11-24T09:00:00Z');
  assert.ok(nextDailyRun(9, 'UTC', from) > from);
});
