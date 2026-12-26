// Sending a recording (issue #257): from the open file, never loaded whole, with byte ranges so a player can seek.
// One range only (several are answered with the whole file, as the standard allows).
import fs from 'node:fs/promises';
import { etagMatches } from './clean-send';

/** The wanted bytes [start, end], 'all' for the whole file, or 'none' when the range can't be satisfied (416). */
export function parseRange(header: string | null, size: number): [number, number] | 'all' | 'none' {
  const m = /^bytes=(\d{0,15})-(\d{0,15})$/.exec(header?.trim() ?? '');
  if (!m || (!m[1] && !m[2])) return 'all';
  if (!m[1]) { const n = Number(m[2]); return n && size ? [Math.max(0, size - n), size - 1] : 'none'; }
  const start = Number(m[1]), end = m[2] ? Number(m[2]) : size - 1;
  if (m[2] && end < start) return 'all';
  return start >= size ? 'none' : [start, Math.min(end, size - 1)];
}

/** Null when the file is gone. `headers` must carry Content-Type, Cache-Control and ETag. */
export async function sendAudio(file: string, request: Request, headers: Record<string, string>): Promise<Response | null> {
  const all = { ...headers, 'Accept-Ranges': 'bytes', 'X-Content-Type-Options': 'nosniff' } as Record<string, string>;
  if (etagMatches(request.headers.get('if-none-match'), headers.ETag)) {
    const { 'Content-Type': _type, ...rest } = all;
    return new Response(null, { status: 304, headers: rest });
  }
  let handle: fs.FileHandle;
  try { handle = await fs.open(file, 'r'); } catch { return null; }
  const size = (await handle.stat()).size;
  const head = request.method === 'HEAD';
  // A range asked for against another version of the file is answered with the whole new one.
  const ifRange = request.headers.get('if-range');
  const range = head || (ifRange && ifRange !== headers.ETag) ? 'all' : parseRange(request.headers.get('range'), size);
  if (range === 'none') {
    await handle.close();
    return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}`, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' } });
  }
  const [start, end] = range === 'all' ? [0, size - 1] : range;
  all['Content-Length'] = String(end - start + 1);
  if (range !== 'all') all['Content-Range'] = `bytes ${start}-${end}/${size}`;
  if (head || end < start) {
    await handle.close();
    return new Response(null, { status: 200, headers: all });
  }
  let at = start;
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const buffer = new Uint8Array(Math.min(64 * 1024, end + 1 - at));
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, at);
        if (!bytesRead) throw new Error('short file');
        at += bytesRead;
        controller.enqueue(buffer.subarray(0, bytesRead));
        if (at > end) { await handle.close(); controller.close(); }
      } catch (err) {
        await handle.close().catch(() => {});
        controller.error(err);
      }
    },
    cancel: async () => { await handle.close().catch(() => {}); },
  });
  return new Response(body, { status: range === 'all' ? 200 : 206, headers: all });
}
