import { FEATURE_KEYS, pathIsOff } from './lib/features-rules';
import { groupFilterOn } from './lib/groups';
import { getSection } from './lib/sections';
import { adminPathOff, sitePathOff } from './lib/features';
import { defineMiddleware } from 'astro:middleware';
import { getDb } from './lib/db';
import { mayReachPath, isAdminOnlyPath, isHiddenPath } from './lib/permissions';
import { ensureRetention } from './lib/retention';
import { authSecretOk } from './lib/auth/secret';
import { cachedPage, publicCacheKey, PUBLIC_CACHE_CONTROL } from './lib/public-cache';
import { SESSION_COOKIE, readSession, touchSession, clearSessionCookie } from './lib/auth/session';
import { rememberDestination } from './lib/sign-in-return';
import { mayOpenInRoleView } from './lib/permissions';
import { VIEW_DEAD_PATH, VIEW_STOP_PATH, deadForms, readViewing } from './lib/view-as';
import { whileViewing } from './lib/view-context';

// Runs for every request, including while prerendering public pages at build time. For anything
// outside /admin and /api/admin it returns immediately without touching the database or cookies. The one
// addition (epic #25, step 2): for the few GET paths the server renders from the stories table (home, sections,
// areas, their paged versions /<section>/page/<n>/ and /<section>/<area>/page/<n>/, stories, /stories.json, /rss.xml) it answers from the in-memory page cache (src/lib/public-cache.ts),
// or renders once and keeps the result. That is a Map lookup keyed by a pure string check; any other path
// goes straight to next().

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

// The editor's heartbeat (issue #182). It is sent by a page left open, not by a person doing something, so it must not
// slide the idle timeout; it also leaves the session cookie alone (another tab may have just signed in again).
// The question whether newer Google figures are ready (issue #281), and
// My profile's "is this still you?" question before a send (issue #219) are the same kind of request.
const HEARTBEAT_PATH = /^\/api\/admin\/((drafts|pages)\/\d{1,12}\/presence|profile\/check|audience\/search)$/;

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

const redirect = (to: string) => harden(new Response(null, { status: 302, headers: { Location: to } }));
const json = (status: number, error: string, extra: Record<string, string> = {}) =>
  harden(new Response(JSON.stringify({ ok: false, error, ...extra }), { status, headers: { 'Content-Type': 'application/json' } }));

const escapeHtml = (v: string) => v.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const plainPage = (title: string, body: string) =>
  harden(new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${title}</title><body style="font-family:system-ui;max-width:640px;margin:48px auto;padding:0 16px">${body}</body></html>`, { status: 403, headers: { 'Content-Type': 'text/html; charset=utf-8' } }));

/**
 * A refusal while seeing the dashboard as a role (issue #245), with the way out. `fixable` keeps an editor tab that was
 * open before from treating this as the end of its draft: the typed text stays and can be saved after leaving the view.
 */
function viewRefusal(kind: 'page' | 'api', roleName: string | null, userId: number, reading = false): Response {
  const ended = roleName === null;
  const message = reading
    ? 'This page can’t be opened while you are looking at the dashboard as another role.'
    : ended ? 'That page was opened in the read-only view, which has ended, so nothing was changed. Open the page again to make the change.' : 'You are only looking at the dashboard as another role, so nothing was changed. Stop that view first.';
  if (kind === 'api') return json(403, message, { reason: 'view_only', fixable: 'true' });
  const way = ended
    ? '<p><a href="/admin">Back to the dashboard</a></p>'
    : `<form method="post" action="${VIEW_STOP_PATH}"><input type="hidden" name="page_user" value="${userId}"><button type="submit" style="min-height:44px;padding:10px 18px;font:inherit">Stop seeing as ${escapeHtml(roleName)}</button></form><p><a href="/admin">Back to the dashboard</a></p>`;
  return plainPage('Read only', `<h1>${ended ? 'The read-only view ended' : reading ? 'Not open in this view' : 'Read only'}</h1><p>${message}</p>${way}`);
}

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
    // Issue #296: an address of a feature that is turned off is the ordinary 404. Only those few addresses are asked
    // about, and never while a page is built.
    if (!context.isPrerendered && pathIsOff(path, FEATURE_KEYS, 'site') && sitePathOff(path)) return new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });
    if (context.request.method !== 'GET') return next();
    // A search on the churches list (issue #185) is never cached: the key is the path, and terms are unbounded.
    // Nor is a section page asked for one conference or group (issue #268).
    if (url.searchParams.has('group') && getSection(path.split('/')[1]) && groupFilterOn()) {
      const response = await next();
      response.headers.set('Cache-Control', 'no-store');
      return response;
    }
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
  // "See the dashboard as this role" (issue #245): read only, the way out and signing out excepted, and the person below
  // holds only what both they and the role hold. It never reaches the public pages or their cache (handled above).
  let user = found.user;
  if (found.session.mfaPassed && path !== '/api/admin/logout') {
    const view = readViewing(context.cookies, found.user, found.session);
    const reads = request.method === 'GET' || request.method === 'HEAD';
    // A form of a page made in the view: refused whether or not the view is still on.
    if (path === VIEW_DEAD_PATH && (!view || view === 'ended')) return viewRefusal(kind, null, user.id);
    if (view === 'ended' && !reads && path !== VIEW_STOP_PATH) return viewRefusal(kind, null, user.id);
    if (view && view !== 'ended' && path !== VIEW_STOP_PATH) {
      if (!reads || !mayOpenInRoleView(path)) return viewRefusal(kind, view.roleName, user.id, reads);
      user = view.user;
      context.locals.user = user;
      context.locals.viewAs = { roleName: view.roleName, sections: view.sections };
    }
  }
  const viewing = context.locals.viewAs;
  // Issue #296: a screen of a feature that is turned off is not there, for anyone.
  if (found.session.mfaPassed && adminPathOff(path)) return kind === 'api' ? json(404, 'Not found.') : harden(new Response(null, { status: 404 }));
  // The first layer (issues #177, #244): permissions.ts says which permission each address needs; the routes check again.
  if (found.session.mfaPassed && !mayReachPath(user, path, request.method)) {
    if (isHiddenPath(path)) return kind === 'api' ? json(404, 'Not found.') : harden(new Response(null, { status: 404 }));
    const admins = found.user.role !== 'admin' && isAdminOnlyPath(path);
    const message = admins ? 'Administrators only.' : 'You don’t have permission to open this page.';
    if (kind === 'api') return json(403, message);
    const way = viewing ? `<form method="post" action="${VIEW_STOP_PATH}"><button type="submit" style="min-height:44px;padding:10px 18px;font:inherit">Stop seeing as ${escapeHtml(viewing.roleName)}</button></form>` : '';
    return plainPage('Not allowed', `<h1>${admins ? 'Administrators only' : 'Not allowed'}</h1><p>${admins ? 'This page is for administrators.' : message} <a href="/admin">Back to the dashboard</a></p>${way}`);
  }
  if (!viewing) return harden(await next());
  // The whole answer is made while the reduced person is in force, so nothing rendered later reads the viewer's own rights.
  return harden(await whileViewing(user, async () => {
    const res = await next();
    const html = (res.headers.get('Content-Type') ?? '').startsWith('text/html');
    const done = new Response(!res.body ? null : html ? deadForms(await res.text()) : await res.arrayBuffer(), res);
    if (html) done.headers.delete('Content-Length');
    // Astro carries a response's cookies beside it, not in its headers.
    const cookies = Symbol.for('astro.cookies');
    if (cookies in res) Reflect.set(done, cookies, Reflect.get(res, cookies));
    return done;
  }));
});
