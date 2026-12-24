import type { APIRoute } from 'astro';
import fs from 'node:fs';
import { getPhoto, uploadFile } from '../../../../lib/drafts';
import { loadDraftItem } from '../../../../lib/draft-access';
import { can } from '../../../../lib/permissions';
import { IMAGE_TYPES } from '../../../../lib/image-formats.mjs';

export const prerender = false;

// Uploaded draft photos live outside public/ and are served only here, to signed-in editors (the
// middleware guards /api/admin/*). The type comes from the sniffed extension chosen at upload.
export const GET: APIRoute = ({ params, locals }) => {
  const notFound = () => new Response('Not found', { status: 404, headers: { 'Cache-Control': 'no-store' } });
  const id = /^\d{1,12}$/.test(params.id ?? '') ? Number(params.id) : null;
  const photo = id === null ? null : getPhoto(id);
  const type = photo?.ext ? (IMAGE_TYPES as Readonly<Record<string, string>>)[photo.ext] : undefined;
  const file = photo?.path ? uploadFile(photo.path) : null;
  if (!photo || !type || !file) return notFound();
  if (!can(locals.user, 'draft.view', loadDraftItem(photo.draftId))) return notFound(); // only the photos of a draft you may open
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
