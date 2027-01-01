// Menu, header and footer links that point at a page which is not on the site (issue #189). Visitors never see them; the
// saved settings are not changed, so publishing the page brings the link back. Pure string work plus one small read.
import { featureOn, sitePathOff } from './features';
import { LANGUAGE_SLUG, liveLanguages } from './language-live';
import { languageBySlug } from './languages';
import { getDb } from './db';
import { GROUPS_SLUG, liveGroupKeys } from './groups';
import { addressFree } from './sections';
import { siteUrl } from './draft-http';
import { FAMILY_SLUG, publicCounts } from './family-notices';
import { KIND_INFO, kindBySlug } from './family-rules';
import type { Navigation } from './site-navigation';
import type { PublicChrome } from './site-chrome';

/** The address when a link is one of this site's (root-relative or on SITE_URL), else null. */
function ownLink(href: string): URL | null {
  let url: URL;
  try { url = new URL(href, 'https://links.invalid'); } catch { return null; }
  if (url.host !== 'links.invalid') {
    let own = '';
    try { own = new URL(siteUrl()).host; } catch { /* only root-relative links are ours then */ }
    if (url.host !== own) return null;
  }
  return url;
}

/** Does this link point at a part of the site that is turned off (issue #296)? */
const switchedOff = (href: string): boolean => {
  const url = ownLink(href);
  return !!url && sitePathOff(url.pathname);
};

/** The page address a link points at ('' for a /pages/ path that is not one page), or null for any other link. */
export function pageOfLink(href: string): string | null {
  const url = ownLink(href);
  if (!url) return null;
  if (url.pathname !== '/pages' && !url.pathname.startsWith('/pages/')) return null;
  const m = /^\/pages\/([^/]+)\/?$/.exec(url.pathname);
  return m ? m[1] : '';
}

/** The language a link's page lists: its code, '/' for any other address under /language/, else null (issue #271). */
function languageOfLink(href: string): string | null {
  const url = ownLink(href);
  if (!url || !(url.pathname === `/${LANGUAGE_SLUG}` || url.pathname.startsWith(`/${LANGUAGE_SLUG}/`)) || !addressFree(LANGUAGE_SLUG)) return null;
  const m = /^\/[^/]+\/([^/]+)(?:\/page\/\d+)?\/?$/.exec(url.pathname);
  return (m && languageBySlug(m[1])?.code) || '/';
}

/** The group a link points at: '' for the list of groups, a key, '/' for any other address under /groups/, else null. */
function groupOfLink(href: string): string | null {
  const url = ownLink(href);
  if (!url || !(url.pathname === `/${GROUPS_SLUG}` || url.pathname.startsWith(`/${GROUPS_SLUG}/`)) || !addressFree(GROUPS_SLUG)) return null;
  const m = /^\/[^/]+(?:\/(?:([^/]+)(?:\/page\/\d+)?\/?)?)?$/.exec(url.pathname);
  return m ? m[1] ?? '' : '/';
}

/** A family notices link (issue #270): '' for a further page of the list, a kind's address, '/' for another address under
 *  it that needs notices, else null (the list and the send page are there while the feature is on, issue #334). */
function familyOfLink(href: string): string | null {
  const url = ownLink(href);
  if (!url || !(url.pathname === `/${FAMILY_SLUG}` || url.pathname.startsWith(`/${FAMILY_SLUG}/`)) || !addressFree(FAMILY_SLUG)) return null;
  const parts = url.pathname.split('/').filter(Boolean).slice(1);
  return parts.length === 0 || parts[0] === 'send' ? null : parts[0] === 'page' ? '' : kindBySlug(parts[0]) ? parts[0] : '/';
}

/** A test for "this link would be a dead end". When pages can't be read, nothing counts as dead. */
export function deadPageLinks(): (href: string) => boolean {
  let live: Set<string> | null | undefined, groups: Set<string> | null | undefined, family: Set<string> | null | undefined, spoken: Set<string> | null | undefined;
  return (href) => {
    if (switchedOff(href)) return true;
    // Issue #271: a language's page is there only while it has a live story.
    const language = languageOfLink(href);
    if (language !== null) {
      if (spoken === undefined) {
        try { spoken = liveLanguages(); } catch { spoken = null; }
      }
      return spoken !== null && !spoken.has(language);
    }
    // Issue #268: a group's page, or the list of them, is there only while it has a live story.
    const group = groupOfLink(href);
    if (group !== null) {
      if (groups === undefined) {
        try { groups = liveGroupKeys(); } catch { groups = null; }
      }
      return groups !== null && !(group ? groups.has(group) : groups.size);
    }
    const notices = familyOfLink(href);
    if (notices !== null) {
      if (family === undefined) {
        try { family = new Set([...publicCounts().keys()].map((k) => KIND_INFO[k].slug)); } catch { family = null; }
      }
      return family !== null && !(notices ? family.has(notices) : family.size);
    }
    const slug = pageOfLink(href);
    if (slug === null) return false;
    if (live === undefined) {
      try {
        // A live page's current address and the old ones that redirect to it.
        live = new Set((getDb().prepare('SELECT live_slug AS slug FROM pages WHERE live = 1 UNION SELECT s.slug FROM page_slugs s JOIN pages p ON p.id = s.page_id WHERE p.live = 1').all() as { slug: string }[]).map((r) => r.slug));
      } catch {
        live = null;
      }
    }
    return live !== null && !live.has(slug);
  };
}

export function withoutDeadLinks(items: Navigation['items']): Navigation['items'] {
  const dead = deadPageLinks();
  return items.filter((i) => !dead(i.href));
}

export function chromeWithoutDeadLinks(chrome: PublicChrome): PublicChrome {
  const dead = deadPageLinks();
  const h = chrome.header, f = chrome.footer;
  const links = f.involved?.links.filter((l) => !dead(l.url)) ?? [];
  return {
    version: chrome.version,
    ...(chrome.org ? { org: chrome.org } : {}),
    header: { ...h, submit: featureOn('form') ? h.submit : null, topLine: h.topLine && h.topLine.link && dead(h.topLine.link.url) ? { ...h.topLine, link: null } : h.topLine },
    footer: {
      ...f,
      statement: f.statement.button && dead(f.statement.button.url) ? { ...f.statement, button: null } : f.statement,
      involved: f.involved && links.length ? { ...f.involved, links } : null,
    },
  };
}

/** Where the saved settings link to any of these addresses, in words, for the editor's warnings. */
export function linkPlaces(slugs: readonly string[], menu: { label: string; href: string; visible: boolean }[], chrome: PublicChrome): string[] {
  const hit = (href: string) => { const s = pageOfLink(href); return s !== null && slugs.includes(s); };
  const out = menu.filter((i) => i.visible && hit(i.href)).map((i) => `the website menu (“${i.label}”)`);
  if (chrome.header.topLine?.link && hit(chrome.header.topLine.link.url)) out.push(`the header’s top line (“${chrome.header.topLine.link.label}”)`);
  if (chrome.footer.statement.button && hit(chrome.footer.statement.button.url)) out.push(`the footer button (“${chrome.footer.statement.button.label}”)`);
  for (const l of chrome.footer.involved?.links ?? []) if (hit(l.url)) out.push(`the footer links (“${l.label}”)`);
  return out;
}
