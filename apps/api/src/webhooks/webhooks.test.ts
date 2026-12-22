import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { signPayload } from './webhooks.service';

test('webhook signature is HMAC-SHA256 of "<timestamp>.<body>"', () => {
  const body = JSON.stringify({ event: 'lead.created', data: { lead: { id: 'l1' } } });
  const sig = signPayload('whsec_test', '1700000000', body);
  assert.equal(sig, `sha256=${createHmac('sha256', 'whsec_test').update(`1700000000.${body}`).digest('hex')}`);
  assert.notEqual(sig, signPayload('whsec_other', '1700000000', body));
  assert.notEqual(sig, signPayload('whsec_test', '1700000001', body));
});
