// A time in words for editors, always in the organization's time zone (issues #182, #255).
import { clockRepeats, inZone, zoneAbbreviation, zoneWords } from './organization.ts';

const wall = (ms: number): string => inZone(ms, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });

/** "Jan 15, 2027, 12:30 PM Central Time". In the hour that happens twice when clocks go back, CDT or CST says which. */
export function centralTime(ms: number): string {
  const text = `${wall(ms)} ${zoneWords()}`;
  return clockRepeats(ms) ? `${text} (${zoneAbbreviation(ms)})` : text;
}
