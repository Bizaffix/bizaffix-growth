import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';

process.env.ENCRYPTION_KEY = randomBytes(32).toString('hex');
import { decrypt, encrypt } from './crypto';

test('encrypts and decrypts, and detects tampering', () => {
  const c = encrypt('1//refresh-token');
  assert.notEqual(c, '1//refresh-token');
  assert.equal(decrypt(c), '1//refresh-token');
  const parts = c.split(':');
  parts[3] = Buffer.from('tampered').toString('base64');
  assert.throws(() => decrypt(parts.join(':')));
});
