import type { PublicStory } from './stories';
import { zoneDay } from './organization.ts';
import { oneOfEach } from './one-per-story.ts';
/** Today's day in the organization's time zone (issue #255). */
export function conferenceDay(now = new Date()): string {
  return zoneDay(now.getTime());
}
/** An event that has not passed by the organization's day (one without a date counts until someone gives it one). */
export const isUpcomingEvent = (s: PublicStory, today = conferenceDay()): boolean =>
  s.data.announcement?.kind === 'event' && (!s.data.announcement.eventDate || s.data.announcement.eventDate >= today);
/** Soonest first; events without a date last. */
export const byEventDate = (a: PublicStory, b: PublicStory): number =>
  (a.data.announcement!.eventDate || '9999').localeCompare(b.data.announcement!.eventDate || '9999') || a.id.localeCompare(b.id);
/** Public list supplied by the database reader; a flyer is never cropped to fill the rail. */
export function upcomingEvents(stories: PublicStory[], today = conferenceDay()): PublicStory[] {
  return oneOfEach(stories, (s) => isUpcomingEvent(s, today)).sort(byEventDate).slice(0, 6);
}
