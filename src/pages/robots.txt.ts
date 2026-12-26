// robots.txt (issue #264): everything may be read, plus whatever an administrator chose about AI crawlers, and where the
// sitemaps are. If the choice can't be read the answer is 503, never a file that quietly allows what was turned off.
import type { APIRoute } from 'astro';
import { robotsTxt } from '../lib/robots';
import { robotsChoice } from '../lib/google-settings';
import { siteBase } from '../lib/sitemap';

export const prerender = false;

export const GET: APIRoute = ({ site }) => {
  const base = siteBase(site);
  let choice;
  try {
    choice = robotsChoice();
  } catch (err) {
    console.error('[robots] could not read the settings:', err instanceof Error ? err.message.slice(0, 200) : 'unknown error');
    return new Response('Try again shortly.\n', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'Retry-After': '30' } });
  }
  return new Response(robotsTxt(choice, [new URL('/sitemap.xml', base).href, new URL('/news-sitemap.xml', base).href]), { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
};
