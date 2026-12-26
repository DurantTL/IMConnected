// The podcast feed (issue #310): podcast.ts makes it. A plain 404 while it is off or its settings are incomplete.
import type { APIRoute } from 'astro';
import { podcastFeed } from '../lib/podcast';

export const prerender = false;

const plain = (status: number, text: string) => new Response(text, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });

export const GET: APIRoute = () => {
  let feed: string | null;
  try {
    feed = podcastFeed();
  } catch (err) {
    console.error('[podcast] the feed could not be made:', err instanceof Error ? err.message.slice(0, 200) : 'unknown error');
    return plain(503, 'Temporarily unavailable');
  }
  if (feed === null) return plain(404, 'Not found');
  return new Response(feed, { headers: { 'Content-Type': 'application/rss+xml; charset=utf-8', 'Cache-Control': 'public, max-age=300', 'X-Content-Type-Options': 'nosniff' } });
};
export const HEAD = GET;
