// GET /api/churches (issue #185): the names the public submit form suggests. Visible entries only, nothing else about them
// ("City, ST" only to tell two with one name apart). Cached and cleared like a public page (src/lib/public-cache.ts).
import type { APIRoute } from 'astro';
import { churchSuggestions } from '../../lib/churches';

export const prerender = false;

export const GET: APIRoute = () => {
  try {
    return Response.json({ entries: churchSuggestions() });
  } catch {
    return Response.json({ entries: [] }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  }
};
export const ALL: APIRoute = () => new Response('Method not allowed', { status: 405, headers: { Allow: 'GET', 'Cache-Control': 'no-store' } });
