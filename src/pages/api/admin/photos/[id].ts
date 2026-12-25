import type { APIRoute } from 'astro';
import fs from 'node:fs';
import { getDraft, getPhoto, uploadFile } from '../../../../lib/drafts';
import { loadDraftItem } from '../../../../lib/draft-access';
import { can } from '../../../../lib/permissions';
import { IMAGE_TYPES } from '../../../../lib/image-formats.mjs';
import { ownPhotoPath } from '../../../../lib/admin-photo';
import { resolveStudioPhoto, photoPathFromSrc } from '../../../../lib/studio-photo';
import { archivePhotoVisible, mediaPhotoVisible } from '../../../../lib/photo-visibility';
import { siteUrl } from '../../../../lib/draft-http';

export const prerender = false;

// A draft's photo for signed-in editors (the middleware guards /api/admin/*): the upload kept outside public/, or the
// published copy a reopened story points at, which the public address no longer opens once the story is unpublished.
// Only the photos of a draft you may open; anything else is the same 404.
export const GET: APIRoute = ({ params, locals }) => {
  const notFound = () => new Response('Not found', { status: 404, headers: { 'Cache-Control': 'no-store' } });
  const id = /^\d{1,12}$/.test(params.id ?? '') ? Number(params.id) : null;
  const photo = id === null ? null : getPhoto(id);
  if (!photo || !can(locals.user, 'draft.view', loadDraftItem(photo.draftId))) return notFound();
  const file = photo.path ? uploadFile(photo.path) : publishedFile(photo.draftId, photo.url ?? '');
  const ext = photo.path ? photo.ext : file?.slice(file.lastIndexOf('.') + 1).toLowerCase().replace('jpeg', 'jpg');
  const type = ext ? (IMAGE_TYPES as Readonly<Record<string, string>>)[ext] : undefined;
  if (!type || !file) return notFound();
  let bytes: Buffer;
  try {
    bytes = fs.readFileSync(file);
  } catch {
    return notFound();
  }
  return new Response(new Uint8Array(bytes), {
    headers: {
      'Content-Type': type,
      'Content-Length': String(bytes.length),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Content-Disposition': 'inline',
    },
  });
};

/** The file behind a site photo address: of the draft's own story, or one the public may see anyway. */
function publishedFile(draftId: number, url: string): string | null {
  const path = ownPhotoPath(url);
  if (!path) return null;
  const origin = new URL(siteUrl()).origin;
  const at = photoPathFromSrc(path, origin);
  if (!at) return null;
  if (at.slug !== getDraft(draftId)?.slug && !(at.kind === 'media' ? mediaPhotoVisible : archivePhotoVisible)(at.slug, at.file)) return null;
  return resolveStudioPhoto(path, origin)?.file ?? null;
}
