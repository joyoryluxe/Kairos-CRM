/**
 * The studio runs on India time, but the server usually runs on UTC.
 * Every "today / tomorrow / N days left" calculation must go through here.
 */
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
export const DAY_MS = 24 * 60 * 60 * 1000;
export const TZ = 'Asia/Kolkata';

/** YYYY-MM-DD of the given moment, on the Indian calendar. */
export const istDateKey = (value: Date | string | number = new Date()): string =>
  new Date(new Date(value).getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);

/** Start (00:00 IST) of an Indian calendar day, as a real UTC moment. */
export const istDayStart = (key: string): Date => new Date(`${key}T00:00:00.000+05:30`);
export const istDayEnd = (key: string): Date => new Date(`${key}T23:59:59.999+05:30`);

export const addDaysToKey = (key: string, days: number): string =>
  new Date(new Date(`${key}T00:00:00Z`).getTime() + days * DAY_MS).toISOString().slice(0, 10);

/** Whole calendar days from today (IST) to the given date. 0 = today, -1 = yesterday. */
export const istDaysUntil = (value: Date | string, now: Date = new Date()): number =>
  Math.round((Date.parse(istDateKey(value)) - Date.parse(istDateKey(now))) / DAY_MS);

/** Minutes since midnight, India time. */
export const istMinutesNow = (now: Date = new Date()): number => {
  const d = new Date(now.getTime() + IST_OFFSET_MS);
  return d.getUTCHours() * 60 + d.getUTCMinutes();
};

export const formatDate = (value?: Date | string | null): string =>
  value ? new Date(value).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: TZ }) : '—';
export const formatTime = (value?: Date | string | null): string =>
  value ? new Date(value).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: TZ }) : '—';
export const formatDateTime = (value?: Date | string | null): string =>
  value ? `${formatDate(value)}, ${formatTime(value)}` : '—';

/** Upper bound for a "to" filter: a bare date includes that whole day. */
export const rangeEnd = (value: string): Date =>
  /^\d{4}-\d{2}-\d{2}$/.test(value) ? istDayEnd(value) : new Date(value);
/** Lower bound for a "from" filter. */
export const rangeStart = (value: string): Date =>
  /^\d{4}-\d{2}-\d{2}$/.test(value) ? istDayStart(value) : new Date(value);
