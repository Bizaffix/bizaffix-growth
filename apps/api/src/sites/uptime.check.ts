import { connect as tlsConnect } from 'node:tls';
import { BlockedUrlError, safeFetch } from '../audit/checks/safe-fetch';

export type ErrorKind =
  | 'DNS'
  | 'TIMEOUT'
  | 'REFUSED'
  | 'CONNECTION'
  | 'SSL'
  | 'HTTP_5XX'
  | 'HTTP_4XX'
  | 'REDIRECT_LOOP'
  | 'KEYWORD_MISSING'
  | 'BLOCKED'
  | 'UNKNOWN';

export interface UptimeResult {
  ok: boolean;
  /** Up but slower than the slow threshold. */
  slow: boolean;
  statusCode: number | null;
  responseMs: number | null;
  errorKind: ErrorKind | null;
  /** Plain-language explanation of the fault and what to check. */
  error: string | null;
  sslExpiresAt: Date | null;
}

export const SLOW_MS = 5_000;
const TIMEOUT_MS = 15_000;

const HTTP_TEXT: Record<number, string> = {
  400: 'Bad Request',
  401: 'Unauthorized: the page needs a login',
  403: 'Forbidden: the server or a firewall (e.g. Cloudflare, hosting security) is blocking visitors',
  404: 'Not Found: the page or the whole site is missing',
  410: 'Gone',
  429: 'Too Many Requests: rate limited',
  500: 'Internal Server Error: the website code crashed (check the server/PHP/app error log)',
  502: 'Bad Gateway: the web server is up but the app behind it is not responding (app crashed or restarting)',
  503: 'Service Unavailable: the server is overloaded, in maintenance, or the app is down',
  504: 'Gateway Timeout: the app behind the web server is too slow or stuck',
  520: 'Cloudflare 520: the origin server returned an unexpected response',
  521: 'Cloudflare 521: the origin web server is down',
  522: 'Cloudflare 522: Cloudflare could not connect to the origin server (server down or firewall)',
  523: 'Cloudflare 523: the origin server is unreachable',
  524: 'Cloudflare 524: the origin server took too long to respond',
  525: 'Cloudflare 525: SSL handshake with the origin server failed',
  526: 'Cloudflare 526: the origin server SSL certificate is invalid',
};

/** Explains an HTTP status as a fault, or null when the status is fine (2xx/3xx). */
export function describeHttpStatus(status: number): { kind: ErrorKind; error: string } | null {
  if (status < 400) return null;
  const text = HTTP_TEXT[status] ?? (status >= 500 ? 'Server error' : 'Client error');
  return { kind: status >= 500 ? 'HTTP_5XX' : 'HTTP_4XX', error: `HTTP ${status} ${text}` };
}

/** Turns a network / TLS / fetch error into a fault kind and plain-language explanation. */
export function describeError(e: unknown, host: string): { kind: ErrorKind; error: string } {
  const err = e as { name?: string; message?: string; code?: string; cause?: { code?: string; message?: string } };
  const code = err.cause?.code ?? err.code ?? '';
  const msg = err.cause?.message ?? err.message ?? String(e);
  if (e instanceof BlockedUrlError) return { kind: 'BLOCKED', error: msg };
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN' || code === 'ENODATA') {
    return { kind: 'DNS', error: `DNS failure: ${host} does not resolve to an IP address (domain expired, DNS records deleted, or nameservers changed)` };
  }
  if (err.name === 'AbortError' || err.name === 'TimeoutError' || /timeout/i.test(code) || /aborted|timed? ?out/i.test(msg)) {
    return { kind: 'TIMEOUT', error: `No response within ${TIMEOUT_MS / 1000}s: the server is down, overloaded, or a firewall is dropping connections` };
  }
  if (code === 'ECONNREFUSED') return { kind: 'REFUSED', error: 'Connection refused: the server is reachable but no web server is running on it (web server stopped or crashed)' };
  if (/CERT|SSL|TLS|ERR_TLS|SELF_SIGNED|UNABLE_TO_VERIFY/i.test(code + ' ' + msg)) {
    if (/EXPIRED/i.test(code + msg)) return { kind: 'SSL', error: 'SSL certificate has expired: browsers show a security warning (renew the certificate)' };
    if (/ALTNAME|hostname/i.test(code + msg)) return { kind: 'SSL', error: `SSL certificate does not match ${host}: browsers show a security warning` };
    return { kind: 'SSL', error: `SSL/TLS error: ${code || msg}` };
  }
  if (/too many redirects/i.test(msg)) return { kind: 'REDIRECT_LOOP', error: 'Redirect loop: the site keeps redirecting (check HTTPS / www redirect rules)' };
  if (code === 'ECONNRESET' || code === 'EPIPE' || code === 'UND_ERR_SOCKET' || code === 'EHOSTUNREACH' || code === 'ENETUNREACH') {
    return { kind: 'CONNECTION', error: `Connection dropped (${code}): the server or network closed the connection` };
  }
  return { kind: 'UNKNOWN', error: msg.slice(0, 300) };
}

/** Reads the SSL certificate expiry date (null for http or on error; real SSL faults show up in the HTTP check). */
export function sslExpiry(host: string, port = 443): Promise<Date | null> {
  return new Promise((resolve) => {
    const socket = tlsConnect({ host, port, servername: host, timeout: 10_000, rejectUnauthorized: false }, () => {
      const cert = socket.getPeerCertificate();
      socket.end();
      resolve(cert?.valid_to ? new Date(cert.valid_to) : null);
    });
    socket.on('error', () => resolve(null));
    socket.on('timeout', () => {
      socket.destroy();
      resolve(null);
    });
  });
}

/** One uptime probe: DNS, connection, SSL, HTTP status, expected text and response time. */
export async function checkUptime(url: string, keyword?: string | null): Promise<UptimeResult> {
  const u = new URL(url);
  const sslPromise = u.protocol === 'https:' ? sslExpiry(u.hostname, Number(u.port) || 443) : Promise.resolve(null);
  const started = Date.now();
  try {
    const res = await safeFetch(u, { timeoutMs: TIMEOUT_MS, readBody: !!keyword });
    const responseMs = Date.now() - started;
    const sslExpiresAt = await sslPromise;
    const bad = describeHttpStatus(res.status);
    if (bad) return { ok: false, slow: false, statusCode: res.status, responseMs, errorKind: bad.kind, error: bad.error, sslExpiresAt };
    if (keyword && !res.body.toLowerCase().includes(keyword.toLowerCase())) {
      return {
        ok: false,
        slow: false,
        statusCode: res.status,
        responseMs,
        errorKind: 'KEYWORD_MISSING',
        error: `Page loads (HTTP ${res.status}) but the expected text "${keyword}" is missing: the page may be blank, showing an error, defaced, or replaced`,
        sslExpiresAt,
      };
    }
    return { ok: true, slow: responseMs > SLOW_MS, statusCode: res.status, responseMs, errorKind: null, error: null, sslExpiresAt };
  } catch (e) {
    const d = describeError(e, u.hostname);
    return { ok: false, slow: false, statusCode: null, responseMs: null, errorKind: d.kind, error: d.error, sslExpiresAt: await sslPromise };
  }
}
