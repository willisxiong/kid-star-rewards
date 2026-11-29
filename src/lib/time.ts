/** Previous `YYYY-MM-DD` calendar day. Not a timezone conversion. */
export function previousCalendarDate(iso: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) return iso;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
}

export function localDateISO(timeZone: string, now = new Date()): string {
  const parts = zonedParts(timeZone, now);
  return `${parts.year}-${parts.month}-${parts.day}`;
}

/** UTC instant of 00:00:00 on `localDate` (`YYYY-MM-DD`) in `timeZone`. */
export function startOfLocalDateUtc(timeZone: string, localDate: string): Date {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(localDate);
  if (!match) throw new Error(`Invalid local date: ${localDate}`);
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const localMidnightAsUtc = Date.UTC(year, month - 1, day, 0, 0, 0, 0);
  let utc = localMidnightAsUtc;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const next = localMidnightAsUtc - timeZoneOffsetMs(timeZone, utc);
    if (next === utc) break;
    utc = next;
  }
  return new Date(utc);
}

function zonedParts(timeZone: string, date: Date): { year: string; month: string; day: string; hour: number; minute: number; second: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(date);
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value ?? '';
  let hour = Number(get('hour'));
  if (hour === 24) hour = 0;
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    hour,
    minute: Number(get('minute')),
    second: Number(get('second')),
  };
}

/** Milliseconds to add to UTC to get local wall time. */
function timeZoneOffsetMs(timeZone: string, utcMs: number): number {
  const parts = zonedParts(timeZone, new Date(utcMs));
  const asUtc = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), parts.hour, parts.minute, parts.second);
  return asUtc - utcMs;
}

export function localTimeHM(timeZone: string, iso: string): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(iso));
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value ?? '00';
  return `${get('hour')}:${get('minute')}`;
}

export function isTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return true;
  } catch {
    return false;
  }
}
