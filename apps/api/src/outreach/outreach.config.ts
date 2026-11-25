/**
 * Outreach settings, read from the environment (apps/api/.env).
 * Read on every call so a restart is the only thing needed after editing .env.
 */
export interface OutreachConfig {
  fromName: string;
  fromEmail: string;
  smtp: { host: string; port: number; secure: boolean; user: string; pass: string } | null;
  imap: { host: string; port: number; secure: boolean; user: string; pass: string } | null;
  whatsapp: { phoneNumberId: string; accessToken: string; verifyToken: string; appSecret: string; apiVersion: string } | null;
  /** Max outbound emails in any rolling 24 hours (protects the sending domain's reputation). */
  dailyLimit: number;
  whatsappDailyLimit: number;
  /** Max messages the sender sends per minute tick (spreads sends out). */
  perTick: number;
  /** Local sending hours [start, end) and ISO weekdays (1 = Monday ... 7 = Sunday). */
  sendHours: [number, number];
  sendDays: number[];
  timezone: string;
  trackOpens: boolean;
  /** Postal address in the footer (required by CAN-SPAM for commercial email). */
  physicalAddress: string;
  /** Public base URL of this API, used in unsubscribe and tracking links. */
  publicApiUrl: string;
}

const env = (k: string) => (process.env[k] ?? '').trim();
const num = (k: string, d: number) => {
  const n = Number(env(k));
  return Number.isFinite(n) && env(k) !== '' ? n : d;
};
const bool = (k: string, d: boolean) => (env(k) === '' ? d : ['1', 'true', 'yes'].includes(env(k).toLowerCase()));

/** "9-17" -> [9, 17] */
export function parseHours(v: string): [number, number] {
  const m = /^(\d{1,2})\s*-\s*(\d{1,2})$/.exec(v);
  if (!m) return [9, 17];
  const a = Math.min(23, Number(m[1]));
  const b = Math.min(24, Number(m[2]));
  return a < b ? [a, b] : [9, 17];
}

/** "1-5" or "1,2,3,4,5" -> [1,2,3,4,5] */
export function parseDays(v: string): number[] {
  const range = /^([1-7])\s*-\s*([1-7])$/.exec(v);
  if (range) {
    const out: number[] = [];
    for (let d = Number(range[1]); d <= Number(range[2]); d++) out.push(d);
    return out.length ? out : [1, 2, 3, 4, 5];
  }
  const list = v.split(',').map((x) => Number(x.trim())).filter((x) => x >= 1 && x <= 7);
  return list.length ? list : [1, 2, 3, 4, 5];
}

export function outreachConfig(): OutreachConfig {
  const smtpUser = env('SMTP_USER');
  const smtpPass = env('SMTP_PASS');
  const fromEmail = env('OUTREACH_FROM_EMAIL') || smtpUser;
  return {
    fromName: env('OUTREACH_FROM_NAME') || 'Bizaffix',
    fromEmail,
    smtp:
      env('SMTP_HOST') && fromEmail
        ? { host: env('SMTP_HOST'), port: num('SMTP_PORT', 587), secure: bool('SMTP_SECURE', num('SMTP_PORT', 587) === 465), user: smtpUser, pass: smtpPass }
        : null,
    imap: env('IMAP_HOST')
      ? {
          host: env('IMAP_HOST'),
          port: num('IMAP_PORT', 993),
          secure: bool('IMAP_SECURE', true),
          user: env('IMAP_USER') || smtpUser,
          pass: env('IMAP_PASS') || smtpPass,
        }
      : null,
    whatsapp:
      env('WHATSAPP_PHONE_NUMBER_ID') && env('WHATSAPP_ACCESS_TOKEN')
        ? {
            phoneNumberId: env('WHATSAPP_PHONE_NUMBER_ID'),
            accessToken: env('WHATSAPP_ACCESS_TOKEN'),
            verifyToken: env('WHATSAPP_VERIFY_TOKEN'),
            appSecret: env('WHATSAPP_APP_SECRET'),
            apiVersion: env('WHATSAPP_API_VERSION') || 'v23.0',
          }
        : null,
    dailyLimit: Math.max(0, num('OUTREACH_DAILY_LIMIT', 40)),
    whatsappDailyLimit: Math.max(0, num('WHATSAPP_DAILY_LIMIT', 100)),
    perTick: Math.max(1, num('OUTREACH_MAX_PER_MINUTE', 2)),
    sendHours: parseHours(env('OUTREACH_SEND_HOURS') || '9-17'),
    sendDays: parseDays(env('OUTREACH_SEND_DAYS') || '1-5'),
    timezone: env('OUTREACH_TIMEZONE') || Intl.DateTimeFormat().resolvedOptions().timeZone,
    trackOpens: bool('OUTREACH_TRACK_OPENS', true),
    physicalAddress: env('OUTREACH_PHYSICAL_ADDRESS'),
    publicApiUrl: (env('PUBLIC_API_URL') || `http://localhost:${process.env.API_PORT ?? 4000}/api`).replace(/\/$/, ''),
  };
}

/** Is `now` inside the configured sending window (hours + weekdays, in the configured timezone)? */
export function inSendingWindow(cfg: Pick<OutreachConfig, 'sendHours' | 'sendDays' | 'timezone'>, now = new Date()): boolean {
  let hour: number;
  let weekday: number;
  try {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: cfg.timezone, hour: 'numeric', hourCycle: 'h23', weekday: 'short' }).formatToParts(now);
    hour = Number(parts.find((p) => p.type === 'hour')?.value);
    const wd = parts.find((p) => p.type === 'weekday')?.value ?? '';
    weekday = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(wd) + 1;
  } catch {
    hour = now.getHours();
    weekday = ((now.getDay() + 6) % 7) + 1;
  }
  return cfg.sendDays.includes(weekday) && hour >= cfg.sendHours[0] && hour < cfg.sendHours[1];
}
