// Warns once, when the server starts, about test-only email settings under NODE_ENV=production. Imported by the server
// entry (see the "backup-start" plugin in astro.config.mjs); never loaded by a build, never touches the database.
import { overridesAllowed, TEST_VARS } from './override';

const used = TEST_VARS.filter((name) => process.env[name]?.trim());
if (used.length && process.env.NODE_ENV === 'production') {
  console.warn(
    overridesAllowed(process.env)
      ? `[mail] WARNING: ${used.join(', ')} set with MAIL_TEST_ENDPOINTS=1 under NODE_ENV=production, so email goes to a test endpoint. For tests only; unset on a real site.`
      : `[mail] WARNING: ${used.join(', ')} set under NODE_ENV=production and ignored (test-only settings). Unset on a real site.`,
  );
}
