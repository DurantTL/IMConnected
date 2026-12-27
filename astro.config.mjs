// @ts-check
import { defineConfig } from 'astro/config';
import node from '@astrojs/node';
import { fileURLToPath } from 'node:url';

// Nightly backups must start when the server starts, not on the first request that needs the database. The Node
// adapter's server entry is the one module the standalone server always loads, so this plugin adds an import of
// src/lib/backup-start.ts to it (that module only sets an unref'd timer, and only when Google Drive is configured). The same plugin adds
// src/lib/schedule-start.ts, which starts the scheduled-publish timer (issue #124).
const backupStart = fileURLToPath(new URL('./src/lib/backup-start.ts', import.meta.url));
const scheduleStart = fileURLToPath(new URL('./src/lib/schedule-start.ts', import.meta.url));
const oauthStart = fileURLToPath(new URL('./src/lib/auth/oauth-start.ts', import.meta.url)); // warns when test-only OAuth overrides are set in production
const mailStart = fileURLToPath(new URL('./src/lib/mail/mail-start.ts', import.meta.url)); // warns when test-only email settings are set in production
const newsletterTestStart = fileURLToPath(new URL('./src/lib/newsletter-services/test-start.ts', import.meta.url)); // warns when test-only newsletter addresses are set in production
const socialStart = fileURLToPath(new URL('./src/lib/social-send-start-entry.ts', import.meta.url)); // posts to Facebook and Instagram at the set time (issue #284)
const noticeStart = fileURLToPath(new URL('./src/lib/notice-start.ts', import.meta.url)); // daily summaries and quiet hours (issue #249)
const audienceStart = fileURLToPath(new URL('./src/lib/audience-start.ts', import.meta.url)); // notes the days visitor numbers were being counted (issue #279)
const photoTwinsStart = fileURLToPath(new URL('./src/lib/photo-twins-start.ts', import.meta.url));
// Color themes (issue #196): the adapter sends the prerendered pages straight from disk (and reads the 404 page from
// there), so the saved theme is added at those two places. The build fails if the adapter no longer looks as expected.
const themeStatic = fileURLToPath(new URL('./src/lib/theme-static.ts', import.meta.url));
// The same hook also answers the older /images/stories/ files (src/lib/photo-static.ts): the build's static files would
// otherwise be sent with their hidden information, and for unpublished stories too.
const photoStatic = fileURLToPath(new URL('./src/lib/photo-static.ts', import.meta.url));
// Forwarding old addresses (issue #263): around the answer the app has made, so only a "not found" is ever looked up.
const redirectServe = fileURLToPath(new URL('./src/lib/redirect-serve.ts', import.meta.url));
const slowUploads = fileURLToPath(new URL('./src/lib/slow-uploads.ts', import.meta.url)); // recordings on a slow line (issue #257)
const patch = (/** @type {string} */ code, /** @type {string} */ find, /** @type {string} */ put) => {
  // Exactly once: patching the first of two would leave the real call alone without a word.
  const found = code.split(find).length - 1;
  if (found !== 1) throw new Error(`theme-static: the Node adapter contains "${find}" ${found} times instead of once`);
  return code.replace(find, put);
};
// Which of the two files were found and patched, per build environment. A renamed file would otherwise build silently.
const ADAPTER_FILES = ['standalone.js', 'serve-app.js'];
const patchedFiles = /** @type {Map<string, Set<string>>} */ (new Map());
const patched = (/** @type {string} */ env) => patchedFiles.get(env) ?? patchedFiles.set(env, new Set()).get(env);
const themeStaticPlugin = {
  name: 'theme-static',
  generateBundle(/** @type {any} */ _options, /** @type {Record<string, any>} */ bundle) {
    const env = /** @type {any} */ (this).environment.name;
    // The server build, and any bundle that holds part of the adapter's server.
    const serves = env === 'ssr' || Object.values(bundle).some((c) => c.moduleIds?.some((/** @type {string} */ m) => /@astrojs[\\/]node[\\/]dist[\\/](server|standalone|serve-app|serve-static)\.js$/.test(m.split('?')[0])));
    const missing = serves ? ADAPTER_FILES.filter((f) => !patched(env)?.has(f)) : [];
    if (missing.length) /** @type {any} */ (this).error(`theme-static: the Node adapter's ${missing.join(' and ')} was not patched in the ${env} build, so prerendered pages would ignore the color theme. Update the patterns in astro.config.mjs.`);
  },
  enforce: /** @type {const} */ ('post'),
  transform(/** @type {string} */ code, /** @type {string} */ id) {
    const file = id.split('?')[0];
    const done = (/** @type {string} */ name) => patched(/** @type {any} */ (this).environment.name)?.add(name);
    if (/@astrojs[\\/]node[\\/]dist[\\/]standalone\.js$/.test(file)) {
      const slow = patch(patch(code, 'enableDestroy(httpServer);', 'enableDestroy(allowSlowUploads(httpServer));'), 'staticHandler(req, res, () => appHandler(req, res));', 'if (!storyPhotoStatic(req, res, resolveClientDir(options), () => appHandler(req, res)) && !themedStatic(req, res, resolveClientDir(options))) staticHandler(req, res, () => appHandler(req, res));');
      done('standalone.js');
      return { code: `import { allowSlowUploads } from ${JSON.stringify(slowUploads)};\nimport { storyPhotoStatic } from ${JSON.stringify(photoStatic)};\nimport { themedStatic } from ${JSON.stringify(themeStatic)};\nimport { resolveClientDir } from "./shared.js";\n${slow}`, map: null };
    }
    if (/@astrojs[\\/]node[\\/]dist[\\/]serve-app\.js$/.test(file)) {
      const out = patch(code, 'const webStream = Readable.toWeb(stream);', 'const themed = themedHtmlFile(fullPath);\n\t\t\tconst webStream = themed ?? Readable.toWeb(stream);\n\t\t\tif (themed !== null) stream.destroy();');
      done('serve-app.js');
      // Both places the app's answer is written (a matched route and no route at all).
      const answer = 'await writeResponse(response, res);';
      const found = out.split(answer).length - 1;
      if (found !== 2) throw new Error(`theme-static: the Node adapter contains "${answer}" ${found} times instead of twice`);
      return { code: `import { themedHtmlFile } from ${JSON.stringify(themeStatic)};\nimport { forwardMissing } from ${JSON.stringify(redirectServe)};\n${out.replaceAll(answer, 'await writeResponse(forwardMissing(req, response), res);')}`, map: null };
    }
  },
};
const backupStartPlugin = {
  name: 'backup-start',
  enforce: /** @type {const} */ ('post'),
  transform(/** @type {string} */ code, /** @type {string} */ id) {
    if (/@astrojs[\\/]node[\\/]dist[\\/]server\.js$/.test(id.split('?')[0])) return { code: `${code}\nimport ${JSON.stringify(backupStart)};\nimport ${JSON.stringify(scheduleStart)};\nimport ${JSON.stringify(oauthStart)};\nimport ${JSON.stringify(mailStart)};\nimport ${JSON.stringify(newsletterTestStart)};\nimport ${JSON.stringify(photoTwinsStart)};\nimport ${JSON.stringify(noticeStart)};\nimport ${JSON.stringify(audienceStart)};\nimport ${JSON.stringify(socialStart)};\n`, map: null };
  },
};

// Most pages are prerendered to static HTML at build time. The server-rendered ones opt out with `prerender = false`:
// the story, section, area and home pages and the feeds (epic #25), /api/*, /media/*, /admin* and /api/admin/*.
export default defineConfig({
  site: process.env.SITE_URL || 'https://stories.imadventist.org',
  output: 'static',
  adapter: node({ mode: 'standalone' }),
  trailingSlash: 'ignore',
  vite: { plugins: [backupStartPlugin, themeStaticPlugin] },
  security: {
    // /api/submit does its own Origin check against SITE_URL (and /api/publish uses a bearer token + PUBLISH_ORIGINS) so it works behind
    // a reverse proxy (where the internal request URL is http://, not https://).
    checkOrigin: false,
  },
});
