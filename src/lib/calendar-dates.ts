// The editorial calendar's days and address (issue #186). Pure: no database, so tests can import it. A "day" is a
// YYYY-MM-DD America/Chicago day; a "month" is YYYY-MM. `now` is always injectable.
import { chicagoDay } from './work-sql.ts';

export const CALENDAR_PATH = '/admin/calendar';
/** In the order they appear within a day: what needs doing first. Also the only values `hide` accepts. */
export const CALENDAR_KINDS = ['scheduled', 'due', 'events', 'issues', 'published'] as const;
export type CalendarKind = (typeof CALENDAR_KINDS)[number];
export const KIND_NAME: Record<CalendarKind, string> = { scheduled: 'Scheduled to publish', due: 'Due dates', events: 'Upcoming events', issues: 'Newsletter issues', published: 'Published stories' };

/** The range a person can browse: from January 2000 to December, this many years after the current one. */
export const FIRST_MONTH = '2000-01';
export const YEARS_AHEAD = 5;
export const lastMonth = (today: string): string => `${Number(today.slice(0, 4)) + YEARS_AHEAD}-12`;

const pad = (n: number, w = 2) => String(n).padStart(w, '0');
const utc = (day: string) => new Date(`${day}T00:00:00Z`);
export const validDay = (v: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(v) && Number.isFinite(utc(v).getTime()) && utc(v).toISOString().slice(0, 10) === v;
export const validMonth = (v: string): boolean => /^\d{4}-(0[1-9]|1[0-2])$/.test(v);

export function addDays(day: string, n: number): string {
  const d = utc(day);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
export function addMonths(month: string, n: number): string {
  const total = Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1 + n;
  return `${pad(Math.floor(total / 12), 4)}-${pad((total % 12) + 1)}`;
}
/** Every day of the month, in order. */
export function monthDays(month: string): string[] {
  const out: string[] = [];
  for (let day = `${month}-01`; day.startsWith(month); day = addDays(day, 1)) out.push(day);
  return out;
}
/** The month as weeks of seven, Sunday first; null for the blank cells before the 1st and after the last day. */
export function monthWeeks(month: string): (string | null)[][] {
  const cells: (string | null)[] = [...Array<null>(utc(`${month}-01`).getUTCDay()).fill(null), ...monthDays(month)];
  while (cells.length % 7) cells.push(null);
  return Array.from({ length: cells.length / 7 }, (_, i) => cells.slice(i * 7, i * 7 + 7));
}

/** When an America/Chicago day begins, in ms. Midnight there is UTC 05:00 or 06:00 and is never skipped or repeated. */
export function dayStartMs(day: string): number {
  const base = utc(day).getTime();
  const five = base + 5 * 3_600_000;
  return chicagoDay(five) === day && chicagoDay(five - 1) !== day ? five : base + 6 * 3_600_000;
}

const zoned = (ms: number, opts: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', ...opts }).format(new Date(ms));
/** "8:30 AM"; in the hour that happens twice each November, "1:30 AM CDT" or "CST". */
export function clockTime(ms: number): string {
  const wall = (t: number) => zoned(t, { year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const time = zoned(ms, { hour: 'numeric', minute: '2-digit' });
  if (wall(ms - 3_600_000) !== wall(ms) && wall(ms + 3_600_000) !== wall(ms)) return time;
  const zone = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', timeZoneName: 'short' }).formatToParts(new Date(ms)).find((p) => p.type === 'timeZoneName')?.value;
  return `${time} ${zone}`;
}

const say = (day: string, opts: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', ...opts }).format(utc(day));
export const fullDay = (day: string) => say(day, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
export const weekDay = (day: string) => say(day, { weekday: 'long', month: 'long', day: 'numeric' });
export const shortDay = (day: string) => say(day, { month: 'short', day: 'numeric' });
export const monthName = (month: string) => say(`${month}-01`, { year: 'numeric', month: 'long' });

export interface CalendarView {
  month: string;
  /** Set for the day view; its month is `month`. */
  day: string;
  hide: CalendarKind[];
  today: string;
}

/**
 * The only reader of the calendar's address. Everything is checked; anything wrong or out of range falls back to the
 * current month. `day` wins over `month`. Nothing from the request is ever echoed: links are rebuilt by calendarHref().
 */
export function readCalendarView(params: URLSearchParams, now = Date.now()): CalendarView {
  const today = chicagoDay(now);
  const inRange = (m: string) => validMonth(m) && m >= FIRST_MONTH && m <= lastMonth(today);
  const rawDay = params.get('day') ?? '';
  const rawMonth = params.get('month') ?? '';
  const day = validDay(rawDay) && inRange(rawDay.slice(0, 7)) ? rawDay : '';
  const month = day ? day.slice(0, 7) : inRange(rawMonth) ? rawMonth : today.slice(0, 7);
  const asked = new Set((params.get('hide') ?? '').slice(0, 200).split(','));
  return { month, day, hide: CALENDAR_KINDS.filter((k) => asked.has(k)), today };
}

/** The canonical address: `?month=` or `?day=`, plus `hide=` when something is off. */
export function calendarHref(view: Pick<CalendarView, 'month' | 'day' | 'hide'>): string {
  const where = view.day ? `day=${view.day}` : `month=${view.month}`;
  return `${CALENDAR_PATH}?${where}${view.hide.length ? `&hide=${view.hide.join(',')}` : ''}`;
}
