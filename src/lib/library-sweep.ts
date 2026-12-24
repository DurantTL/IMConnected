// Library files a crash left behind (issue #183). A file in DATA_DIR/uploads/library that no upload row points at would stay in
// every backup, so it is deleted, but only when it is certainly ours and certainly unused: a regular file named by a hash (or
// a half-written .tmp of one), in that folder, at least an hour old. The list of used files is read before anything is
// deleted, under the write lock an upload takes; if it cannot be read, nothing is deleted. Links are never followed.
import fs from 'node:fs';
import path from 'node:path';
import { getDb } from './db';
import { dataDir } from './db/db-core.mjs';

export const LIBRARY_ORPHAN_AGE_MS = 60 * 60 * 1000;
const FILE = /^[0-9a-f]{64}\.(jpg|png|webp|avif)$/;
const TEMP = /^[0-9a-f]{64}\.(jpg|png|webp|avif)\.[0-9a-f]{12}\.tmp$/;

/** Never throws; returns how many files were deleted. */
export function sweepLibrary(now = Date.now()): number {
  let removed = 0;
  try {
    const dir = path.join(dataDir(), 'uploads', 'library');
    if (!fs.existsSync(dir) || !fs.lstatSync(dir).isDirectory()) return 0;
    const db = getDb();
    db.exec('BEGIN IMMEDIATE');
    try {
      const used = new Set((db.prepare('SELECT sha256, ext FROM library_photos WHERE uploaded = 1').all() as { sha256: string; ext: string }[]).map((r) => `${r.sha256}.${r.ext}`));
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isFile() || !(TEMP.test(entry.name) || (FILE.test(entry.name) && !used.has(entry.name)))) continue;
        const full = path.join(dir, entry.name);
        if (now - fs.lstatSync(full).mtimeMs < LIBRARY_ORPHAN_AGE_MS) continue;
        fs.rmSync(full, { force: true });
        removed++;
      }
    } finally {
      db.exec('COMMIT');
    }
  } catch (err) {
    console.error('[media] could not clean up unused library files:', err instanceof Error ? err.message : err);
  }
  return removed;
}
