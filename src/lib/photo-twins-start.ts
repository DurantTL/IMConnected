// Starts the background pass of photo-identity.ts when the server starts. Imported by the server entry (the
// "backup-start" plugin in astro.config.mjs), never by the middleware. It runs again from time to time for files put there
// by something else (an older release after a rollback ran with its own server; a restore). The timers are unref'd.
import { learnTwins } from './photo-identity';

try {
  const number = (value: string | undefined, fallback: number) => (Number(value) > 0 ? Number(value) : fallback);
  const first = setTimeout(() => {
    void learnTwins();
    setInterval(() => void learnTwins(), number(process.env.PHOTO_TWINS_EVERY_MS, 60 * 60 * 1000)).unref?.();
  }, number(process.env.PHOTO_TWINS_DELAY_MS, 5000));
  first.unref?.();
} catch { /* the site never depends on this starting */ }
