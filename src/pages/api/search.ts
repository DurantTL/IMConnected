import type { APIRoute } from 'astro';
import { takeSlot } from '../../lib/rate-window';
import { clientIp } from '../../lib/request';
import { getSection, currentSectionKey } from '../../lib/sections';
import { parseQuery } from '../../lib/search';
import { runSearch } from '../../lib/search-run';
import { recordMiss } from '../../lib/search-store';
import { getDb } from '../../lib/db';
import { ownName } from '../../lib/languages';
import { languagesOn, mainLanguage } from '../../lib/translations';

// GET /api/search?q=&section= : up to 20 live stories, as JSON (epic #25, step 3). Public, no login, no CORS.
// The query is reduced to quoted words (src/lib/search.ts), so no FTS5 syntax from the visitor ever runs. Everything in
// a result is plain text in JSON strings except `snippet`, which is escaped text with <mark> around the matches.
// It answers 200, 400 or 429; an internal failure is a 200 with ok: false and no results, never a 500.
// Issue #262, added fields only: `corrected` {from, to} when a typing mistake was forgiven (&exact=1 asks for none) and
// `section`, only when another was searched than asked for (a retired one's address is answered for the section that took it over).
export const prerender = false;

// ---- per-IP rate limit, same pattern as /api/publish ----
const WINDOW_MS = 10 * 60 * 1000;
const MAX_PER_WINDOW = 120;
const hits = new Map<string, number[]>();
function rateLimited(ip: string): boolean {
  const now = Date.now();
  const list = hits.get(ip) ?? [];
  const allowed = takeSlot(list, now, MAX_PER_WINDOW, WINDOW_MS);
  hits.delete(ip); // re-insert so the busiest addresses are the last to be evicted
  hits.set(ip, list);
  if (hits.size > 5000) for (const k of [...hits.keys()].slice(0, 1000)) hits.delete(k); // oldest first (a Map keeps insertion order); never reset everyone's limit
  return !allowed;
}

// Never cached: a story that was just unpublished must be gone from the very next search.
const headers = (extra: Record<string, string> = {}) => ({
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  ...extra,
});
const json = (status: number, body: unknown, extra?: Record<string, string>) => new Response(JSON.stringify(body), { status, headers: headers(extra) });

/** Issue #271: a result in another language than the site's says which, so the page can label and announce it. */
function withLanguages<T extends { slug: string }>(hits: T[]): (T & { language?: string; languageName?: string })[] {
  if (!languagesOn() || !hits.length) return hits;
  const main = mainLanguage();
  const rows = getDb().prepare("SELECT slug, language FROM stories WHERE language <> '' AND slug IN (SELECT value FROM json_each(?))").all(JSON.stringify(hits.map((h) => h.slug))) as { slug: string; language: string }[];
  const codes = new Map(rows.map((r) => [r.slug, r.language]));
  return hits.map((h) => {
    const code = codes.get(h.slug);
    return code && code !== main ? { ...h, language: code, languageName: ownName(code) } : h;
  });
}

export const GET: APIRoute = async ({ request, url, clientAddress }) => {
  try {
    if (rateLimited(clientIp(request, clientAddress))) return json(429, { ok: false, error: 'Too many searches. Please wait a few minutes and try again.' }, { 'Retry-After': '300' });
    const asked = (url.searchParams.get('section') ?? '').trim(), section = currentSectionKey(asked);
    if (section && !getSection(section)) return json(400, { ok: false, error: 'That section does not exist.' });
    const q = url.searchParams.get('q') ?? '';
    const parsed = parseQuery(q);
    if (!parsed.ok) return json(400, { ok: false, error: parsed.error });
    const exact = url.searchParams.get('exact') === '1';
    // Pages (issue #189) come in their own list, only when no section is chosen: they have none. `total` counts stories.
    const out = await runSearch(parsed.terms, section || undefined, exact);
    // Kept only when an administrator asks for it, and only the cleaned words (search-store.ts). A search of one section
    // is not one that found nothing, and asking for the exact words again is not a second search.
    if (!exact && !section && !out.corrected && !out.unsure && !out.hits.length && !out.pages.length) recordMiss(q, request.headers.get('user-agent'), out.settings);
    return json(200, {
      ok: true, total: out.hits.length, results: withLanguages(out.hits),
      ...(out.pages.length ? { pages: out.pages } : {}),
      ...(out.corrected ? { corrected: out.corrected } : {}),
      ...(section && section !== asked ? { section } : {}),
    }, { 'X-Search-Source': out.source });
  } catch (err) {
    console.error('[search] failed:', err instanceof Error ? err.message.slice(0, 200) : 'unknown error');
    return json(200, { ok: false, error: 'Search is not available right now. Please try again in a moment.', results: [], total: 0 });
  }
};

export const ALL: APIRoute = () => new Response('Method not allowed', { status: 405, headers: { Allow: 'GET', 'Cache-Control': 'no-store' } });
