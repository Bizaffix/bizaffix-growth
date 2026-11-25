import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

/**
 * Fetch wrapper for user-supplied URLs.
 * Blocks requests to private/internal networks (SSRF), follows redirects manually
 * (re-checking every hop), and caps time and body size.
 */

const MAX_REDIRECTS = 5;
const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_BODY_BYTES = 5 * 1024 * 1024;
export const USER_AGENT = 'Mozilla/5.0 (compatible; BizaffixAuditBot/1.0; +https://bizaffix.com)';

export class BlockedUrlError extends Error {}

function isPrivateIPv4(ip: string): boolean {
  const [a, b] = ip.split('.').map(Number);
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
}

export function isPrivateIp(ip: string): boolean {
  if (isIP(ip) === 4) return isPrivateIPv4(ip);
  const v6 = ip.toLowerCase();
  if (v6 === '::' || v6 === '::1') return true;
  if (v6.startsWith('::ffff:')) return isPrivateIPv4(v6.slice(7));
  return /^(fc|fd|fe8|fe9|fea|feb)/.test(v6);
}

export async function assertPublicUrl(url: URL): Promise<void> {
  if (!['http:', 'https:'].includes(url.protocol)) throw new BlockedUrlError('Only http(s) URLs are allowed');
  if (url.port && !['80', '443', '8080', '8443'].includes(url.port)) {
    throw new BlockedUrlError('Non-standard ports are not allowed');
  }
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new BlockedUrlError('Internal hostnames are not allowed');
  }
  if (isIP(host)) {
    if (isPrivateIp(host)) throw new BlockedUrlError('URL resolves to a private or internal address');
    return;
  }
  // Dev only: behind an egress proxy without local DNS, resolution happens at the proxy.
  if (process.env.AUDIT_BEHIND_EGRESS_PROXY === 'true') return;
  const addresses = await lookup(host, { all: true });
  if (!addresses.length || addresses.some((a) => isPrivateIp(a.address))) {
    throw new BlockedUrlError('URL resolves to a private or internal address');
  }
}

export interface FetchResult {
  url: string;
  finalUrl: string;
  status: number;
  headers: Record<string, string>;
  redirects: string[];
  body: string;
  bytes: number;
  /** Time until response headers arrived, ms (approximate TTFB). */
  ttfbMs: number;
  totalMs: number;
}

export async function safeFetch(
  input: string | URL,
  opts: { method?: 'GET' | 'HEAD'; timeoutMs?: number; readBody?: boolean } = {},
): Promise<FetchResult> {
  const method = opts.method ?? 'GET';
  const readBody = opts.readBody ?? method === 'GET';
  const start = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const redirects: string[] = [];
  let current = new URL(input.toString());

  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      await assertPublicUrl(current);
      const res = await fetch(current, {
        method,
        redirect: 'manual',
        signal: controller.signal,
        headers: { 'user-agent': USER_AGENT, accept: 'text/html,application/xhtml+xml,*/*;q=0.8' },
      });
      const ttfbMs = Date.now() - start;

      const location = res.headers.get('location');
      if (res.status >= 300 && res.status < 400 && location) {
        await res.body?.cancel();
        redirects.push(current.toString());
        current = new URL(location, current);
        continue;
      }

      let body = '';
      let bytes = 0;
      if (readBody && res.body) {
        const reader = res.body.getReader();
        const chunks: Uint8Array[] = [];
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          bytes += value.byteLength;
          if (bytes > MAX_BODY_BYTES) {
            await reader.cancel();
            break;
          }
          chunks.push(value);
        }
        body = Buffer.concat(chunks).toString('utf8');
      } else {
        await res.body?.cancel();
      }

      return {
        url: input.toString(),
        finalUrl: current.toString(),
        status: res.status,
        headers: Object.fromEntries(res.headers.entries()),
        redirects,
        body,
        bytes,
        ttfbMs,
        totalMs: Date.now() - start,
      };
    }
    throw new Error('Too many redirects');
  } finally {
    clearTimeout(timer);
  }
}
