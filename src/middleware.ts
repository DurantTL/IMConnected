import { defineMiddleware } from 'astro:middleware';
import { getDb } from './lib/db';
import { mayReachPath } from './lib/permissions';
import { ensureRetention } from './lib/retention';
import { authSecretOk } from './lib/auth/secret';
import { cachedPage, publicCacheKey, PUBLIC_CACHE_CONTROL } from './lib/public-cache';
import { SESSION_COOKIE, readSession, touchSession, clearSessionCookie } from './lib/auth/session';
import { rememberDestination } from './lib/sign-in-return';

// Runs for every request, including while prerendering public pages at build time. For anything
// outside /admin and /api/admin it returns immediately without touching the database or cookies. The one
// addition (epic #25, step 2): for the few GET paths the server renders from the stories table (home, sections,
// areas, their paged versions /<section>/page/<n>/ and /<section>/<area>/page/<n>/, stories, /stories.json, /rss.xml) it answers from the in-memory page cache (src/lib/public-cache.ts),
// or renders once and keeps the result. That is a Map lookup keyed by a pure string check; any other path
// goes straight to next().

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

// The editor's heartbeat (issue #182). It is sent by a page left open, not by a person doing something, so it must not
// slide the idle timeout; it also leaves the session cookie alone (another tab may have just signed in again).
// My profile's "is this still you?" question before a send (issue #219) is the same kind of request.
const HEARTBEAT_PATH = /^\/api\/admin\/((drafts|pages)\/\d{1,12}\/presence|profile\/check)$/;

// Reachable with no session. Invite links are exactly /admin/invite/<token> (one segment), so a
// future /admin/invite page (an admin inviting an editor) stays behind sign-in.
// Google / Microsoft sign-in start and return (GET only; the callback checks its own state cookie). Also reachable
// with a half-signed-in session, like /admin/login, so a leftover one never blocks a new sign-in.
const OAUTH_PATH = /^\/admin\/oauth\/(google|microsoft)(\/callback)?$/;
const OPEN_PAGES = ['/admin/login'];
const INVITE_PATH = /^\/admin\/invite\/[^/]+$/;
// Reachable with a session that has passed the first factor but not 2FA yet. EXACT paths only: the
// later sign-in issues add theirs one by one (and enrollment handlers must also call canEnrollWithoutMfa).
const MFA_PAGES = ['/admin/login', '/admin/2fa', '/admin/2fa/setup'];
const MFA_API = [
  '/api/admin/logout',
  '/api/admin/passkeys/login/options', // a leftover half-signed-in session must not block a passkey sign-in
  '/api/admin/passkeys/options',
  '/api/admin/passkeys/register/options', // the handler also calls canEnrollWithoutMfa
];
// Sign-in API routes added by later issues (e.g. /api/admin/login) go here by exact path.
// Logout is open so an expired or invalid session can still sign out and be sent to the login page.
const OPEN_API = ['/api/admin/logout', '/api/admin/passkeys/login/options'];

const isOpen = (kind: 'page' | 'api', path: string) =>
  kind === 'page' ? OPEN_PAGES.includes(path) || INVITE_PATH.test(path) || OAUTH_PATH.test(path) : OPEN_API.includes(path);
const mfaPending = (kind: 'page' | 'api', path: string) => (kind === 'page' ? MFA_PAGES.includes(path) || OAUTH_PATH.test(path) : MFA_API.includes(path));

function guardedKind(path: string): 'page' | 'api' | null {
  if (path === '/admin' || path.startsWith('/admin/')) return 'page';
  if (path === '/api/admin' || path.startsWith('/api/admin/')) return 'api';
  return null;
}

function siteHost(): string | null {
  try {
    return process.env.SITE_URL ? new URL(process.env.SITE_URL).host : null;
  } catch {
    return null;
  }
}

function originOk(request: Request, url: URL): boolean {
  const origin = request.headers.get('origin');
  if (!origin) return false;
  let host: string;
  try {
    host = new URL(origin).host;
  } catch {
    return false;
  }
  const allowed = new Set<string>([url.host]);
  const site = siteHost();
  if (site) allowed.add(site);
  const reqHost = request.headers.get('host');
  if (reqHost) allowed.add(reqHost);
  if (process.env.TRUST_PROXY === 'true' || process.env.TRUST_PROXY === 'cloudflare') {
    const fwd = request.headers.get('x-forwarded-host')?.split(',')[0]?.trim();
    if (fwd) allowed.add(fwd);
  }
  return allowed.has(host);
}

function harden(res: Response): Response {
  const set = (r: Response) => {
    r.headers.set('Cache-Control', 'no-store');
    r.headers.set('X-Robots-Tag', 'noindex');
    r.headers.set('X-Frame-Options', 'DENY');
    return r;
  };
  try {
    return set(res);
  } catch {
    // Immutable headers (e.g. a redirect built by the framework): copy the response.
    return set(new Response(res.body, res));
  }
}

// Admin-only: the audit log, the backup status, and every state-changing request to the Editors page. Editors may read
// /admin/editors (names only). The pages and the actions check the role again.
const adminOnly = (path: string, method: string) =>
  path === '/admin/navigation' ||
  path === '/admin/sections' || path.startsWith('/admin/sections/') ||
  path === '/admin/appearance' ||
  path === '/admin/appearance/preview' ||
  path === '/admin/homepage' ||
  path === '/admin/homepage/preview' ||
  path === '/admin/header-footer' ||
  path === '/admin/issues' ||
  path === '/admin/audit' ||
  path.startsWith('/admin/corrections/') ||
  path === '/api/admin/audit' ||
  path === '/admin/backups' ||
  path === '/admin/services' ||
  path === '/admin/services/email' ||
  path === '/api/admin/backups' || path.startsWith('/api/admin/backups/') ||
  path === '/api/admin/editors' || path.startsWith('/api/admin/editors/') ||
  (!SAFE_METHODS.has(method) && path === '/admin/editors');

