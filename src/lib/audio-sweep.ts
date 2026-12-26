// Recordings nothing mentions (issue #257): uploaded and never put in a module, or taken out of it long ago. A file is kept
// while any draft, saved revision or story mentions it, and for a day after it was uploaded. Half-written files go after
// an hour. The mentions are read under the write lock an upload takes; if they can't be read, nothing is deleted.
import fs from 'node:fs';
import path from 'node:path';
import { getDb } from './db';
import { audioDir, audioKeysIn } from './audio-files';
import { AUDIO_KEY } from './story-blocks';

export const AUDIO_ORPHAN_AGE_MS = 24 * 3600_000;

/** Never throws; returns how many files were deleted. */
export function sweepAudio(now = Date.now()): number {
  let removed = 0;
  try {
    const dir = audioDir();
    if (!fs.existsSync(dir) || !fs.lstatSync(dir).isDirectory()) return 0;
    const db = getDb();
    db.exec('BEGIN IMMEDIATE');
    try {
      const used = new Set<string>();
      for (const sql of ['SELECT story_blocks AS t FROM drafts', 'SELECT payload AS t FROM draft_revisions', 'SELECT story_blocks AS t FROM stories']) {
        for (const r of db.prepare(sql).iterate() as Iterable<{ t: string }>) for (const k of audioKeysIn(r.t)) used.add(k);
      }
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const temp = /^\.[0-9a-f]{24}\.tmp$/.test(entry.name);
        if (!entry.isFile() || !(temp || (AUDIO_KEY.test(entry.name) && !used.has(entry.name)))) continue;
        const full = path.join(dir, entry.name);
        if (now - fs.lstatSync(full).mtimeMs < (temp ? 3600_000 : AUDIO_ORPHAN_AGE_MS)) continue;
        fs.rmSync(full, { force: true });
        db.prepare('DELETE FROM draft_audio WHERE file = ?').run(entry.name);
        removed++;
      }
    } finally {
      db.exec('COMMIT');
    }
  } catch (err) {
    console.error('[audio] could not clean up unused recordings:', err instanceof Error ? err.message : err);
  }
  return removed;
}
