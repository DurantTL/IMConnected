// A private copy of the built site for a test server. `npm run build` empties dist/ and writes new file names, so a build
// in this checkout while a suite runs made the running server answer 404 for its stylesheets (unstyled pages: sideways
// scroll, tiny buttons) and fail to load pages it had not opened yet. A server started from a copy is not affected.
// The copy sits under node_modules/ so the server still finds its packages. It is removed when the test process exits.
import fs from 'node:fs';
import path from 'node:path';

export function distSnapshot(root = process.cwd()) {
  const cache = path.join(root, 'node_modules', '.cache');
  fs.mkdirSync(cache, { recursive: true });
  const dir = fs.mkdtempSync(path.join(cache, 'imc-dist-'));
  fs.cpSync(path.join(root, 'dist'), dir, { recursive: true });
  process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, 'server', 'entry.mjs');
}