const redirect = (to: string) => harden(new Response(null, { status: 302, headers: { Location: to } }));
const json = (status: number, error: string, extra: Record<string, string> = {}) =>
  harden(new Response(JSON.stringify({ ok: false, error, ...extra }), { status, headers: { 'Content-Type': 'application/json' } }));

/** A cached or freshly rendered public page, with the headers that let Cloudflare keep it briefly. */
async function servePublic(key: string, next: () => Promise<Response>): Promise<Response> {
  const out = await cachedPage(key, async () => {
    const res = await next();
    // A page that says no-store is a degraded one (issue #194: issue extras unreadable): served, never kept.
    if (res.status !== 200 || res.headers.get('Cache-Control') === 'no-store') return { response: res };
    return { page: { body: await res.text(), type: res.headers.get('Content-Type') || 'text/html; charset=utf-8' } };
  });
  if ('page' in out) {
    return new Response(out.page.body, {
      status: 200,
      headers: { 'Content-Type': out.page.type, 'Cache-Control': PUBLIC_CACHE_CONTROL, 'X-Page-Cache': out.hit ? 'hit' : 'miss' },
    });
  }
  // An unknown or unpublished story, or an error: never cached, never kept by a shared cache.
  const res = new Response(out.response.body, out.response);
  res.headers.set('Cache-Control', 'no-store');
  return res;
}

export const onRequest = defineMiddleware(async (context, next) => {
  const url = context.url;
  const path = url.pathname.length > 1 ? url.pathname.replace(/\/+$/, '') : url.pathname;
  const kind = guardedKind(path);
  if (!kind) {
    if (context.request.method !== 'GET') return next();
    // A search on the churches list (issue #185) is never cached: the key is the path, and terms are unbounded.
    const key = path === '/churches' && url.search ? null : publicCacheKey(path);
    return key ? servePublic(key, next) : next();
  }

  // Without AUTH_SECRET (32+ characters) nothing under /admin runs: it protects the stored TOTP secrets.
  if (!authSecretOk()) {
    console.error('[auth] AUTH_SECRET is missing or shorter than 32 characters; /admin is disabled.');
    return kind === 'api'
      ? json(503, 'The editor dashboard is not configured.')
      : harden(
          new Response(
            '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Editors unavailable</title><body style="font-family:system-ui;max-width:640px;margin:48px auto;padding:0 16px"><h1>Editor dashboard not configured</h1><p>The server is missing its AUTH_SECRET setting. The public site is not affected. Please tell the site administrator.</p></body>',
            { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } },
          ),
        );
  }

  // A broken database must only take /admin down, never the public site.
  try {
    getDb();
    ensureRetention();
  } catch (err) {
    console.error('[db] unavailable:', err instanceof Error ? err.message : err);
    return kind === 'api'
      ? json(503, 'The editor dashboard is temporarily unavailable.')
      : harden(
          new Response(
            '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Editors unavailable</title><body style="font-family:system-ui;max-width:640px;margin:48px auto;padding:0 16px"><h1>Editor dashboard unavailable</h1><p>The editor database could not be opened. The public site is not affected. Please tell the site administrator.</p></body>',
            { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } },
          ),
        );
  }

  const request = context.request;
  if (!SAFE_METHODS.has(request.method) && !originOk(request, url)) {
    return json(403, 'Cross-origin request blocked.');
  }

  const heartbeat = HEARTBEAT_PATH.test(path);
  const found = readSession(context.cookies.get(SESSION_COOKIE)?.value);
  if (!found) {
    if (!heartbeat && context.cookies.has(SESSION_COOKIE)) clearSessionCookie(context.cookies);
    if (isOpen(kind, path)) return harden(await next());
    if (kind !== 'page') return json(401, 'Sign in required.');
    // Issue #181: a link to a dashboard page (from an email) still leads there after signing in.
    rememberDestination(context.cookies, request.method, url);
    return redirect('/admin/login');
  }

  if (!heartbeat) touchSession(found.session);
  context.locals.user = found.user;
  context.locals.session = found.session;

  if (!found.session.mfaPassed && !mfaPending(kind, path)) {
    if (kind !== 'page') return json(403, 'Two-factor verification required.', { reason: 'mfa' });
    rememberDestination(context.cookies, request.method, url);
    return redirect('/admin/2fa');
  }
  if (context.locals.user?.role !== 'admin' && adminOnly(path, request.method)) {
    return kind === 'api'
      ? json(403, 'Administrators only.')
      : harden(
          new Response(
            '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Not allowed</title><body style="font-family:system-ui;max-width:640px;margin:48px auto;padding:0 16px"><h1>Administrators only</h1><p>This page is for administrators. <a href="/admin">Back to the drafts</a>.</p></body>',
            { status: 403, headers: { 'Content-Type': 'text/html; charset=utf-8' } },
          ),
        );
  }
  // Contributors (issue #177) reach only the addresses permissions.ts lists; the routes check the draft again.
  if (found.session.mfaPassed && !mayReachPath(found.user, path)) {
    return kind === 'api'
      ? json(403, 'You don’t have permission to do that.')
      : harden(new Response('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Not allowed</title><body style="font-family:system-ui;max-width:640px;margin:48px auto;padding:0 16px"><h1>Not allowed</h1><p>Your account can’t open this page. <a href="/admin">Back to your drafts</a>.</p></body>', { status: 403, headers: { 'Content-Type': 'text/html; charset=utf-8' } }));
  }
  return harden(await next());
});
