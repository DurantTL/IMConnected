// Sends a stored photo without its hidden information, without rewriting it (issue: photo location data). Files stored
// since cleaning came in are already clean and are streamed as they are; older ones keep their bytes on disk and are
// filtered on the way out. What was learnt about a file is remembered, so it is read and parsed once.
//
// Used by every route that sends a photo outside the dashboard: /media/*, /images/stories/*, the author photo and the two
// Studio photo routes. No database here.
import fs from 'node:fs';
import { Readable } from 'node:stream';
import { applyPlan, hasMetadataTraces, planClean, type Part } from './photo-clean.mjs';

/** Changes when cleaning changes what is sent, so an ETag made by older code is not trusted. */
export const CLEAN_VERSION = 'c1';
/** No intake stores more than 10 MB; anything far above that was not put there by the site. */
const MAX_BYTES = 64 * 1024 * 1024;
const MAX_REMEMBERED = 5000;
/** A plan is remembered only when what it replaces is small. */
const MAX_PLAN_LITERAL = 4096;
const MAX_PLAN_PARTS = 200;

type Verdict = { kind: 'whole' } | { kind: 'parts'; parts: Part[]; size: number } | { kind: 'withheld' } | { kind: 'again' };
const remembered = new Map<string, Verdict>();
const running = new Map<string, Promise<{ verdict: Verdict; cleaned?: Buffer }>>();
let active = 0;
const waiting: (() => void)[] = [];

/** At most three files are read and parsed at once, so a burst of first requests cannot hold 10 MB each without bound. */
async function limited<T>(work: () => Promise<T>): Promise<T> {
  while (active >= 3) await new Promise<void>((resolve) => waiting.push(resolve));
  active++;
  try {
    return await work();
  } finally {
    active--;
    waiting.shift()?.();
  }
}

async function examine(file: string): Promise<{ verdict: Verdict; cleaned?: Buffer }> {
  const bytes = await fs.promises.readFile(file);
  const plan = planClean(bytes);
  if (!plan.ok) {
    // Cannot be parsed. Sent as it is only when nothing in it looks like hidden information.
    if (!hasMetadataTraces(bytes)) return { verdict: { kind: 'whole' } };
    console.warn('[photos] a stored photo could not be cleaned and may hold hidden information, so it is not sent:', file.split('/').slice(-3).join('/'));
    return { verdict: { kind: 'withheld' } };
  }
  if (!plan.changed) return { verdict: { kind: 'whole' } };
  const literal = plan.parts.reduce((sum, p) => sum + ('data' in p ? p.data.length : 0), 0);
  if (literal > MAX_PLAN_LITERAL || plan.parts.length > MAX_PLAN_PARTS) return { verdict: { kind: 'again' }, cleaned: applyPlan(bytes, plan.parts, plan.size) };
  return { verdict: { kind: 'parts', parts: plan.parts, size: plan.size } };
}

export interface CleanPhoto {
  /** Length of what is sent. */
  size: number;
  mtime: Date;
  /** The bytes [start, end] of what is sent (both included; default all). Call at most once; it closes the file. */
  stream(start?: number, end?: number): ReadableStream<Uint8Array>;
  /** For HEAD, 304 and the like, when nothing is streamed. */
  close(): Promise<void>;
}

async function* pieces(fh: fs.promises.FileHandle, parts: Part[], start: number, end: number): AsyncGenerator<Buffer> {
  let at = 0;
  for (const p of parts) {
    const length = 'from' in p ? p.to - p.from : 'repeat' in p ? p.repeat : p.data.length;
    let from = Math.max(start, at) - at;
    const to = Math.min(end + 1, at + length) - at;
    at += length;
    if (from >= to) continue;
    if ('data' in p) { yield Buffer.from(p.data.subarray(from, to)); continue; }
    while (from < to) {
      const buffer = Buffer.alloc(Math.min(65_536, to - from));
      if ('from' in p) {
        const { bytesRead } = await fh.read(buffer, 0, buffer.length, p.from + from);
        if (bytesRead === 0) throw new Error('photo file changed while it was being sent');
        yield buffer.subarray(0, bytesRead);
        from += bytesRead;
      } else {
        buffer.fill(p.byte);
        yield buffer;
        from += buffer.length;
      }
    }
  }
}

/**
 * Open a stored photo for sending. null = not there (or not a regular file); 'withheld' = it cannot be cleaned and looks
 * like it carries hidden information. The caller has already decided the reader may see it, and resolved any links.
 */
export async function openCleanPhoto(file: string): Promise<CleanPhoto | 'withheld' | null> {
  let fh: fs.promises.FileHandle;
  try {
    fh = await fs.promises.open(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  } catch {
    return null;
  }
  const close = () => fh.close().catch(() => {});
  try {
    const st = await fh.stat();
    if (!st.isFile() || st.size > MAX_BYTES) { await close(); return null; }
    const key = `${file} ${st.ino} ${st.size} ${st.mtimeMs}`;
    let verdict = remembered.get(key);
    let cleaned: Buffer | undefined;
    if (!verdict || verdict.kind === 'again') {
      let job = running.get(key);
      if (!job) {
        job = limited(() => examine(file)).finally(() => running.delete(key));
        running.set(key, job);
      }
      ({ verdict, cleaned } = await job);
      if (remembered.size >= MAX_REMEMBERED) remembered.clear();
      remembered.set(key, verdict);
    }
    if (verdict.kind === 'withheld') { await close(); return 'withheld'; }
    const parts: Part[] = verdict.kind === 'parts' ? verdict.parts : cleaned ? [{ data: cleaned }] : [{ from: 0, to: st.size }];
    const size = verdict.kind === 'parts' ? verdict.size : cleaned ? cleaned.length : st.size;
    const whole = verdict.kind === 'whole';
    return {
      size,
      mtime: st.mtime,
      close,
      stream(start = 0, end = size - 1) {
        if (size === 0) { void close(); return new ReadableStream({ start(c) { c.close(); } }); }
        if (whole) return Readable.toWeb(fh.createReadStream({ start, end })) as ReadableStream<Uint8Array>;
        const out = Readable.from(pieces(fh, parts, start, end), { objectMode: false });
        out.once('close', () => { void close(); });
        return Readable.toWeb(out) as ReadableStream<Uint8Array>;
      },
    };
  } catch (err) {
    await close();
    console.error('[photos] could not read a photo:', err instanceof Error ? err.message.slice(0, 200) : 'unknown error');
    return null;
  }
}

/** Does this If-None-Match header name this tag? */
export function etagMatches(header: string | null | undefined, etag: string): boolean {
  if (!header) return false;
  const bare = (v: string) => v.trim().replace(/^W\//, '');
  return header.split(',').some((v) => v.trim() === '*' || bare(v) === bare(etag));
}
