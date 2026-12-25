// "Is this the same picture?" now that photos are stored without their hidden information (photo-clean.mjs). A file
// stored before that keeps its old bytes, name and hash; what readers get, and what any new copy holds, is the cleaned
// form under another hash. The two are one picture.
//
// Which old hash goes with which cleaned one is learnt once per stored file, in the background (photo-twins-start.ts),
// and kept in app_state as 'photo_twin:<hash of the stored file>' = <hash of its cleaned form> (the same hash when there
// was nothing to remove, '' when the file was read and cannot be cleaned; a missing file is tried again). So lists and requests never hash a file, and
// what was learnt outlives the file.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { getDb } from './db';
import { dataDir } from './db/db-core.mjs';
import { resolveMediaFile } from './media';
import { cleanImage } from './photo-clean.mjs';

const KEY = 'photo_twin:';
/** Every key that starts with KEY (';' is the character after ':'). */
const RANGE = "key >= 'photo_twin:' AND key < 'photo_twin;'";
const hashOf = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

const learnt = (sha: string): string | undefined => (getDb().prepare('SELECT value FROM app_state WHERE key = ?').get(KEY + sha) as { value: string } | undefined)?.value;
function learn(sha: string, clean: string): void {
  getDb().prepare('INSERT INTO app_state (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at').run(KEY + sha, clean, Date.now());
}

/** The hash a picture is known by: of its cleaned form. */
export const canonicalSha = (sha: string): string => learnt(sha) || sha;

/** Every hash the same picture is stored under, the canonical one first. */
export function twinsOf(sha: string): string[] {
  const clean = canonicalSha(sha);
  const others = getDb().prepare(`SELECT substr(key, ${KEY.length + 1}) AS sha FROM app_state WHERE ${RANGE} AND value = ?`).all(clean) as { sha: string }[];
  return [...new Set([clean, ...others.map((o) => o.sha), sha])];
}

/** Has an editor stopped offering this picture (photo library, hidden), under any hash it is stored by? */
export function isHiddenPicture(...shas: string[]): boolean {
  const all = [...new Set(shas.flatMap(twinsOf))];
  return !!getDb().prepare(`SELECT 1 FROM library_photos WHERE hidden = 1 AND sha256 IN (${all.map(() => '?').join()}) LIMIT 1`).get(...all);
}

/** A stored file that has this hash: the library's own, else one a story holds. */
function storedFile(sha: string): string | null {
  const db = getDb();
  const lib = db.prepare('SELECT ext FROM library_photos WHERE sha256 = ? AND uploaded = 1').get(sha) as { ext: string } | undefined;
  if (lib && /^(jpg|png|webp|avif)$/.test(lib.ext)) {
    const file = path.join(dataDir(), 'uploads', 'library', `${sha}.${lib.ext}`);
    if (fs.existsSync(file)) return file;
  }
  for (const row of db.prepare('SELECT path FROM story_photos WHERE sha256 = ? AND path IS NOT NULL').all(sha) as { path: string }[]) {
    const found = resolveMediaFile(row.path);
    if (found) return found.file;
  }
  return null;
}

/**
 * Learn one stored picture. Used by the background pass, and by the actions that must not miss a twin: a photo arriving
 * whose older copy the library knows, stopping offering a picture, and deleting a library file. A file that is not there
 * (or cannot be read just now) is left unlearnt and tried again; '' is kept only for a file that was read and cannot be
 * cleaned.
 */
export function learnTwin(sha: string, bytes?: Uint8Array): void {
  if (learnt(sha) !== undefined) return;
  let data = bytes;
  if (!data) {
    const file = storedFile(sha);
    try { data = file ? fs.readFileSync(file) : undefined; } catch { data = undefined; }
  }
  if (!data) return;
  const clean = cleanImage(data);
  learn(sha, clean.ok ? hashOf(clean.bytes) : '');
}

/**
 * A photo arrives and cleaning changed it. If the library knows the file as it was sent (an older upload, or one it has
 * stopped offering, even with the file since deleted), note that the two are one picture before the sent bytes are gone.
 */
export function noteSent(sent: Uint8Array): void {
  try {
    const sha = hashOf(sent);
    if (getDb().prepare('SELECT 1 FROM library_photos WHERE sha256 = ?').get(sha)) learnTwin(sha, sent);
  } catch (err) {
    console.error('[photos] could not match an older photo:', err instanceof Error ? err.message.slice(0, 200) : 'unknown error');
  }
}

/** cleanImage() for a photo coming in from a person or a program: the same result, and noteSent() when it changed. */
export function intakeImage(bytes: Uint8Array): ReturnType<typeof cleanImage> {
  const result = cleanImage(bytes);
  if (result.ok && result.changed) noteSent(bytes);
  return result;
}

const PENDING = `SELECT sha FROM (
  SELECT sha256 AS sha FROM story_photos WHERE sha256 IS NOT NULL AND path IS NOT NULL
  UNION SELECT sha256 FROM library_photos WHERE uploaded = 1
) WHERE NOT EXISTS (SELECT 1 FROM app_state a WHERE a.key = '${KEY}' || sha)`;

let running: Promise<void> | null = null;
let complete = false;

/** Has every picture stored before this server started been looked at? Until then a twin may still be unknown. */
export const twinsComplete = (): boolean => complete;

async function learnAll(): Promise<void> {
  try {
    for (const { sha } of getDb().prepare(PENDING).all() as { sha: string }[]) {
      const file = storedFile(sha);
      if (!file) continue;
      let data: Buffer;
      try { data = await fs.promises.readFile(file); } catch { continue; }
      const clean = cleanImage(data);
      learn(sha, clean.ok ? hashOf(clean.bytes) : '');
      await new Promise((resolve) => setImmediate(resolve)); // requests are served between files
    }
    complete = true;
  } catch (err) {
    console.error('[photos] could not finish matching older photos:', err instanceof Error ? err.message.slice(0, 200) : 'unknown error');
  }
}

/** Learn every stored picture not learnt yet. One run at a time; never throws. */
export function learnTwins(): Promise<void> {
  running ??= learnAll().finally(() => { running = null; });
  return running;
}

/** Start the first run now if it has not finished, and wait for it, but not for long. */
export async function waitForTwins(ms = Number(process.env.PHOTO_TWINS_WAIT_MS ?? 5000)): Promise<boolean> {
  if (complete) return true;
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([learnTwins(), new Promise<void>((resolve) => { timer = setTimeout(resolve, ms); })]);
  clearTimeout(timer);
  return complete;
}
