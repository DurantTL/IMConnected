// What the topic and series page routes do (issue #190). Hidden, unknown, empty and malformed addresses get the same 404,
// never kept. A merged topic's old address answers 301 to the topic it was merged into, only when that one has a page.
import { asUnavailable, getPublicTag } from './public-stories';
import { keepQuery, PAGE_SIZE, pageCount, pageHref } from './pagination';
import { mergedInto, type TagKind } from './topics';

export const tagNotFound = () => new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });
const moved = (to: string) => new Response(null, { status: 301, headers: { Location: to, 'Cache-Control': 'no-store' } });

export const TAG_BASE = { topic: '/topics/', series: '/series/' } as const;

export async function tagPage(kind: TagKind, slug: string | undefined, n: number, url: URL) {
  let found: Awaited<ReturnType<typeof getPublicTag>>;
  try {
    found = await getPublicTag(kind, slug);
    if (!found && kind === 'topic') {
      const target = mergedInto(slug);
      if (target && (await getPublicTag('topic', target.slug))) return moved(keepQuery(pageHref(`/topics/${target.slug}/`, n), url));
    }
  } catch (err) {
    return asUnavailable(err);
  }
  if (!found) return tagNotFound();
  const pages = pageCount(found.stories.length);
  if (n > pages) return tagNotFound();
  return { kind, tag: found.tag, stories: found.stories.slice((n - 1) * PAGE_SIZE, n * PAGE_SIZE), total: found.stories.length, page: n, pages };
}
