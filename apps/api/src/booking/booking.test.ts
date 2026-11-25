import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildIcs, generateSlots, zonedParts, zonedToUtc } from './booking.utils';

test('zonedToUtc converts local business time to UTC', () => {
  assert.equal(zonedToUtc(2026, 11, 25, 10, 0, 'Asia/Karachi').toISOString(), '2026-11-25T05:00:00.000Z');
  assert.equal(zonedToUtc(2026, 7, 1, 9, 30, 'Europe/London').toISOString(), '2026-07-01T08:30:00.000Z'); // BST
  assert.equal(zonedToUtc(2026, 1, 15, 9, 30, 'Europe/London').toISOString(), '2026-01-15T09:30:00.000Z'); // GMT
  assert.equal(zonedParts(new Date('2026-11-25T05:00:00Z'), 'Asia/Karachi').hour, 10);
});

const cfg = { durationMin: 30, hours: [10, 12] as [number, number], days: [1, 2, 3, 4, 5], daysAhead: 7, minNoticeHours: 12, timezone: 'Asia/Karachi' };

test('slots: working days and hours only, after minimum notice', () => {
  // Wed 2026-11-25 03:00 UTC = 08:00 Karachi. 12h notice -> earliest 20:00 Karachi, so the first slot is Thu 10:00.
  const slots = generateSlots(cfg, new Date('2026-11-25T03:00:00Z'), []);
  assert.equal(slots[0].toISOString(), '2026-11-26T05:00:00.000Z'); // Thu 10:00 PKT
  assert.equal(slots.filter((s) => s.toISOString().startsWith('2026-11-26')).length, 4); // 10:00, 10:30, 11:00, 11:30
  assert.ok(!slots.some((s) => ['2026-11-28', '2026-11-29'].includes(s.toISOString().slice(0, 10))), 'no weekend slots');
});

test('slots: booked meetings are removed', () => {
  const busy = [{ start: new Date('2026-11-26T05:30:00Z'), end: new Date('2026-11-26T06:00:00Z') }];
  const slots = generateSlots(cfg, new Date('2026-11-25T03:00:00Z'), busy).map((s) => s.toISOString());
  assert.ok(!slots.includes('2026-11-26T05:30:00.000Z'));
  assert.ok(slots.includes('2026-11-26T05:00:00.000Z'));
});

test('ics invite has the meeting details', () => {
  const ics = buildIcs({
    uid: 'm1@bizaffix.org',
    start: new Date('2026-11-26T05:00:00Z'),
    end: new Date('2026-11-26T05:30:00Z'),
    title: 'Bizaffix x Acme, intro call',
    description: 'Line 1\nLine 2',
    organizerName: 'Umar',
    organizerEmail: 'hello@bizaffix.org',
    attendeeName: 'Sara',
    attendeeEmail: 'sara@acme.test',
  });
  assert.ok(ics.includes('DTSTART:20261126T050000Z'));
  assert.ok(ics.includes('SUMMARY:Bizaffix x Acme\\, intro call'));
  assert.ok(ics.includes('DESCRIPTION:Line 1\\nLine 2'));
  assert.ok(ics.includes('METHOD:REQUEST'));
});
