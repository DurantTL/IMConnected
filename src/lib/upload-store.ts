// Uploaded recordings and clips on disk (issues #257, #258). DATA_DIR/uploads/<folder>/<sha256>.<ext> holds the cleaned file
// (never public; publishing copies it into the story's media folder). A draft may use a file it uploaded, one it already
// holds, one in its history, or one its story shows: knowing another draft's file name is not enough, so the names are read
// from modules only, never from text. A file nothing mentions is removed a day after it was uploaded.
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { getDb } from './db';
import { dataDir } from './db/db-core.mjs';
import type { ErrorCode } from './messages';

const MB = 1024 * 1024;
export const ORPHAN_AGE_MS = 24 * 3600_000;

export interface UploadStoreOptions {
  folder: string;
  table: string;
  /** One whole file name. */
  key: RegExp;
  /** The module type that holds names of this kind, and the names a module of it holds. */
  module?: string;
  held?(block: { type?: string; [k: string]: unknown }): unknown[];
  /** Instead of modules: a column of drafts and stories (and the same field of a saved version) that names the file. */
  column?: string;
  limits: { personDayMB: number; totalGB: number };
  errors: { day: ErrorCode; total: ErrorCode };
  /** Tests only: the environment variable that stands in for the free disk space. */
  freeEnv: string;
  log: string;
}

