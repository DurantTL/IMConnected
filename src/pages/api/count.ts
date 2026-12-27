// Visitor numbers (issue #279): where the counting script of a public page reports one view. It opens no session, sets
// no cookie, keeps nothing about the sender and always answers the same, so it says nothing about what was counted.
// While the feature is off the middleware answers 404 before this runs.
import type { APIRoute } from 'astro';
import { ownHosts, record } from '../../lib/audience';
import { featureOn } from '../../lib/features';
import { takeSlot } from '../../lib/rate-window';
import { clientIp, originAllowed } from '../../lib/request';
import { SESSION_COOKIE } from '../../lib/auth/session';

export const prerender = false;

const BODY_MAX = 2048;
// Limits in memory only. An address is a key here for a minute at most and is never written or logged.
const MINUTE = 60_000, PER_ADDRESS = 120, IN_ALL = 3000, ADDRESSES_MAX = 10_000;
const byAddress = new Map<string, number[]>();
const inAll: number[] = [];
let swept = 0;

function allowed(address: string, now = Date.now()): boolean {
  if (now - swept >= MINUTE || byAddress.size > ADDRESSES_MAX) {
    swept = now;
    for (const [key, hits] of byAddress) if (now - (hits.at(-1) ?? 0) >= MINUTE) byAddress.delete(key);
    if (byAddress.size > ADDRESSES_MAX) byAddress.clear();
  }
  let hits = byAddress.get(address);
  if (!hits) byAddress.set(address, (hits = []));
  return takeSlot(hits, now, PER_ADDRESS, MINUTE) && takeSlot(inAll, now, IN_ALL, MINUTE);
}

/** Programs that say what they are. Most others never run the script at all. */
const ROBOT = /bot|crawl|spider|slurp|headless|lighthouse|pagespeed|preview|prerender|facebookexternalhit|embedly|monitor|pingdom|uptime|curl|wget|python|httpclient|java\/|go-http|node-fetch|undici|axios|phantom|selenium|playwright|puppeteer/i;

const done = () => new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });

/** The body as text, or null when it is larger than a count can be. */
async function small(request: Request): Promise<string | null> {
  if (Number(request.headers.get('content-length') ?? 0) > BODY_MAX) return null;
  if (!request.body) return '';
  const reader = request.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done: end, value } = await reader.read();
    if (end) return Buffer.concat(parts).toString('utf8');
    size += value.byteLength;
    if (size > BODY_MAX) { await reader.cancel().catch(() => {}); return null; }
    parts.push(value);
  }
}

export const POST: APIRoute = async ({ request, clientAddress }) => {
  if (!featureOn('visitors')) return new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });
  const header = (name: string) => request.headers.get(name) ?? '';
  // A browser that asks not to be followed.
  if (header('dnt') === '1' || header('sec-gpc') === '1') return done();
  // Only our own pages: a browser says where a request comes from, and another site's page does not count.
  if (!header('origin') || !originAllowed(request) || (header('sec-fetch-site') && header('sec-fetch-site') !== 'same-origin')) return done();
  const agent = header('user-agent');
  if (!agent || ROBOT.test(agent)) return done();
  // Someone signed in to the dashboard is not a reader. Only whether the cookie is there is looked at: no session is
  // opened, read or kept alive.
  if (header('cookie').split(';').some((c) => c.trim().startsWith(`${SESSION_COOKIE}=`))) return done();
  if (!allowed(clientIp(request, clientAddress))) return done();
  try {
    const text = await small(request);
    if (!text) return done();
    const body = JSON.parse(text) as Record<string, unknown> | null;
    if (body && typeof body === 'object') record({ page: body.p, referrer: body.r, source: body.source, medium: body.medium, campaign: body.campaign, own: ownHosts(request) });
  } catch {
    // Not a count, or the database could not be read: the page does not care.
  }
  return done();
};
