// What both church and school page routes do (issue #185). Hidden, unknown, empty and malformed addresses get the same 404,
// never kept. One list, PAGE_SIZE a page: upcoming events first (soonest first), then everything else, newest first, so no
// story appears twice.
import { asUnavailable, getPublicChurch } from './public-stories';
import { PAGE_SIZE, pageCount } from './pagination';
import { isUpcomingEvent, byEventDate, conferenceDay } from './event-spotlight';

export const churchNotFound = () => new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });

export async function churchPage(slug: string | undefined, n: number) {
  let found: Awaited<ReturnType<typeof getPublicChurch>>;
  try {
    found = await getPublicChurch(slug);
  } catch (err) {
    return asUnavailable(err);
  }
  if (!found) return churchNotFound();
  const today = conferenceDay();
  const upcoming = found.stories.filter((s) => isUpcomingEvent(s, today)).sort(byEventDate);
  const rest = found.stories.filter((s) => !isUpcomingEvent(s, today));
  const all = [...upcoming, ...rest];
  const pages = pageCount(all.length);
  if (n > pages) return churchNotFound();
  const shown = all.slice((n - 1) * PAGE_SIZE, n * PAGE_SIZE);
  return { church: found.church, upcoming: shown.filter((s) => upcoming.includes(s)), stories: shown.filter((s) => !upcoming.includes(s)), page: n, pages };
}
