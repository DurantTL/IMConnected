// The stories of the last two days, in Google News form (issue #264).
import type { APIRoute } from 'astro';
import { asUnavailable } from '../lib/public-stories';
import { newsSitemapXml, siteBase, xmlResponse } from '../lib/sitemap';

export const prerender = false;

export const GET: APIRoute = async ({ site }) => {
  try {
    return xmlResponse(await newsSitemapXml(siteBase(site)));
  } catch (err) {
    return asUnavailable(err);
  }
};
