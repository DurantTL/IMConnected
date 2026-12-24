import type { PublicStory } from './stories';
export function conferenceDay(now = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  return ['year', 'month', 'day'].map((type) => parts.find((p) => p.type === type)!.value).join('-');
}
/** An event that has not passed by the America/Chicago day (one without a date counts until someone gives it one). */
export const isUpcomingEvent = (s: PublicStory, today = conferenceDay()): boolean =>
  s.data.announcement?.kind === 'event' && (!s.data.announcement.eventDate || s.data.announcement.eventDate >= today);
/** Soonest first; events without a date last. */
export const byEventDate = (a: PublicStory, b: PublicStory): number =>
  (a.data.announcement!.eventDate || '9999').localeCompare(b.data.announcement!.eventDate || '9999') || a.id.localeCompare(b.id);
/** Public list supplied by the database reader; a flyer is never cropped to fill the rail. */
export function upcomingEvents(stories: PublicStory[], today = conferenceDay()): PublicStory[] {
  return stories.filter((s) => isUpcomingEvent(s, today)).sort(byEventDate).slice(0, 6);
}
