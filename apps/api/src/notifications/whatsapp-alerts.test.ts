import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeAlertNumber, templateValue, WhatsAppAlertsService } from './whatsapp-alerts.service';
import { WhatsAppError } from '../outreach/whatsapp.client';

test('alert numbers are cleaned to E.164 and need a country code', () => {
  assert.equal(normalizeAlertNumber('+92 300-1234567'), '+923001234567');
  assert.equal(normalizeAlertNumber('0092 300 1234567'), '+923001234567');
  assert.throws(() => normalizeAlertNumber('03001234567'), /country code/);
  assert.throws(() => normalizeAlertNumber('hello'), /country code/);
});

test('template values are one line, without Slack bold, and shortened', () => {
  assert.equal(templateValue('*Fault:* HTTP 503\n\tdown     now', 100), 'Fault: HTTP 503 down now');
  assert.equal(templateValue('  ', 10), '-');
  assert.equal(templateValue('x'.repeat(50), 10).length, 10);
});

test('each number is tried independently; only temporary failures are retried', async () => {
  const calls: string[] = [];
  const client = {
    enabled: true,
    send: async ({ to }: { to: string }) => {
      calls.push(to);
      if (to === '+10000000001') throw new WhatsAppError('bad number', true);
      if (to === '+10000000002' && calls.filter((c) => c === to).length === 1) throw new WhatsAppError('timeout', false);
      return { id: 'x' };
    },
  };
  const prisma = { organization: { findUnique: async () => ({ whatsappAlertNumbers: ['+10000000001', '+10000000002', '+10000000003'], whatsappAlertTemplate: null, whatsappAlertLanguage: 'en' }) } };
  const s = new WhatsAppAlertsService(prisma as never, client as never);
  assert.equal(await s.send('o1', { title: 't', lines: ['l'], url: 'u' }), 2);
  assert.deepEqual(calls.slice().sort(), ['+10000000001', '+10000000002', '+10000000002', '+10000000003']);
  await assert.rejects(s.test('o1'), /2 of 3 sent/);
});
