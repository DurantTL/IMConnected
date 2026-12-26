// One part of a sitemap too large for a single file (issue #264). A small site has none: /sitemap.xml is the whole list.
import type { APIRoute } from 'astro';
import { asUnavailable } from '../../lib/public-stories';
import { siteBase, sitemapParts, xmlResponse } from '../../lib/sitemap';
import { urlSet } from '../../lib/sitemap-xml';

export const prerender = false;

export const GET: APIRoute = async ({ site, params }) => {
  try {
    const parts = await sitemapParts(siteBase(site));
    const n = /^[1-9]\d{0,3}$/.test(params.part ?? '') ? Number(params.part) : 0;
    if (parts.length < 2 || n < 1 || n > parts.length) return new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });
    return xmlResponse(urlSet(parts[n - 1]));
  } catch (err) {
    return asUnavailable(err);
  }
};
