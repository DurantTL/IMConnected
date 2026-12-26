// "Save a copy" (issue #260): the guide as one file with no script and no outside request.
import type { APIRoute } from 'astro';
import { readGuide } from '../../../lib/style-guide-store';
import { copyHtml } from '../../../lib/style-guide';
import { currentGuideView } from '../../../lib/style-guide-view';
import { organization } from '../../../lib/organization';
export const prerender = false;

export const GET: APIRoute = () => {
  const guide = readGuide();
  if (!guide.on) return new Response(null, { status: 404 });
  const view = currentGuideView(guide, { inline: true });
  return new Response(copyHtml(view, `${organization().name} style guide`, view.tokens), {
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Content-Disposition': 'attachment; filename="style-guide.html"' },
  });
};
