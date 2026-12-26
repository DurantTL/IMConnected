// What both church and school page routes do (issue #185). Hidden, unknown, empty and malformed addresses get the same 404,
// never kept. One list, PAGE_SIZE a page: upcoming events first (soonest first), then everything else, newest first, so no
// story appears twice.
import { asUnavailable, getPublicChurch } from './public-stories';
import { PAGE_SIZE, pageCount } from './pagination';
import { isUpcomingEvent, byEventDate, conferenceDay } from './event-spotlight';
import type { PublicStory } from './stories';

export const churchNotFound = () => new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });

export async function churchPage(slug: string | undefined, n: number) {
  let found: Awaited<ReturnType<typeof getPublicChurch>>;
  try {
    found = await getPublicChurch(slug);
  } catch (err) {
    return asUnavailable(err);
  }
  if (!found) return churchNotFound();
  const list = upcomingFirst(found.stories, n);
  return list ? { church: found.church, ...list } : churchNotFound();
}

/** Page `n` of upcoming events (soonest first) and then everything else (newest first), or null past the last page. */
export function upcomingFirst(found: PublicStory[], n: number) {
  const today = conferenceDay();
  const upcoming = found.filter((s) => isUpcomingEvent(s, today)).sort(byEventDate);
  const rest = found.filter((s) => !isUpcomingEvent(s, today));
  const all = [...upcoming, ...rest];
  const pages = pageCount(all.length);
  if (n > pages) return null;
  const shown = all.slice((n - 1) * PAGE_SIZE, n * PAGE_SIZE);
  return { upcoming: shown.filter((s) => upcoming.includes(s)), stories: shown.filter((s) => !upcoming.includes(s)), page: n, pages };
}
