// What both author page routes do (issue #184). Hidden, unknown, empty and malformed addresses get the same 404, never kept.
import { asUnavailable, getPublicAuthor } from './public-stories';
import { PAGE_SIZE, pageCount } from './pagination';

export const authorNotFound = () => new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });

export async function authorPage(slug: string | undefined, n: number) {
  let found: Awaited<ReturnType<typeof getPublicAuthor>>;
  try {
    found = await getPublicAuthor(slug);
  } catch (err) {
    return asUnavailable(err);
  }
  if (!found) return authorNotFound();
  const pages = pageCount(found.stories.length);
  if (n > pages) return authorNotFound();
  return { author: found.author, stories: found.stories.slice((n - 1) * PAGE_SIZE, n * PAGE_SIZE), page: n, pages };
}
