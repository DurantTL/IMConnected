// One part of a sitemap too large for a single file (issue #264). A small site has none: /sitemap.xml is the whole list.
import type { APIRoute } from 'astro';
import { asUnavailable } from '../../lib/public-stories';
import { siteBase, sitemapFiles, xmlResponse } from '../../lib/sitemap';

export const prerender = false;

export const GET: APIRoute = async ({ site, params }) => {
  try {
    const n = /^[1-9]\d{0,3}$/.test(params.part ?? '') ? Number(params.part) : 0;
    const files = n ? await sitemapFiles(siteBase(site)) : [];
    if (files.length < 2 || n > files.length) return new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });
    return xmlResponse(files[n - 1]);
  } catch (err) {
    return asUnavailable(err);
  }
};
