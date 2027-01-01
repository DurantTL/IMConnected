// Issue #283: motion choices and optional interactive parts, against real servers on throwaway DATA_DIRs with synthetic
// data only. Run `npm run build` first. Needs Playwright (PLAYWRIGHT_ROOT, CHROMIUM_PATH).
//   ONLY=rules,motion runs only those groups (default all); each ends within a few minutes.
//   BASE_ROOT  a built checkout of the previous release, for unchanged pages and rollback. PORT (default 29300, uses +1).
import fs from 'node:fs';
import * as fx from './motion-parts-fixture.mjs';

const { want, scratch, stopAll, closeData } = fx;
const GROUPS = ['rules', 'motion', 'data', 'parts', 'review'];
let browser;
try {
  if (want('motion') || GROUPS.some((g) => g !== 'rules' && want(g))) browser = await fx.chromium();
  for (const group of GROUPS) if (want(group) && (browser || group === 'rules')) await (await import(`./motion-parts/${group}.mjs`)).default(browser);
  console.log(`\n${fx.total()} checks passed${fx.failed.length ? `, ${fx.failed.length} FAILED: ${fx.failed.join('; ')}` : ''}.`);
  if (fx.failed.length) process.exitCode = 1;
} catch (e) {
  console.error(e);
  console.error(fx.logs.slice(-30).join(''));
  process.exitCode = 1;
} finally {
  await browser?.close();
  await stopAll();
  closeData();
  fs.rmSync(scratch, { recursive: true, force: true });
}