export function uploadStore(o: UploadStoreOptions) {
  const dir = () => path.join(dataDir(), 'uploads', o.folder);
  const every = new RegExp(o.key.source.replace(/^\^|\$$/g, ''), 'g');
  const names = (text: unknown): string[] => (typeof text === 'string' ? text.match(every) ?? [] : []);
  const valid = (v: unknown): v is string => typeof v === 'string' && o.key.test(v);
  const inModules = (blocks: unknown): string[] => (Array.isArray(blocks) ? blocks : []).flatMap((b) =>
    b?.type === o.module ? o.held!(b).filter(valid) : b?.type === 'section' && Array.isArray(b.content) ? b.content.flatMap(inModules) : []);

  /** The stored file for a key, or null. Never follows a link. */
  function file(name: string): string | null {
    if (!o.key.test(name)) return null;
    const full = path.join(dir(), name);
    try { return fs.lstatSync(full).isFile() ? full : null; } catch { return null; }
  }
  const temp = () => path.join(dir(), `.${randomBytes(12).toString('hex')}.tmp`);
  function freeBytes(): number {
    if (process.env.STORY_SYNC_TEST === '1' && process.env[o.freeEnv]) return Number(process.env[o.freeEnv]);
    try { fs.mkdirSync(dir(), { recursive: true }); const s = fs.statfsSync(dir()); return s.bavail * s.bsize; } catch { return Infinity; }
  }
  /** Bytes kept now, each file counted once. */
  const used = () => (getDb().prepare(`SELECT COALESCE(SUM(bytes), 0) n FROM (SELECT MAX(bytes) bytes FROM ${o.table} GROUP BY file)`).get() as { n: number }).n;
  const usedToday = (userId: number, now = Date.now()) => (getDb().prepare(`SELECT COALESCE(SUM(bytes), 0) n FROM ${o.table} WHERE user_id = ? AND created_at > ?`).get(userId, now - 24 * 3600_000) as { n: number }).n;
  /** Why an upload of about `bytes` cannot be taken, or null. Asked before the body is read and again when it is stored. */
  function refusal(userId: number, bytes: number, now = Date.now()): ErrorCode | null {
    if (usedToday(userId, now) + bytes > o.limits.personDayMB * MB) return o.errors.day;
    if (used() + bytes > o.limits.totalGB * 1024 * MB) return o.errors.total;
    return null;
  }

  /** Keep the cleaned file at `from` for the draft. The limits, the file and its row are one write transaction, so two
   *  uploads can't both take the last room. `from` is left for the caller to remove when it was not moved. */
  function add(draftId: number, userId: number, from: string, name: string, bytes: number, columns: Record<string, number> = {}): { error: ErrorCode } | null {
    const db = getDb();
    db.exec('BEGIN IMMEDIATE');
    try {
      const had = db.prepare(`SELECT 1 FROM ${o.table} WHERE draft_id = ? AND file = ?`).get(draftId, name);
      const refused = had ? null : refusal(userId, bytes);
      if (refused) { db.exec('ROLLBACK'); return { error: refused }; }
      if (!file(name)) fs.renameSync(from, path.join(dir(), name));
      else { const t = new Date(); fs.utimesSync(path.join(dir(), name), t, t); } // a fresh reason to keep it
      const keys = Object.keys(columns);
      db.prepare(`INSERT INTO ${o.table}(draft_id, file, bytes, user_id, created_at${keys.map((k) => `, ${k}`).join('')}) VALUES(?,?,?,?,?${',?'.repeat(keys.length)}) ON CONFLICT(draft_id, file) DO UPDATE SET created_at = excluded.created_at`)
        .run(draftId, name, bytes, userId, Date.now(), ...keys.map((k) => columns[k]));
      db.exec('COMMIT');
    } catch (err) { db.exec('ROLLBACK'); throw err; }
    return null;
  }

  /** The keys this draft may use. `slug` is the draft's story, when it has one. */
  function allowed(draftId: number, slug: string | null | undefined): Set<string> {
    const db = getDb(), out = new Set<string>();
    for (const r of db.prepare(`SELECT file FROM ${o.table} WHERE draft_id = ?`).all(draftId) as { file: string }[]) out.add(r.file);
    if (o.column) {
      // Only the field itself: a file's name written into a story's text gives no right to it.
      for (const sql of [`SELECT json_extract(${o.column}, '$.file') AS t FROM drafts WHERE id = ?`, `SELECT json_extract(payload, '$.fields.${o.column}.file') AS t FROM draft_revisions WHERE draft_id = ?`, `SELECT json_extract(${o.column}, '$.file') AS t FROM stories WHERE slug = (SELECT slug FROM drafts WHERE id = ?)`]) {
        for (const r of db.prepare(sql).iterate(draftId) as Iterable<{ t: string | null }>) for (const k of names(r.t)) out.add(k);
      }
      return out;
    }
    const add = (json: string | undefined, blocks = (v: any): unknown => v) => { try { for (const k of inModules(blocks(JSON.parse(json || 'null')))) out.add(k); } catch { /* nothing readable, nothing held */ } };
    add((db.prepare('SELECT story_blocks FROM drafts WHERE id = ?').get(draftId) as { story_blocks: string } | undefined)?.story_blocks);
    for (const r of db.prepare('SELECT payload FROM draft_revisions WHERE draft_id = ?').iterate(draftId) as Iterable<{ payload: string }>) if (r.payload.includes(`"${o.module}"`)) add(r.payload, (v) => v?.fields?.storyBlocks);
    if (slug) add((db.prepare('SELECT story_blocks FROM stories WHERE slug = ?').get(slug) as { story_blocks: string } | undefined)?.story_blocks);
    return out;
  }
  function usesAllowed(blocks: readonly unknown[] | undefined, draftId: number, slug: string | null | undefined): boolean {
    const wanted = inModules(blocks ?? []);
    if (!wanted.length) return true;
    const may = allowed(draftId, slug);
    return wanted.every((f) => may.has(f));
  }

  /** Files nothing mentions. Read under the write lock an upload takes; if the mentions can't be read, nothing is deleted.
   *  Half-written files go after an hour. Never throws; returns how many files were deleted. */
  function sweep(now = Date.now()): number {
    let removed = 0;
    try {
      const root = dir();
      if (!fs.existsSync(root) || !fs.lstatSync(root).isDirectory()) return 0;
      const db = getDb();
      db.exec('BEGIN IMMEDIATE');
      try {
        const mentioned = new Set<string>();
        const column = o.column ?? 'story_blocks';
        for (const sql of [`SELECT ${column} AS t FROM drafts`, 'SELECT payload AS t FROM draft_revisions', `SELECT ${column} AS t FROM stories`]) {
          for (const r of db.prepare(sql).iterate() as Iterable<{ t: string }>) for (const k of names(r.t)) mentioned.add(k);
        }
        for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
          const half = /^\.[0-9a-f]{24}\.tmp$/.test(entry.name);
          if (!entry.isFile() || !(half || (o.key.test(entry.name) && !mentioned.has(entry.name)))) continue;
          const full = path.join(root, entry.name);
          if (now - fs.lstatSync(full).mtimeMs < (half ? 3600_000 : ORPHAN_AGE_MS)) continue;
          fs.rmSync(full, { force: true });
          db.prepare(`DELETE FROM ${o.table} WHERE file = ?`).run(entry.name);
          removed++;
        }
      } finally {
        db.exec('COMMIT');
      }
    } catch (err) {
      console.error(`[${o.log}] could not clean up unused files:`, err instanceof Error ? err.message : err);
    }
    return removed;
  }
  return { dir, file, temp, freeBytes, used, usedToday, refusal, add, allowed, usesAllowed, sweep, valid };
}
