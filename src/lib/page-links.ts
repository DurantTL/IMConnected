// Menu, header and footer links that point at a page which is not on the site (issue #189). Visitors never see them; the
// saved settings are not changed, so publishing the page brings the link back. Pure string work plus one small read.
import { getDb } from './db';
import { siteUrl } from './draft-http';
import type { Navigation } from './site-navigation';
import type { PublicChrome } from './site-chrome';

/** The page address a link points at ('' for a /pages/ path that is not one page), or null for any other link. */
export function pageOfLink(href: string): string | null {
  let url: URL;
  try { url = new URL(href, 'https://links.invalid'); } catch { return null; }
  if (url.host !== 'links.invalid') {
    let own = '';
    try { own = new URL(siteUrl()).host; } catch { /* only root-relative links are ours then */ }
    if (url.host !== own) return null;
  }
  if (url.pathname !== '/pages' && !url.pathname.startsWith('/pages/')) return null;
  const m = /^\/pages\/([^/]+)\/?$/.exec(url.pathname);
  return m ? m[1] : '';
}

/** A test for "this link would be a dead end". When pages can't be read, nothing counts as dead. */
export function deadPageLinks(): (href: string) => boolean {
  let live: Set<string> | null | undefined;
  return (href) => {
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
    header: { ...h, topLine: h.topLine && h.topLine.link && dead(h.topLine.link.url) ? { ...h.topLine, link: null } : h.topLine },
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
