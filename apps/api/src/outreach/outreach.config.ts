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

type SendingWindow = Pick<OutreachConfig, 'sendHours' | 'sendDays' | 'timezone'>;

const windowFormats = new Map<string, Intl.DateTimeFormat>();
/** One formatter per timezone: building one is slow, and nextSendAt asks many times. Throws for an unknown timezone. */
function windowFormat(timezone: string): Intl.DateTimeFormat {
  let f = windowFormats.get(timezone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: timezone, hour: 'numeric', hourCycle: 'h23', weekday: 'short' });
    windowFormats.set(timezone, f);
  }
  return f;
}

/** Is `now` inside the configured sending window (hours + weekdays, in the configured timezone)? */
export function inSendingWindow(cfg: SendingWindow, now = new Date()): boolean {
  let hour: number;
  let weekday: number;
  try {
    const parts = windowFormat(cfg.timezone).formatToParts(now);
    hour = Number(parts.find((p) => p.type === 'hour')?.value);
    const wd = parts.find((p) => p.type === 'weekday')?.value ?? '';
    weekday = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(wd) + 1;
  } catch {
    hour = now.getHours();
    weekday = ((now.getDay() + 6) % 7) + 1;
  }
  return cfg.sendDays.includes(weekday) && hour >= cfg.sendHours[0] && hour < cfg.sendHours[1];
}

const QUARTER_HOUR = 15 * 60_000;

/**
 * The first moment at or after `from` that is inside the sending window: `from` itself when sending
 * is open, otherwise when the window next opens. Every timezone is offset from UTC by a multiple of
 * 15 minutes, so stepping by quarter hours lands exactly on the opening time.
 */
export function nextSendAt(cfg: SendingWindow, from = new Date()): Date | null {
  if (inSendingWindow(cfg, from)) return from;
  let t = Math.floor(from.getTime() / QUARTER_HOUR) * QUARTER_HOUR + QUARTER_HOUR;
  for (let i = 0; i < 8 * 96; i++, t += QUARTER_HOUR) {
    const d = new Date(t);
    if (inSendingWindow(cfg, d)) return d;
  }
  return null;
}

export type SendForecast = {
  /** When a message that is waiting to send is expected to go out; null when it is on hold or not waiting. */
  expectedSendAt: Date | null;
  /** Why it will not send until something changes. */
  holdReason: string | null;
};

/**
 * When a scheduled message will go out, following the same rules as the sender: answers to a lead go
 * right away, sequence messages wait for the sending window, and nothing goes while the channel is
 * not set up or the sequence is not running. The daily limit can still push a message later.
 */
export function forecastSend(
  cfg: Pick<OutreachConfig, 'sendHours' | 'sendDays' | 'timezone' | 'smtp' | 'whatsapp'>,
  m: {
    direction: string;
    status: string;
    kind: string;
    channel: string;
    scheduledAt: Date | null;
    enrollment?: { status: string; sequence: { status: string } } | null;
  },
  now = new Date(),
): SendForecast {
  if (m.direction !== 'OUTBOUND' || m.status !== 'QUEUED') return { expectedSendAt: null, holdReason: null };
  if (m.channel === 'EMAIL' && !cfg.smtp) return { expectedSendAt: null, holdReason: 'Email sending is not set up yet' };
  if (m.channel === 'WHATSAPP' && !cfg.whatsapp) return { expectedSendAt: null, holdReason: 'WhatsApp is not set up yet' };
  const from = m.scheduledAt && m.scheduledAt > now ? m.scheduledAt : now;
  if (m.kind === 'reply') return { expectedSendAt: from, holdReason: null };
  if (m.enrollment && m.enrollment.status !== 'ACTIVE') return { expectedSendAt: null, holdReason: `The sequence is ${m.enrollment.status.toLowerCase()} for this lead` };
  if (m.enrollment && m.enrollment.sequence.status !== 'ACTIVE') {
    const s = m.enrollment.sequence.status;
    return { expectedSendAt: null, holdReason: s === 'DRAFT' ? 'The sequence is still a draft. Activate it to send' : `The sequence is ${s.toLowerCase()}` };
  }
  return { expectedSendAt: nextSendAt(cfg, from), holdReason: null };
}
