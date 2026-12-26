// A month's words as one text file (issue #269): the way without JavaScript, and what the Copy button reads. Only what
// this person may open. Plain text, never stored by a browser or proxy.
import type { APIRoute } from 'astro';
import { can } from '../../../lib/permissions';
import { monthItems, parseMagazineView } from '../../../lib/magazine';
import { layoutText } from '../../../lib/magazine-text';

export const prerender = false;

export const GET: APIRoute = ({ locals, url }) => {
  const user = locals.user!;
  if (!can(user, 'magazine.view')) return new Response('You don’t have permission to do that.', { status: 403 });
  // The name is made from the checked month alone.
  const { month } = parseMagazineView(url.searchParams);
  return new Response(layoutText(month, monthItems(user, month)), {
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Content-Disposition': `attachment; filename="magazine-${month}.txt"`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
};
