import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hashResetToken, newResetToken, publicWebUrl, resetEmail, resetLink } from './password-reset';

test('reset tokens are random, URL-safe, and hashed deterministically', () => {
  const a = newResetToken();
  const b = newResetToken();
  assert.notEqual(a, b);
  assert.match(a, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(hashResetToken(a), hashResetToken(a));
  assert.notEqual(hashResetToken(a), a);
  assert.match(hashResetToken(a), /^[0-9a-f]{64}$/);
});

test('reset link points at the web app', () => {
  assert.equal(resetLink('abc_-1', 'https://app.example.com'), 'https://app.example.com/reset-password?token=abc_-1');
  process.env.PUBLIC_WEB_URL = '';
  process.env.WEB_ORIGIN = 'https://a.example.com/,https://b.example.com';
  assert.equal(publicWebUrl(), 'https://a.example.com');
  process.env.PUBLIC_WEB_URL = 'https://web.example.com/';
  assert.equal(publicWebUrl(), 'https://web.example.com');
});

test('reset email escapes the name and includes the link', () => {
  const mail = resetEmail('<b>Eve</b>', 'https://x.example.com/reset-password?token=t');
  assert.ok(mail.html.includes('&lt;b&gt;Eve&lt;/b&gt;'));
  assert.ok(!mail.html.includes('<b>Eve</b>'));
  assert.ok(mail.text.includes('https://x.example.com/reset-password?token=t'));
});
