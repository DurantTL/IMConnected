// A time in words for editors, always in the conference's time zone (issue #182).
const ZONE = 'America/Chicago';

const wall = (ms: number): string =>
  new Intl.DateTimeFormat('en-US', { timeZone: ZONE, month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(ms));

/** "Jan 15, 2027, 12:30 PM Central Time". In the hour that happens twice each November, CDT or CST says which. */
export function centralTime(ms: number): string {
  const text = `${wall(ms)} Central Time`;
  if (wall(ms - 3_600_000) !== wall(ms) && wall(ms + 3_600_000) !== wall(ms)) return text;
  const zone = new Intl.DateTimeFormat('en-US', { timeZone: ZONE, timeZoneName: 'short' }).formatToParts(new Date(ms)).find((p) => p.type === 'timeZoneName')?.value;
  return `${text} (${zone})`;
}
