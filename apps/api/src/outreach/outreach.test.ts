import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyReplyByRules,
  extractMessageIds,
  firstName,
  makeToken,
  pickVariant,
  readToken,
  renderTemplate,
  stripQuotedReply,
  textToHtml,
  toE164,
} from './outreach.utils';
import { inSendingWindow, parseDays, parseHours } from './outreach.config';

process.env.JWT_SECRET ??= 'test-secret-for-outreach-tokens';

test('renderTemplate fills placeholders and blanks unknown ones', () => {
  assert.equal(renderTemplate('Hi {{firstName}}, {{ company }} scored {{auditScore}}{{missing}}.', { firstName: 'Sara', company: 'Acme', auditScore: 54 }), 'Hi Sara, Acme scored 54.');
});

test('firstName handles generic team contacts', () => {
  assert.equal(firstName('Sara Khan'), 'Sara');
  assert.equal(firstName('Acme team'), 'there');
  assert.equal(firstName(null), 'there');
});

test('textToHtml escapes HTML and keeps paragraphs', () => {
  assert.equal(textToHtml('a <b>\nline\n\nnext'), '<p style="margin:0 0 12px">a &lt;b&gt;<br>line</p><p style="margin:0 0 12px">next</p>');
});

test('pickVariant keeps A/B variants balanced by weight', () => {
  const vs = [{ id: 'a', weight: 1 }, { id: 'b', weight: 1 }];
  assert.equal(pickVariant(vs, { a: 3, b: 1 })?.id, 'b');
  assert.equal(pickVariant(vs, { a: 1, b: 3 })?.id, 'a');
  // weight 2 for b: b may have twice as many sends before a is chosen
  assert.equal(pickVariant([{ id: 'a', weight: 1 }, { id: 'b', weight: 2 }], { a: 2, b: 3 })?.id, 'b');
  assert.equal(pickVariant([{ id: 'a', weight: 0 }, { id: 'b', weight: 1 }], {})?.id, 'b');
  assert.equal(pickVariant([], {}), null);
});

test('stripQuotedReply keeps only the new text', () => {
  const reply = 'Sounds good, call me Tuesday.\n\nOn Mon, 3 Nov 2026 at 10:00, Bizaffix <hi@bizaffix.com> wrote:\n> Hi Sara,\n> quick idea';
  assert.equal(stripQuotedReply(reply), 'Sounds good, call me Tuesday.');
  assert.equal(stripQuotedReply('Yes\n-----Original Message-----\nFrom: x'), 'Yes');
});

test('rule classifier recognises the common reply types', () => {
  const c = (text: string, extra: Partial<Parameters<typeof classifyReplyByRules>[0]> = {}) =>
    classifyReplyByRules({ from: 'sara@acme.com', subject: 'Re: quick idea', text, ...extra }).category;
  assert.equal(c('Please remove me from your list'), 'UNSUBSCRIBE');
  assert.equal(c('STOP'), 'UNSUBSCRIBE');
  assert.equal(c('No thanks, not interested.'), 'NOT_INTERESTED');
  assert.equal(c('Sounds good, can we schedule a call next week?'), 'INTERESTED');
  assert.equal(c('How much does this cost?'), 'QUESTION');
  assert.equal(c('I no longer work at Acme.'), 'WRONG_PERSON');
  assert.equal(c('I am away', { autoSubmitted: true }), 'OUT_OF_OFFICE');
  assert.equal(c('x', { from: 'MAILER-DAEMON@mx.google.com', subject: 'Delivery Status Notification (Failure)' }), 'BOUNCE');
  assert.equal(c('Thanks.'), 'OTHER');
});

test('signed tokens verify and reject tampering', () => {
  const t = makeToken('unsub', 'msg123');
  assert.equal(readToken('unsub', t), 'msg123');
  assert.equal(readToken('open', t), null, 'purpose is part of the signature');
  assert.equal(readToken('unsub', t.replace('msg123', 'msg124')), null);
  assert.equal(readToken('unsub', 'garbage'), null);
});

test('toE164 needs a country code', () => {
  assert.equal(toE164('+44 7700 900123'), '+447700900123');
  assert.equal(toE164('0044 (7700) 900-123'), '+447700900123');
  assert.equal(toE164('07700 900123'), null);
  assert.equal(toE164(null), null);
});

test('extractMessageIds finds ids in a bounce report', () => {
  assert.deepEqual(extractMessageIds('Message-ID: <abc.1@bizaffix.com>\nIn-Reply-To: <x@y.z> <abc.1@bizaffix.com>'), ['<abc.1@bizaffix.com>', '<x@y.z>']);
});

test('sending window respects hours, weekdays and timezone', () => {
  const cfg = { sendHours: parseHours('9-17'), sendDays: parseDays('1-5'), timezone: 'UTC' };
  assert.equal(inSendingWindow(cfg, new Date('2026-11-23T10:00:00Z')), true); // Monday 10:00
  assert.equal(inSendingWindow(cfg, new Date('2026-11-23T17:00:00Z')), false); // end is exclusive
  assert.equal(inSendingWindow(cfg, new Date('2026-11-22T10:00:00Z')), false); // Sunday
  const pk = { ...cfg, timezone: 'Asia/Karachi' }; // UTC+5
  assert.equal(inSendingWindow(pk, new Date('2026-11-23T03:30:00Z')), false); // 08:30 in Karachi
  assert.equal(inSendingWindow(pk, new Date('2026-11-23T04:30:00Z')), true); // 09:30 in Karachi
});
