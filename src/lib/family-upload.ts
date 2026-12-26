// The one photo of a notice added or edited in the dashboard (issue #270), through the same intake as every photo.
import { sniffImage } from './submission';
import { intakeImage } from './photo-identity';
import { LIMITS } from './limits';
import type { Photo } from './family-notices';

export async function readPhoto(form: FormData, alt: string): Promise<{ ok: true; photo: Photo | null } | { ok: false; error: string }> {
  const file = form.get('photo');
  if (!(file instanceof File) || file.size === 0) return { ok: true, photo: null };
  if (file.size > LIMITS.maxPhotoMB * 1024 * 1024) return { ok: false, error: `The photo is larger than ${LIMITS.maxPhotoMB} MB.` };
  if (!alt.trim()) return { ok: false, error: 'Describe the photo, for people who can’t see it.' };
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!sniffImage(bytes)) return { ok: false, error: 'That file isn’t a JPG, PNG, WebP or AVIF image.' };
  const clean = intakeImage(bytes);
  return clean.ok ? { ok: true, photo: { bytes: clean.bytes, ext: clean.ext } } : { ok: false, error: 'The hidden information could not be removed from that photo. Save a new copy of it and try that.' };
}
