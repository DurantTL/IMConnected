// Newsletter issue cover files (issue #194): DATA_DIR/media/issues/<number>/<sha256>.<ext>, served by /media/* and part of the
// nightly media archive. The same checks as a draft photo: the size limit and the file's signature, never its name or type.
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { getDb } from './db';
import { mediaDir } from './media';
import { cleanImage, mustClean, UNCLEAN_MESSAGE } from './photo-clean.mjs';
import { LIMITS } from './limits';

export interface CoverUpload { bytes: Uint8Array; ext: string }

export const coverUrl = (file: string): string => `/media/${file}`;

/** An uploaded cover, or why it is refused. */
export async function checkCover(file: File): Promise<CoverUpload | string> {
  if (file.size > LIMITS.maxPhotoMB * 1024 * 1024) return `The cover photo is larger than ${LIMITS.maxPhotoMB} MB.`;
  const bytes = new Uint8Array(await file.arrayBuffer());
  const clean = cleanImage(bytes);
  if (clean.ok) return { bytes: clean.bytes, ext: clean.ext };
  return clean.reason === 'type' ? 'The cover photo must be a JPG, PNG, WebP or AVIF image.' : UNCLEAN_MESSAGE;
}

/** A replaced or removed cover stays this long: cached pages still point at it, and a running backup may not have copied it. */
export const COVER_GRACE_MS = 60 * 60 * 1000;
const COVER_FILE = /^[0-9a-f]{64}\.(jpg|png|webp|avif)$/;

/** Restart a file's grace period: its age is counted from the file's modification time. */
export function releaseCover(file: string): void {
  try {
    const now = new Date();
    fs.utimesSync(path.join(mediaDir(), file), now, now);
  } catch { /* already gone */ }
}

/** Store the bytes under their hash. `created` is false when that exact file was already there. */
export function writeCover(number: number, up: CoverUpload): { file: string; created: boolean } {
  const bytes = mustClean(up.bytes);
  const file = `issues/${number}/${createHash('sha256').update(bytes).digest('hex')}.${up.ext}`;
  const full = path.join(mediaDir(), file);
  if (fs.existsSync(full)) { releaseCover(file); return { file, created: false }; }
  fs.mkdirSync(path.dirname(full), { recursive: true });
  // Written under another name first, so a crash never leaves half a file at the content address.
  const temp = `${full}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(temp, bytes);
    fs.renameSync(temp, full);
  } finally {
    fs.rmSync(temp, { force: true });
  }
  return { file, created: true };
}

/** Remove the file a failed save has just written, unless an issue points at it. Never throws: a leftover is swept later. */
export function removeUnusedCover(file: string): void {
  try {
    if (getDb().prepare('SELECT 1 FROM newsletter_issues WHERE cover_file = ?').get(file)) return;
    fs.rmSync(path.join(mediaDir(), file), { force: true });
  } catch (err) {
    console.error('[issues] could not remove an unused cover:', err instanceof Error ? err.message : err);
  }
}

/**
 * Delete cover files that no issue points at and that are older than the grace period (replaced, removed or left behind by
 * an older image). Only regular files named by a content hash in media/issues/<number>/; symlinks are never followed.
 * Runs after a save and with the daily cleanup. Never throws; returns how many were deleted.
 */
export function sweepCovers(now = Date.now()): number {
  let removed = 0;
  try {
    const root = path.join(mediaDir(), 'issues');
    if (!fs.existsSync(root) || !fs.lstatSync(root).isDirectory()) return 0;
    // If this read fails nothing is deleted.
    const used = new Set((getDb().prepare("SELECT cover_file FROM newsletter_issues WHERE cover_file <> ''").all() as { cover_file: string }[]).map((r) => r.cover_file));
    for (const dir of fs.readdirSync(root, { withFileTypes: true })) {
      if (!dir.isDirectory() || !/^\d{1,4}$/.test(dir.name)) continue;
      for (const entry of fs.readdirSync(path.join(root, dir.name), { withFileTypes: true })) {
        if (!entry.isFile() || !COVER_FILE.test(entry.name) || used.has(`issues/${dir.name}/${entry.name}`)) continue;
        const full = path.join(root, dir.name, entry.name);
        if (now - fs.lstatSync(full).mtimeMs < COVER_GRACE_MS) continue;
        fs.rmSync(full, { force: true });
        removed++;
      }
    }
  } catch (err) {
    console.error('[issues] could not clean up old covers:', err instanceof Error ? err.message : err);
  }
  return removed;
}
