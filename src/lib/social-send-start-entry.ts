// Starts the timer that posts to Facebook and Instagram (issue #284) when the server starts, like schedule-start.ts.
// Imported by the server entry (the "backup-start" plugin in astro.config.mjs): a build never loads it. The first check
// waits SOCIAL_START_DELAY_MS (default 20 s) so the database work at start settles first. Never throws.
import { ensureSocialSender } from './social-send';

const testing = ['META_GRAPH_URL', 'META_DIALOG_URL', 'META_TEST_PUBLIC_ADDRESS', 'META_TEST_ENDPOINTS'].filter((name) => process.env[name]?.trim());
if (process.env.NODE_ENV === 'production' && testing.length) console.warn(`[social] test-only settings are set on a production server: ${testing.join(', ')}. Remove them.`);

try {
  const n = Number(process.env.SOCIAL_START_DELAY_MS);
  const t = setTimeout(() => {
    try { ensureSocialSender(); } catch (err) { console.error(`[social] could not start: ${(err as Error)?.name ?? 'error'}`); }
  }, Number.isFinite(n) && n >= 0 && process.env.SOCIAL_START_DELAY_MS ? n : 20_000);
  t.unref?.();
} catch { /* the site never depends on this starting */ }
