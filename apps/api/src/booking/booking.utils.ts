import { parseDays, parseHours } from '../outreach/outreach.config';

export interface BookingConfig {
  durationMin: number;
  hours: [number, number];
  days: number[];
  daysAhead: number;
  minNoticeHours: number;
  timezone: string;
  /** Video-call link shared in the invite (e.g. a Google Meet / Zoom personal room). */
  meetingLink: string;
  /** Public URL of the web app, used in booking links sent to leads. */
  publicWebUrl: string;
}

const env = (k: string) => (process.env[k] ?? '').trim();
const num = (k: string, d: number) => (env(k) && Number.isFinite(Number(env(k))) ? Number(env(k)) : d);

export function bookingConfig(): BookingConfig {
  return {
    durationMin: Math.min(180, Math.max(10, num('BOOKING_DURATION_MIN', 30))),
    hours: parseHours(env('BOOKING_HOURS') || '10-17'),
    days: parseDays(env('BOOKING_DAYS') || '1-5'),
    daysAhead: Math.min(60, Math.max(1, num('BOOKING_DAYS_AHEAD', 14))),
    minNoticeHours: Math.max(0, num('BOOKING_MIN_NOTICE_HOURS', 12)),
    timezone: env('OUTREACH_TIMEZONE') || Intl.DateTimeFormat().resolvedOptions().timeZone,
    meetingLink: env('BOOKING_MEETING_LINK'),
    publicWebUrl: (env('PUBLIC_WEB_URL') || (process.env.WEB_ORIGIN ?? 'http://localhost:3000').split(',')[0]).trim().replace(/\/$/, ''),
  };
}

/** Wall-clock parts of an instant in a timezone. */
export function zonedParts(d: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    hourCycle: 'h23',
    weekday: 'short',
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return {
    year: Number(get('year')),
    month: Number(get('month')),
    day: Number(get('day')),
    hour: Number(get('hour')),
    minute: Number(get('minute')),
    weekday: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(get('weekday')) + 1,
  };
}

/** The UTC instant at which the clock in `timeZone` shows the given local date/time. */
export function zonedToUtc(year: number, month: number, day: number, hour: number, minute: number, timeZone: string): Date {
  const asUtc = Date.UTC(year, month - 1, day, hour, minute);
  let guess = asUtc;
  for (let i = 0; i < 2; i++) {
    const p = zonedParts(new Date(guess), timeZone);
    const shown = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
    guess += asUtc - shown;
  }
  return new Date(guess);
}

/** Free slots: working days and hours in the business timezone, minus busy meetings, after the minimum notice. */
export function generateSlots(cfg: Pick<BookingConfig, 'durationMin' | 'hours' | 'days' | 'daysAhead' | 'minNoticeHours' | 'timezone'>, now: Date, busy: { start: Date; end: Date }[]): Date[] {
  const out: Date[] = [];
  const earliest = now.getTime() + cfg.minNoticeHours * 3_600_000;
  const today = zonedParts(now, cfg.timezone);
  const step = cfg.durationMin * 60_000;
  for (let i = 0; i <= cfg.daysAhead; i++) {
    // Noon UTC of the i-th calendar day avoids DST edge cases when finding its date and weekday.
    const dayRef = new Date(Date.UTC(today.year, today.month - 1, today.day + i, 12));
    const y = dayRef.getUTCFullYear();
    const m = dayRef.getUTCMonth() + 1;
    const d = dayRef.getUTCDate();
    const weekday = ((dayRef.getUTCDay() + 6) % 7) + 1;
    if (!cfg.days.includes(weekday)) continue;
    const dayStart = zonedToUtc(y, m, d, cfg.hours[0], 0, cfg.timezone).getTime();
    const dayEnd = zonedToUtc(y, m, d, cfg.hours[1], 0, cfg.timezone).getTime();
    for (let t = dayStart; t + step <= dayEnd; t += step) {
      if (t < earliest) continue;
      if (busy.some((b) => t < b.end.getTime() && t + step > b.start.getTime())) continue;
      out.push(new Date(t));
    }
  }
  return out;
}

const icsDate = (d: Date) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
const icsText = (s: string) => s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');

/** iCalendar invite (RFC 5545) that Gmail/Outlook/Apple show with Add-to-calendar buttons. */
export function buildIcs(m: {
  uid: string;
  start: Date;
  end: Date;
  title: string;
  description: string;
  location?: string;
  organizerName: string;
  organizerEmail: string;
  attendeeName: string;
  attendeeEmail: string;
  method?: 'REQUEST' | 'CANCEL';
}): string {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Bizaffix//Growth Platform//EN',
    'CALSCALE:GREGORIAN',
    `METHOD:${m.method ?? 'REQUEST'}`,
    'BEGIN:VEVENT',
    `UID:${m.uid}`,
    `DTSTAMP:${icsDate(new Date())}`,
    `DTSTART:${icsDate(m.start)}`,
    `DTEND:${icsDate(m.end)}`,
    `SUMMARY:${icsText(m.title)}`,
    `DESCRIPTION:${icsText(m.description)}`,
    ...(m.location ? [`LOCATION:${icsText(m.location)}`] : []),
    `ORGANIZER;CN=${icsText(m.organizerName)}:mailto:${m.organizerEmail}`,
    `ATTENDEE;CN=${icsText(m.attendeeName)};ROLE=REQ-PARTICIPANT;PARTSTAT=ACCEPTED;RSVP=FALSE:mailto:${m.attendeeEmail}`,
    `STATUS:${m.method === 'CANCEL' ? 'CANCELLED' : 'CONFIRMED'}`,
    'END:VEVENT',
    'END:VCALENDAR',
  ];
  return lines.join('\r\n') + '\r\n';
}
