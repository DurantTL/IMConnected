#!/usr/bin/env node
// Lists stored photos the site does not send: files it cannot clean that look as if they hold hidden information (location
// and the like), and files far larger than the site ever stores. Read-only: it opens files and prints their name and the
// reason, never anything from inside them. It changes nothing.
//
//   node scripts/list-withheld-photos.mjs                 (DATA_DIR/media and DATA_DIR/uploads)
//   docker compose exec imconnected node scripts/list-withheld-photos.mjs
//
// Exit code 0 when nothing is withheld, 1 when something is listed, 2 when a folder can't be read.
import fs from 'node:fs';
import path from 'node:path';
import { dataDir } from '../src/lib/db/db-core.mjs';
import { hasMetadataTraces, planClean } from '../src/lib/photo-clean.mjs';

/** The same limit as src/lib/clean-send.ts. */
const MAX_BYTES = 64 * 1024 * 1024;
const root = dataDir();
let checked = 0, listed = 0, unreadable = 0;

function visit(dir) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    if (err.code !== 'ENOENT') { unreadable++; console.error(`cannot read ${path.relative(root, dir)}: ${err.code}`); }
    return;
  }
  for (const entry of entries) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) { visit(file); continue; }
    if (!entry.isFile() || !/\.(jpe?g|png|webp|avif)$/i.test(entry.name)) continue;
    try {
      checked++;
      if (fs.statSync(file).size > MAX_BYTES) { listed++; console.log(`${path.relative(root, file)}\ttoo large to send`); continue; }
      const bytes = fs.readFileSync(file);
      const plan = planClean(bytes);
      if (!plan.ok && hasMetadataTraces(bytes)) {
        listed++;
        console.log(`${path.relative(root, file)}\tdamaged, and may hold hidden information`);
      }
    } catch (err) {
      unreadable++;
      console.error(`cannot read ${path.relative(root, file)}: ${err.code ?? 'error'}`);
    }
  }
}

for (const folder of ['media', 'uploads']) visit(path.join(root, folder));
console.error(`${checked} photos checked, ${listed} not sent.`);
process.exit(unreadable ? 2 : listed ? 1 : 0);
