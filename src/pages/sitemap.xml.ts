// Every public address (issue #264). Rendered on the server; the middleware caches it and every publish clears it.
import type { APIRoute } from 'astro';
import { asUnavailable } from '../lib/public-stories';
import { siteBase, sitemapXml, xmlResponse } from '../lib/sitemap';

export const prerender = false;

export const GET: APIRoute = async ({ site }) => {
  try {
    return xmlResponse(await sitemapXml(siteBase(site)));
  } catch (err) {
    return asUnavailable(err);
  }
};
