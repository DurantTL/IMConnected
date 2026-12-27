// Starts the timer that notes each day the server was counting (issue #279), so a day without a single reader is not taken
// for a day counting was off. Imported by the server entry (see the "backup-start" plugin in astro.config.mjs), never by
// the middleware, so a build or prerender never loads it. While the feature is off it opens and writes nothing.
import { ensureDayMarks } from './audience';

try {
  ensureDayMarks();
} catch { /* the site never depends on the numbers */ }
