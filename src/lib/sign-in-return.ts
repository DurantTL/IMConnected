// Where a signed-out person was going (issue #181), so a link from an email still works after signing in. The middleware
// remembers the dashboard page in a short-lived cookie; the last step of every way of signing in reads it once. The
// value is never trusted or echoed: safeDestination() accepts only the pages listed here and REBUILDS the address from
// parsed parts, both when it is stored and when it is read. It only chooses where to go: two-step sign-in, the
// middleware's rules and each page's own permission checks all still apply.
import type { AstroCookies } from 'astro';
import { safeContentBack, safeDraftBack, safeMagazineBack, safePublishedBack } from './admin-back';
import { calendarHref, readCalendarView } from './calendar-dates';
import { homePath, mayReachPath, type Actor } from './permissions';

export const NEXT_COOKIE = '__Host-imc_next';
const NEXT_MS = 30 * 60 * 1000;
const MAX = 1000;

const LISTS = ['/admin', '/admin/announcements', '/admin/events'];
const PLAIN = ['/admin/home', '/admin/settings', '/admin/my-work', '/admin/style-guide/read', '/admin/account', '/admin/editors', '/admin/roles', '/admin/pages', '/admin/profile', '/admin/designs/templates', '/admin/newsletters', '/admin/social', '/admin/family-notices', '/admin/family-notices/new'];
const SITE_PAGES = ['/admin/audit', '/admin/website', '/admin/website/menu', '/admin/website/colors', '/admin/backups', '/admin/services', '/admin/services/email', '/admin/newsletter-services', '/admin/social/connect', '/admin/audience/search/connect', '/admin/security', '/admin/organization', '/admin/features', '/admin/search', '/admin/google', '/admin/publishing-rules', '/admin/storage', '/admin/redirects', '/admin/site-check', '/admin/style-guide', '/admin/podcast', '/admin/notices', '/admin/navigation', '/admin/sections', '/admin/groups', '/admin/languages', '/admin/homepage', '/admin/header-footer', '/admin/issues', '/admin/magazine/sections', '/admin/magazine/notices', '/admin/family-notices/settings'];

/** The canonical dashboard address for a path and query, or null for anything that is not one of the listed pages. */
export function safeDestination(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > MAX) return null;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0020\u007f-\uffff\\#]/.test(raw)) return null;
  const cut = raw.indexOf('?');
  let path = cut === -1 ? raw : raw.slice(0, cut);
  const query = cut === -1 ? '' : raw.slice(cut + 1);
  // No encoding, dots or doubled slashes in the path: it must be written exactly as one of ours.
  if (!/^\/admin(\/[a-z0-9-]+)*\/?$/.test(path)) return null;
  path = path.replace(/\/$/, '');
  if (path === '/admin/calendar') return query ? calendarHref(readCalendarView(new URLSearchParams(query))) : path;
  if (LISTS.includes(path)) return safeDraftBack(query ? `${path}?${query}` : path);
  if (path === '/admin/content') return safeContentBack(query ? `${path}?${query}` : path);
  if (path === '/admin/magazine') return safeMagazineBack(query ? `${path}?${query}` : path);
  if (path === '/admin/published') return safePublishedBack(query ? `${path}?${query}` : path);
  if (path === '/admin/issues') {
    const issue = new URLSearchParams(query).get('issue') ?? '';
    return /^[1-9]\d{0,3}$/.test(issue) ? `${path}?issue=${issue}` : path;
  }
  if (PLAIN.includes(path) || SITE_PAGES.includes(path)) return path;
  if (path === '/admin/designs') {
    const id = new URLSearchParams(query).get('draft') ?? '';
    return /^\d{1,12}$/.test(id) ? `${path}?draft=${Number(id)}` : path;
  }
  const design = /^\/admin\/designs\/(\d{1,12})$/.exec(path);
  if (design) return `/admin/designs/${Number(design[1])}`;
  const post = /^\/admin\/social\/(\d{1,12})$/.exec(path);
  if (post) return `/admin/social/${Number(post[1])}`;
  const edition = /^\/admin\/newsletters\/(\d{1,12})$/.exec(path);
  if (edition) return `/admin/newsletters/${Number(edition[1])}`;
  const notice = /^\/admin\/family-notices\/(\d{1,12})$/.exec(path);
  if (notice) return `/admin/family-notices/${Number(notice[1])}`;
  const one = /^\/admin\/pages\/(\d{1,12})$/.exec(path);
  if (one) return `/admin/pages/${Number(one[1])}`;
  if (path === '/admin/review') {
    const id = new URLSearchParams(query).get('draft') ?? '';
    return /^\d{1,12}$/.test(id) ? `${path}?draft=${Number(id)}` : path;
  }
  const draft = /^\/admin\/drafts\/(\d{1,12})(\/notes)?$/.exec(path);
  return draft ? `/admin/drafts/${Number(draft[1])}${draft[2] ? '/notes' : ''}` : null;
}

const options = { httpOnly: true, secure: true, sameSite: 'lax', path: '/' } as const;

export function forgetDestination(cookies: AstroCookies): void {
  if (cookies.has(NEXT_COOKIE)) cookies.set(NEXT_COOKIE, '', { ...options, maxAge: 0 });
}

/** For a signed-out (or half signed-in) GET of a dashboard page. Plain /admin means "no particular page". */
export function rememberDestination(cookies: AstroCookies, method: string, url: URL): void {
  if (method !== 'GET') return;
  const to = safeDestination(url.pathname + url.search);
  if (to === '/admin') forgetDestination(cookies);
  else if (to) cookies.set(NEXT_COOKIE, to, { ...options, maxAge: NEXT_MS / 1000 });
}

/** Read once, at the end of signing in: the remembered page if this person may reach it, otherwise where they usually start. */
export function takeDestination(cookies: AstroCookies, actor: Actor | null | undefined): string {
  const to = safeDestination(cookies.get(NEXT_COOKIE)?.value);
  forgetDestination(cookies);
  if (!to) return homePath(actor);
  const path = to.split('?')[0];
  if (!mayReachPath(actor, path)) return homePath(actor);
  return to;
}
