// "Find a story" in the newsletter builder (issue #275): the live stories that match, a page at a time, for an edition this
// person may open. Changes nothing.
import type { APIRoute } from 'astro';
import { getEdition, offeredStories, trayFilter } from '../../../../lib/newsletter-store';

export const prerender = false;
const json = (status: number, body: unknown) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

export const GET: APIRoute = ({ url, locals }) => {
  const id = url.searchParams.get('edition') ?? '';
  const edition = /^\d{1,12}$/.test(id) ? getEdition(locals.user!, Number(id)) : null;
  if (!edition) return json(404, { ok: false, message: 'That edition was not found.' });
  return json(200, { ok: true, ...offeredStories(edition.group, trayFilter((name) => url.searchParams.get(name))) });
};
