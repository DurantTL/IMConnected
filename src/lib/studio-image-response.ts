import fs from 'node:fs';
import { LIMITS } from './limits';
import { sniffImage, IMAGE_TYPES, IMAGE_HEADER_BYTES } from './image-formats.mjs';
import { studioCors, studioJson } from './studio-api';
import { openCleanPhoto } from './clean-send';

/** No paths in errors; no symlink following; bounded, sniffed image bytes, hidden information removed. */
export async function studioImageResponse(request: Request, file: string): Promise<Response> {
  const missing = () => studioJson(request, 404, { ok: false, error: 'Photo not found.' });
  let fh: fs.promises.FileHandle;
  try { fh = await fs.promises.open(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0)); }
  catch { return missing(); }
  try {
    const st = await fh.stat();
    if (!st.isFile() || st.size > LIMITS.maxPhotoMB * 1024 * 1024 || st.size < 12) { await fh.close(); return missing(); }
    const head = Buffer.alloc(IMAGE_HEADER_BYTES), { bytesRead } = await fh.read(head, 0, head.length, 0);
    const ext = sniffImage(new Uint8Array(head.subarray(0, bytesRead)));
    if (!ext) { await fh.close(); return missing(); }
    await fh.close();
    // Sent without hidden information, like every photo that leaves the dashboard.
    const photo = await openCleanPhoto(file);
    if (!photo || photo === 'withheld') return missing();
    return new Response(photo.stream(), {
      headers: { 'Content-Type': IMAGE_TYPES[ext],
        'Content-Length': String(photo.size), 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...studioCors(request) },
    });
  } catch { await fh.close().catch(() => {}); return missing(); }
}
