// How the test suites find Playwright, which is not a dependency of the site (issue #336).
// PLAYWRIGHT_ROOT is a folder whose node_modules has it, and only that folder is tried when it is set.
// Without Playwright a suite leaves its browser checks out and says so. REQUIRE_BROWSER=1 makes that a failure,
// for a run that is meant to include them.
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function findPlaywright(what = 'browser checks') {
  const roots = process.env.PLAYWRIGHT_ROOT ? [process.env.PLAYWRIGHT_ROOT] : ['/opt/node-tools', ROOT, '/opt/node22/lib'];
  for (const root of roots) {
    try { return createRequire(path.join(path.resolve(root), 'package.json'))('playwright'); } catch { /* try the next */ }
  }
  if (process.env.REQUIRE_BROWSER === '1') throw new Error('Playwright was not found, and REQUIRE_BROWSER=1. Set PLAYWRIGHT_ROOT.');
  console.log(`SKIP  ${what} (Playwright not found: set PLAYWRIGHT_ROOT)`);
  return null;
}
