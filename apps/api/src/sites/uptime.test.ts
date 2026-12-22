import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeError, describeHttpStatus } from './uptime.check';

test('HTTP statuses become plain-language faults', () => {
  assert.equal(describeHttpStatus(200), null);
  assert.equal(describeHttpStatus(301), null);
  assert.deepEqual(describeHttpStatus(503)?.kind, 'HTTP_5XX');
  assert.match(describeHttpStatus(503)!.error, /HTTP 503 Service Unavailable/);
  assert.match(describeHttpStatus(502)!.error, /app crashed/);
  assert.equal(describeHttpStatus(404)?.kind, 'HTTP_4XX');
  assert.match(describeHttpStatus(522)!.error, /Cloudflare 522/);
});

test('network errors are classified with the likely cause', () => {
  const fetchErr = (code: string) => Object.assign(new TypeError('fetch failed'), { cause: { code, message: code } });
  assert.equal(describeError(Object.assign(new Error('getaddrinfo ENOTFOUND x'), { code: 'ENOTFOUND' }), 'x.com').kind, 'DNS');
  assert.equal(describeError(fetchErr('ECONNREFUSED'), 'x.com').kind, 'REFUSED');
  assert.equal(describeError(fetchErr('CERT_HAS_EXPIRED'), 'x.com').kind, 'SSL');
  assert.match(describeError(fetchErr('CERT_HAS_EXPIRED'), 'x.com').error, /expired/);
  assert.equal(describeError(fetchErr('ERR_TLS_CERT_ALTNAME_INVALID'), 'x.com').kind, 'SSL');
  assert.equal(describeError(fetchErr('UND_ERR_CONNECT_TIMEOUT'), 'x.com').kind, 'TIMEOUT');
  assert.equal(describeError(Object.assign(new Error('This operation was aborted'), { name: 'AbortError' }), 'x.com').kind, 'TIMEOUT');
  assert.equal(describeError(new Error('Too many redirects'), 'x.com').kind, 'REDIRECT_LOOP');
  assert.equal(describeError(fetchErr('ECONNRESET'), 'x.com').kind, 'CONNECTION');
});
