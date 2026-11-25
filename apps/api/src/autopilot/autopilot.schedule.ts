/** Local hour (0-23) of a moment in a timezone. */
export function localHour(d: Date, timeZone: string): number {
  try {
    const h = new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', hourCycle: 'h23' }).formatToParts(d).find((p) => p.type === 'hour')?.value;
    return Number(h);
  } catch {
    return d.getHours();
  }
}

/**
 * Next moment after `from` when the local clock in `timeZone` shows `hour`:00 (approximately, to the
 * start of that hour in UTC terms). Steps through the next 48 whole UTC hours, so it handles any offset.
 */
export function nextDailyRun(hour: number, timeZone: string, from = new Date()): Date {
  const start = new Date(from);
  start.setUTCMinutes(0, 0, 0);
  for (let i = 1; i <= 48; i++) {
    const t = new Date(start.getTime() + i * 3_600_000);
    if (localHour(t, timeZone) === hour) return t;
  }
  return new Date(from.getTime() + 24 * 3_600_000);
}
