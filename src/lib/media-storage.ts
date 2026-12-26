// The numbers of the Media storage screen (issue #258). Folders are never walked while a request waits for more than a
// moment: a walk runs in the background, one at a time, and its answer is kept for ten minutes.
import fs from 'node:fs/promises';
import path from 'node:path';
import { dataDir } from './db/db-core.mjs';

export const KINDS = ['photos', 'audio', 'video', 'documents', 'other'] as const;
export type Kind = (typeof KINDS)[number];
export interface Totals { at: number; published: Record<Kind, number>; uploads: Record<Kind, number> }

const kindOf = (name: string): Kind => /\.(?:jpe?g|png|webp|avif|gif)$/i.test(name) ? 'photos' : /\.(?:mp3|m4a)$/i.test(name) ? 'audio' : /\.(?:mp4|vtt)$/i.test(name) ? 'video' : /\.pdf$/i.test(name) ? 'documents' : 'other';
const KEEP_MS = Number(process.env.MEDIA_STORAGE_TTL_MS) || 10 * 60_000;

async function walk(dir: string, into: Record<Kind, number>): Promise<void> {
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) await walk(full, into); // links are neither, so never followed
    else if (entry.isFile()) into[kindOf(entry.name)] += await fs.lstat(full).then((s) => s.size, () => 0);
  }
}

let kept: Totals | null = null;
let counting: Promise<void> | null = null;

/** The last count, started again when it is old. Null while the first one is still running after a short wait. */
export async function storageTotals(wait = 1500): Promise<Totals | null> {
  if (!counting && (!kept || Date.now() - kept.at > KEEP_MS)) {
    const empty = () => ({ photos: 0, audio: 0, video: 0, documents: 0, other: 0 });
    const next: Totals = { at: Date.now(), published: empty(), uploads: empty() };
    counting = Promise.all([walk(path.join(dataDir(), 'media'), next.published), walk(path.join(dataDir(), 'uploads'), next.uploads)])
      .then(() => { kept = next; }, () => {}).finally(() => { counting = null; });
  }
  if (counting) await Promise.race([counting, new Promise((resolve) => setTimeout(resolve, wait).unref())]);
  return kept;
}
