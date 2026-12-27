// The saved edition as email HTML or plain text (issue #275), for "Copy the HTML", "Download" and "Copy the plain text".
// Nothing is sent. The markers for the unsubscribe link and postal address are left for the email service to fill.
import type { APIRoute } from 'astro';
import { emailContext, getEdition, keepPictures } from '../../../../../lib/newsletter-store';
import { emailHtml, emailText } from '../../../../../lib/newsletter-email';

export const prerender = false;

export const GET: APIRoute = ({ params, url, locals }) => {
  const id = /^\d{1,12}$/.test(params.id ?? '') ? Number(params.id) : 0;
  const edition = getEdition(locals.user!, id);
  if (!edition) return new Response('Not found.', { status: 404 });
  const text = url.searchParams.get('as') === 'txt';
  const doc = { subject: edition.subject, preview: edition.preview, data: edition.data };
  // It is taken out to be sent, so its pictures keep their addresses from now on.
  if (!text) keepPictures(id);
  const body = (text ? emailText : emailHtml)(doc, emailContext(edition));
  const headers: Record<string, string> = {
    // Plain text even for the HTML: it is for copying, and is never opened as a page of this site.
    'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store',
  };
  if (url.searchParams.has('download')) {
    headers['Content-Type'] = text ? 'text/plain; charset=utf-8' : 'application/octet-stream';
    headers['Content-Disposition'] = `attachment; filename="newsletter-${id}.${text ? 'txt' : 'html'}"`;
  }
  return new Response(body, { headers });
};
