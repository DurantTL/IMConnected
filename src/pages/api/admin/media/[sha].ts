import type { APIContext, APIRoute } from 'astro';
import fs from 'node:fs';
import { Readable } from 'node:stream';
import { libraryFile } from '../../../../lib/media-library';
import { IMAGE_TYPES } from '../../../../lib/image-formats.mjs';
import { can } from '../../../../lib/permissions';

export const prerender = false;

// A library picture for a signed-in person (issue #183; the middleware guards /api/admin/*). Library uploads are only served
// here. Anything the library does not show (a draft's photo, an unpublished story's, a hidden one, an unknown or malformed
// id) is the same 404; a hidden one is shown to people who may manage the library. The file is streamed, not read or hashed.
const serve = async ({ params, locals }: APIContext, head: boolean): Promise<Response> => {
  const notFound = () => new Response('Not found', { status: 404, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
  const found = can(locals.user, 'media.use') ? libraryFile(params.sha ?? '', can(locals.user, 'media.manage')) : null;
  const type = found ? (IMAGE_TYPES as Readonly<Record<string, string>>)[found.ext] : undefined;
  if (!found || !type) return notFound();
  // Open first and stat the open handle, so a file removed meanwhile is a 404.
  let fh: fs.promises.FileHandle;
  try {
    fh = await fs.promises.open(found.file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  } catch {
    return notFound();
  }
  const stat = await fh.stat().catch(() => null);
  if (!stat?.isFile()) {
    await fh.close().catch(() => {});
    return notFound();
  }
  const headers = {
    'Content-Type': type,
    'Content-Length': String(stat.size),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'Content-Disposition': 'inline',
  };
  // A HEAD answer has no body to end the stream, so the file is closed here.
  if (head) {
    await fh.close().catch(() => {});
    return new Response(null, { headers });
  }
  return new Response(Readable.toWeb(fh.createReadStream()) as ReadableStream, { headers });
};

export const GET: APIRoute = (context) => serve(context, false);
export const HEAD: APIRoute = (context) => serve(context, true);
