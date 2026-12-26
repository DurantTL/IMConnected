import { featureOn } from '../../lib/features';
import type { APIRoute } from 'astro';
import { readNavigation } from '../../lib/navigation-store';
import { readPublicChrome } from '../../lib/chrome-store';
import { publicSections, sectionsCustomised } from '../../lib/sections';
import { withoutDeadLinks, chromeWithoutDeadLinks } from '../../lib/page-links';
export const prerender = false;
export const GET: APIRoute = () => {
  try {
    const n = readNavigation();
    // `sections` (issue #187, additive): present once an administrator has saved definitions; visible categories only.
    // `chrome` (issue #156, additive): header and footer text, links and visibility, visible values only.
    return Response.json({ version: n.version, items: withoutDeadLinks(n.items.filter((i) => i.visible)), newsletterSignup: featureOn('newsletter') ? n.newsletterSignup : '', chrome: chromeWithoutDeadLinks(readPublicChrome()), ...(sectionsCustomised() ? { sections: publicSections() } : {}) }, { headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
  }
  catch { return Response.json({ error: 'Navigation is temporarily unavailable.' }, { status: 503, headers: { 'Cache-Control': 'no-store' } }); }
};
export const ALL: APIRoute = () => new Response('Method not allowed', { status: 405, headers: { Allow: 'GET', 'Cache-Control': 'no-store' } });
