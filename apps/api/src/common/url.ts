/** Normalizes user-entered URLs ("example.com" -> "https://example.com/"). */
export function normalizeUrl(input: string): URL {
  const trimmed = input.trim();
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  const url = new URL(withScheme);
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Only http(s) URLs are supported');
  url.hash = '';
  return url;
}

/** Lowercase hostname without "www." — used to deduplicate companies. */
export function domainOf(input: string): string | null {
  try {
    return normalizeUrl(input).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return null;
  }
}
