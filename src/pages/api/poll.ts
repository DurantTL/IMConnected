// Reader polls (issue #283). POST counts one vote; GET answers the totals (never cached, so a vote never clears the page
// cache). No session, no cookie, nothing about the voter is kept. Without JavaScript the form posts here and a small page
// shows the result.
import type { APIRoute } from 'astro';
import { escapeHtml } from '../../lib/markdown';
import { clientIp, originAllowed } from '../../lib/request';
import { readFormLimited } from '../../lib/draft-http';
import { pollClosed, pollResets, pollTotals, shownPoll, vote } from '../../lib/poll';
import { mayAsk } from '../../lib/poll-limits';
import { isPartKey, type HomePart } from '../../lib/homepage-parts';

export const prerender = false;

const HEADERS = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Robots-Tag': 'noindex' };
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { ...HEADERS, 'Content-Type': 'application/json' } });

function page(status: number, title: string, words: string, key: string, part?: HomePart, totals?: number[]) {
  const all = totals?.reduce((a, b) => a + b, 0) ?? 0;
  const results = part && totals ? `<h2>${escapeHtml(part.question!)}</h2><ul>${part.choices!.map((c, i) => `<li>${escapeHtml(c)}: ${all ? Math.round((totals[i] / all) * 100) : 0}% (${totals[i]})</li>`).join('')}</ul><p>${all} vote${all === 1 ? '' : 's'}.</p>` : '';
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${title}</title><style>body{font:18px/1.6 system-ui,sans-serif;margin:0 auto;padding:24px 16px;max-width:34rem;overflow-wrap:anywhere}a{display:inline-block;padding:10px 0}</style></head><body><main><h1>${title}</h1><p>${words}</p>${results}<p><a href="/${isPartKey(key) ? `#${key}` : ''}">Back to the home page</a></p></main></body></html>`, { status, headers: { ...HEADERS, 'Content-Type': 'text/html; charset=utf-8' } });
}

export const GET: APIRoute = ({ url }) => {
  try {
    const key = url.searchParams.get('part') ?? '', part = isPartKey(key) ? shownPoll(key) : null;
    if (!part) return json(404, { ok: false });
    return json(200, { ok: true, closed: pollClosed(part.closes), totals: pollTotals(key, part), resets: pollResets(key) });
  } catch {
    return json(503, { ok: false });
  }
};

const WORDS = {
  gone: [404, 'This poll is not on the home page any more.'],
  changed: [409, 'The question has changed since you opened the page. Go back and reload it.'],
  closed: [409, 'This poll is closed.'],
  bad: [400, 'Choose one of the answers.'],
  busy: [429, 'Very many people are voting right now, so your vote was not counted. Try again in a few minutes.'],
} as const;

export const POST: APIRoute = async ({ request, clientAddress }) => {
  const wantsJson = (request.headers.get('accept') ?? '').includes('application/json');
  const refuse = (status: number, words: string, key = '') => (wantsJson ? json(status, { ok: false, message: words }) : page(status, 'Your vote was not counted', words, key));
  const site = request.headers.get('sec-fetch-site');
  if (!originAllowed(request) || (site && site !== 'same-origin' && site !== 'none')) return refuse(403, 'Votes are only taken from this site.');
  if (!mayAsk(clientIp(request, clientAddress))) return refuse(429, 'Too many votes from this connection. Try again in a few minutes.');
  try {
    const form = await readFormLimited(request, 2048);
    if (!form || form === 'too_big') return refuse(400, 'Choose one of the answers.');
    const key = String(form.get('part') ?? ''), choice = form.get('choice');
    if (!isPartKey(key)) return refuse(400, 'Choose one of the answers.');
    const done = vote(key, String(form.get('poll') ?? ''), typeof choice === 'string' && /^\d{1,2}$/.test(choice) ? Number(choice) : -1);
    if (done.result !== 'ok') return refuse(WORDS[done.result][0], WORDS[done.result][1], key);
    return wantsJson ? json(200, { ok: true, totals: done.totals, resets: done.resets }) : page(200, 'Thank you for voting', 'Your vote was counted.', key, done.part, done.totals);
  } catch {
    return refuse(503, 'The vote could not be counted. Please try again.');
  }
};
