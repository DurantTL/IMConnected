// The photo of a public profile (issue #184; #185 reuses it with another folder): DATA_DIR/uploads/<folder>/<sha256>.<ext>.
// Under uploads/ and not media/, so /media/* can never serve it: only a route that first checks the profile is public does.
// Both folders are in the nightly archive. Same checks as a draft photo (size, file signature) plus the photo library's
// pixel limits. Hidden information (location and the like) is removed before the bytes are stored (photo-clean.mjs).
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { dataDir } from './db/db-core.mjs';
import { cleanImage, mustClean, UNCLEAN_MESSAGE } from './photo-clean.mjs';
import { imageSize, imageSizeOfBytes, type ImageSize } from './image-size';
import { LIMITS } from './limits';
import { openCleanPhoto } from './clean-send';
import { LIBRARY_MAX_PIXELS, LIBRARY_MAX_SIDE } from './media-library';

/** `authors/waiting` holds photos not yet approved (issue #219): a subfolder, so an older image's cleanup never touches them. */
export type ProfilePhotoFolder = 'authors' | 'authors/waiting';
export interface PhotoUpload { bytes: Uint8Array; ext: string }

const FILE = /^[0-9a-f]{64}\.(jpg|png|webp|avif)$/;
const TEMP = /^[0-9a-f]{64}\.(jpg|png|webp|avif)\.[0-9a-f]{12}\.tmp$/;
const TYPES: Record<string, string> = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', avif: 'image/avif' };
/** A replaced or removed file stays this long, so a running backup can still copy it. No address serves it meanwhile. */
export const PHOTO_GRACE_MS = 60 * 60 * 1000;

const folderPath = (folder: ProfilePhotoFolder) => path.join(dataDir(), 'uploads', folder);

/** An uploaded photo, or why it is refused. */
export async function checkProfilePhoto(file: File): Promise<PhotoUpload | string> {
  if (file.size > LIMITS.maxPhotoMB * 1024 * 1024) return `The photo is larger than ${LIMITS.maxPhotoMB} MB.`;
  const bytes = new Uint8Array(await file.arrayBuffer());
  const clean = cleanImage(bytes);
  if (!clean.ok) return clean.reason === 'type' ? 'The photo must be a JPG, PNG, WebP or AVIF image.' : UNCLEAN_MESSAGE;
  const size = imageSizeOfBytes(Buffer.from(clean.bytes));
  if (size && (size.width > LIBRARY_MAX_SIDE || size.height > LIBRARY_MAX_SIDE || size.width * size.height > LIBRARY_MAX_PIXELS)) return 'That picture is too large to use: up to 30,000 pixels on a side and 400 megapixels.';
  return { bytes: clean.bytes, ext: clean.ext };
}

/** Restart a released file's grace period (its age is counted from the modification time). */
export function releaseProfilePhoto(folder: ProfilePhotoFolder, file: string): void {
  if (!FILE.test(file)) return;
  try {
    const now = new Date();
    fs.utimesSync(path.join(folderPath(folder), file), now, now);
  } catch { /* already gone */ }
}

/** The file name an upload would be stored under, without storing it: the hash of the cleaned bytes, as writeProfilePhoto() stores them. */
export const profilePhotoName = (up: PhotoUpload): string => `${createHash('sha256').update(mustClean(up.bytes)).digest('hex')}.${up.ext}`;

/** Store the bytes under their hash; returns the file name. */
export function writeProfilePhoto(folder: ProfilePhotoFolder, up: PhotoUpload): string {
  const bytes = mustClean(up.bytes);
  const file = profilePhotoName({ bytes, ext: up.ext });
  const full = path.join(folderPath(folder), file);
  if (fs.existsSync(full)) { releaseProfilePhoto(folder, file); return file; }
  fs.mkdirSync(path.dirname(full), { recursive: true, mode: 0o700 });
  const temp = `${full}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(temp, bytes, { mode: 0o600 });
    fs.renameSync(temp, full);
  } finally {
    fs.rmSync(temp, { force: true });
  }
  return file;
}

/** The stored photo as an upload again (to move a waiting one into place), or null when it is not there. */
export function readProfilePhoto(folder: ProfilePhotoFolder, file: string): PhotoUpload | null {
  if (!hasProfilePhoto(folder, file)) return null;
  return { bytes: fs.readFileSync(path.join(folderPath(folder), file)), ext: file.slice(file.lastIndexOf('.') + 1) };
}

/** Is the file really there? A page leaves the picture out rather than show a broken one. */
export function hasProfilePhoto(folder: ProfilePhotoFolder, file: string): boolean {
  try { return FILE.test(file) && fs.lstatSync(path.join(folderPath(folder), file)).isFile(); } catch { return false; }
}

/** The pixel size, for width and height attributes, or null. */
export const profilePhotoSize = (folder: ProfilePhotoFolder, file: string): ImageSize | null => (FILE.test(file) ? imageSize(path.join(folderPath(folder), file)) : null);

/** The file as a response (the caller has already decided the reader may see it), or null when it is not there. */
export async function profilePhotoResponse(folder: ProfilePhotoFolder, file: string, cacheControl: string, head = false): Promise<Response | null> {
  if (!FILE.test(file)) return null;
  const full = path.join(folderPath(folder), file);
  // Sent without hidden information (clean-send.ts): a photo stored before cleaning came in still has it on disk.
  const photo = await openCleanPhoto(full);
  if (!photo || photo === 'withheld') return null;
  if (head) await photo.close();
  return new Response(head ? null : photo.stream(), {
    status: 200,
    headers: { 'Content-Type': TYPES[file.slice(file.lastIndexOf('.') + 1)], 'Content-Length': String(photo.size), 'Cache-Control': cacheControl, 'X-Content-Type-Options': 'nosniff' },
  });
}

/**
 * Delete files of this folder that nothing uses and that are older than the grace period. Only regular files named by a
 * content hash (or a half-written one); links are never followed. `used` is read first: if it throws, nothing is deleted.
 */
export function sweepProfilePhotos(folder: ProfilePhotoFolder, used: () => Set<string>, now = Date.now()): number {
  let removed = 0;
  try {
    const dir = folderPath(folder);
    if (!fs.existsSync(dir) || !fs.lstatSync(dir).isDirectory()) return 0;
    const keep = used();
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile() || !(TEMP.test(entry.name) || (FILE.test(entry.name) && !keep.has(entry.name)))) continue;
      const full = path.join(dir, entry.name);
      if (now - fs.lstatSync(full).mtimeMs < PHOTO_GRACE_MS) continue;
      fs.rmSync(full, { force: true });
      removed++;
    }
  } catch (err) {
    console.error('[profiles] could not clean up old photos:', err instanceof Error ? err.message : err);
  }
  return removed;
}
