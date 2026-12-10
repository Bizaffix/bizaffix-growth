import { createHash, randomBytes } from 'node:crypto';

/** How long a reset link stays valid. */
export const RESET_TOKEN_TTL_MS = 60 * 60 * 1000;
/** Ignore repeat requests for the same account inside this window (stops email flooding). */
export const RESET_REQUEST_COOLDOWN_MS = 60 * 1000;

/** Max reset emails per hour across all accounts (PASSWORD_RESET_HOURLY_LIMIT, default 30). */
export function resetEmailHourlyLimit(): number {
  const raw = (process.env.PASSWORD_RESET_HOURLY_LIMIT ?? '').trim();
  const n = Number(raw);
  return raw !== '' && Number.isFinite(n) && n >= 0 ? Math.floor(n) : 30;
}

/** A new random token for the link; only its hash is stored. */
export function newResetToken(): string {
  return randomBytes(32).toString('base64url');
}

export function hashResetToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** Base URL of the web app, e.g. "https://app.bizaffix.com". */
export function publicWebUrl(): string {
  const env = (k: string) => (process.env[k] ?? '').trim();
  return (env('PUBLIC_WEB_URL') || (env('WEB_ORIGIN') || 'http://localhost:3000').split(',')[0]).trim().replace(/\/$/, '');
}

export function resetLink(token: string, baseUrl = publicWebUrl()): string {
  return `${baseUrl}/reset-password?token=${encodeURIComponent(token)}`;
}

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export function resetEmail(name: string, link: string) {
  const minutes = Math.round(RESET_TOKEN_TTL_MS / 60000);
  const text = [
    `Hi ${name},`,
    '',
    'Someone asked to reset the password for your Bizaffix AI Growth account.',
    `Open this link to choose a new password (valid for ${minutes} minutes):`,
    '',
    link,
    '',
    "If you didn't ask for this, you can ignore this email: your password stays the same.",
  ].join('\n');
  const html = `<p>Hi ${escapeHtml(name)},</p>
<p>Someone asked to reset the password for your Bizaffix AI Growth account.</p>
<p><a href="${escapeHtml(link)}" style="display:inline-block;padding:10px 18px;background:#4f46e5;color:#fff;border-radius:8px;text-decoration:none">Choose a new password</a></p>
<p style="color:#64748b;font-size:13px">This link is valid for ${minutes} minutes. If the button doesn't work, paste this into your browser:<br>${escapeHtml(link)}</p>
<p style="color:#64748b;font-size:13px">If you didn't ask for this, you can ignore this email: your password stays the same.</p>`;
  return { subject: 'Reset your Bizaffix password', text, html };
}
