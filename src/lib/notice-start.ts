// Starts the timer that sends daily summaries and notices held for quiet hours (issue #249). Imported by the server entry
// (see the "backup-start" plugin in astro.config.mjs), never by the middleware, so a build or prerender never loads it.
// The first check waits NOTICE_START_DELAY_MS (default 20 s) so startup work settles. Never throws.
import { ensureNoticeTimer } from './notice-queue';

try {
  const n = Number(process.env.NOTICE_START_DELAY_MS);
  const delay = Number.isFinite(n) && n >= 0 ? n : 20_000;
  const t = setTimeout(() => {
    try { ensureNoticeTimer(); } catch (err) { console.error('[notices] could not start:', err instanceof Error ? err.message : err); }
  }, delay);
  t.unref?.();
} catch { /* the site never depends on the timer starting */ }
