import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RateLimiter } from './rate-limiter';
import { resetEmailHourlyLimit } from './password-reset';

test('rate limiter allows `limit` hits per window, per key', () => {
  const rl = new RateLimiter(2, 1000);
  assert.equal(rl.take('a', 0), true);
  assert.equal(rl.take('a', 10), true);
  assert.equal(rl.take('a', 20), false);
  assert.equal(rl.take('b', 20), true);
  assert.equal(rl.take('a', 1000), true, 'a new window starts');
});

test('a limit of 0 blocks everything', () => {
  const rl = new RateLimiter(0, 1000);
  assert.equal(rl.take('a', 0), false);
  assert.equal(rl.take('a', 5), false);
});

test('PASSWORD_RESET_HOURLY_LIMIT parsing', () => {
  delete process.env.PASSWORD_RESET_HOURLY_LIMIT;
  assert.equal(resetEmailHourlyLimit(), 30);
  process.env.PASSWORD_RESET_HOURLY_LIMIT = '5';
  assert.equal(resetEmailHourlyLimit(), 5);
  process.env.PASSWORD_RESET_HOURLY_LIMIT = '0';
  assert.equal(resetEmailHourlyLimit(), 0);
  process.env.PASSWORD_RESET_HOURLY_LIMIT = 'abc';
  assert.equal(resetEmailHourlyLimit(), 30);
});
