// A multipart/form-data body with one large file in it (issue #257), read as it arrives: the file goes straight to disk and
// is cut off at its limit, small text fields are kept, and nothing holds the whole body. Linear in the size of the body.
import fs from 'node:fs/promises';
import path from 'node:path';

const HEADERS_MAX = 4096;
/** All text fields together. A full transcript (60,000 characters, up to 4 bytes each) fits. */
const FIELDS_MAX = 300 * 1024;
const PARTS_MAX = 20;

export type Streamed = { fields: Map<string, string>; bytes: number; filename: boolean };
export type StreamRefusal = 'too_big' | 'form_unreadable' | 'disk';
/** A body that sends nothing for this long is given up (the server's own limit on a whole request is much longer here). */
const IDLE_MS = 60_000;
const noRoom = (err: unknown) => ['ENOSPC', 'EDQUOT'].includes((err as NodeJS.ErrnoException)?.code ?? '');

export async function readWithin(reader: ReadableStreamDefaultReader<Uint8Array>, ms = IDLE_MS) {
  let timer: NodeJS.Timeout | undefined;
  const idle = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('The upload stopped arriving.')), ms); });
  try { return await Promise.race([reader.read(), idle]); } catch (err) { void reader.cancel().catch(() => {}); throw err; } finally { clearTimeout(timer); }
}

/**
 * Read `request`'s body. The part named `fileField` is written to `to` (which must not exist). Returns what arrived, or why
 * not; on any refusal `to` is removed. A body over the limit is read to its end (and dropped), so the page can answer.
 */
export async function readUpload(request: Request, fileField: string, to: string, maxFile: number, textFile?: { field: string; bytes: number; read(bytes: Uint8Array): string }): Promise<Streamed | StreamRefusal> {
  // A small text file (captions, issue #258) is read like a text field, with room of its own.
  const fieldsMax = FIELDS_MAX + (textFile?.bytes ?? 0);
  const boundary = /^multipart\/form-data;.*?\bboundary=(?:"([^"]{1,200})"|([^\s;,]{1,200}))/i.exec(request.headers.get('content-type') ?? '');
  if (!boundary || !request.body) return 'form_unreadable';
  const delimiter = Buffer.from(`\r\n--${boundary[1] ?? boundary[2]}`);
  const reader = request.body.getReader();
  const fields = new Map<string, string>();
  let pending: Buffer = Buffer.from('\r\n'), out: fs.FileHandle | null = null, ok = false;
  let bytes = 0, fieldBytes = 0, parts = 0, filename = false, total = 0;
  let state: 'data' | 'headers' | 'done' = 'data';
  let sink: 'skip' | 'file' | string = 'skip';
  let chunks: Buffer[] = [];
  const take = async (data: Buffer): Promise<StreamRefusal | null> => {
    if (!data.length || sink === 'skip') return null;
    if (sink === 'file') {
      bytes += data.length;
      if (bytes > maxFile) return 'too_big';
      let done = 0;
      while (done < data.length) done += (await out!.write(data, done)).bytesWritten;
    } else {
      fieldBytes += data.length;
      if (fieldBytes > fieldsMax) return 'form_unreadable';
      chunks.push(Buffer.from(data));
    }
    return null;
  };
  const endPart = () => { if (sink !== 'skip' && sink !== 'file') { const all = Buffer.concat(chunks); fields.set(sink, sink === textFile?.field ? textFile.read(all) : all.toString('utf8')); } chunks = []; sink = 'skip'; };
  try {
    await fs.mkdir(path.dirname(to), { recursive: true });
    for (;;) {
      const { done, value } = await readWithin(reader);
      if (value) {
        total += value.length;
        if (total > maxFile + 2 * fieldsMax) return 'too_big';
        pending = pending.length ? Buffer.concat([pending, value]) : Buffer.from(value.buffer, value.byteOffset, value.byteLength);
      }
      // Work through what is here; keep only what might be the start of a delimiter or an unfinished header.
      for (;;) {
        if (state === 'data') {
          const at = pending.indexOf(delimiter);
          const end = at >= 0 ? at : Math.max(0, pending.length - delimiter.length + 1);
          const refused = await take(pending.subarray(0, end));
          if (refused) return refused === 'too_big' ? await drain(reader, total, maxFile) : refused;
          if (at < 0) { pending = pending.subarray(end); break; }
          endPart();
          pending = pending.subarray(at + delimiter.length);
          state = 'headers';
        } else if (state === 'headers') {
          if (pending.length < 2) break;
          if (pending[0] === 45 && pending[1] === 45) { state = 'done'; break; }
          const at = pending.indexOf('\r\n\r\n');
          if (at < 0) { if (pending.length > HEADERS_MAX) return 'form_unreadable'; break; }
          if (at > HEADERS_MAX || ++parts > PARTS_MAX) return 'form_unreadable';
          const head = pending.toString('utf8', 0, at);
          const name = /content-disposition:[^\r\n]*?[;\s]name="([^"\r\n]{0,100})"/i.exec(head)?.[1];
          const isFile = /content-disposition:[^\r\n]*?;\s*filename="/i.test(head);
          if (name === fileField && isFile && !out) { out = await fs.open(to, 'wx', 0o600); sink = 'file'; filename = !/filename=""/i.test(head); }
          else sink = name && (!isFile || name === textFile?.field) ? name : 'skip';
          pending = pending.subarray(at + 4);
          state = 'data';
        } else break;
      }
      if (state === 'done' || done) break;
    }
    if (state !== 'done') return 'form_unreadable';
    ok = true;
    return { fields, bytes, filename };
  } catch (err) {
    return noRoom(err) ? 'disk' : 'form_unreadable';
  } finally {
    await out?.close();
    if (!ok) await fs.rm(to, { force: true });
  }
}

async function drain(reader: ReadableStreamDefaultReader<Uint8Array>, total: number, maxFile: number): Promise<StreamRefusal> {
  try {
    while (total < maxFile * 3) {
      const { done, value } = await readWithin(reader);
      if (done) break;
      total += value.length;
    }
    await reader.cancel();
  } catch { /* the answer is the same */ }
  return 'too_big';
}
