// Forwards of old addresses (issue #263, migration 074): the only writer of redirects, redirect_missed and
// redirect_settings. The dashboard uses the ordinary database; answering a reader (the lower half) reads on its own
// read-only connection, so a request for a missing page never creates or migrates anything, and writes its counts later.
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { dataDir, openDatabase } from './db/db-core.mjs';
import { getDb } from './db';
import { audit } from './auth/audit';
import { zoneDay } from './organization';
import { movedSectionPath } from './sections';
import { FORWARD_LIMIT, IMPORT_MAX_BYTES, RuleIndex, destination, exportCsv, foldersOf, neverForwarded, parseImport, readPath, readSource, readTarget, worthKeeping, type ImportLine, type ReadPath, type Rule, type Stored } from './redirect-rules';

export const PAGE_SIZE = 50;
export const MISSED_LIMIT = 500;
export const MISSED_DAYS = 90;
const MISSED_NEW = 100;

export interface Forward {
  id: number; source: string; source_key: string; folder: number; target: string; permanent: number; version: number;
  hits: number; last_day: string | null; updated_at: number;
}
export interface Missed { path: string; path_key: string; hits: number; first_day: string; last_day: string }

const siteHost = (): string => {
  try { return new URL(process.env.SITE_URL || 'https://stories.imadventist.org').host; } catch { return ''; }
};
/** A target that the site itself moves on (a retired section) is judged by where it really ends up. */
const resolve = (p: string): string => movedSectionPath(p.endsWith('/') ? p : `${p}/`) ?? p;

function tx<T>(work: () => T): T {
  const db = getDb();
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = work();
    db.exec('COMMIT');
    return out;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

interface Settings { missed_on: number; version: number; revision: number }
export const settings = (): Settings =>
  (getDb().prepare('SELECT missed_on, version, revision FROM redirect_settings WHERE id = 1').get() as Settings | undefined) ?? { missed_on: 0, version: 0, revision: 0 };
/** Moves with every change of the forwards, so a list made from them knows when to be made again. */
export const forwardsRevision = (): number => { try { return settings().revision; } catch { return -1; } };
const bumpRevision = () => getDb().prepare('INSERT INTO redirect_settings (id, revision) VALUES (1, 1) ON CONFLICT(id) DO UPDATE SET revision = revision + 1').run();

const allForwards = (): Forward[] => getDb().prepare('SELECT * FROM redirects ORDER BY source_key, folder').all() as unknown as Forward[];
const ruleOf = (r: Forward): Rule => ({ key: r.source_key, folder: r.folder === 1, target: r.target, permanent: r.permanent === 1 });
function indexOf(rows: readonly Forward[]): RuleIndex {
  const index = new RuleIndex(resolve);
  for (const r of rows) index.add(ruleOf(r));
  return index;
}

export const forwardById = (id: number): Forward | undefined =>
  Number.isSafeInteger(id) && id > 0 ? (getDb().prepare('SELECT * FROM redirects WHERE id = ?').get(id) as Forward | undefined) : undefined;

export function listForwards(q: string, page: number): { rows: Forward[]; total: number; all: number; page: number; pages: number } {
  const db = getDb();
  const like = `%${q.trim().slice(0, 200).replace(/[\\%_]/g, '\\$&')}%`;
  const where = `WHERE source LIKE ? ESCAPE '\\' OR target LIKE ? ESCAPE '\\'`;
  const total = (db.prepare(`SELECT COUNT(*) AS n FROM redirects ${where}`).get(like, like) as { n: number }).n;
  const all = (db.prepare('SELECT COUNT(*) AS n FROM redirects').get() as { n: number }).n;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const at = Math.min(Math.max(1, Math.trunc(page) || 1), pages);
  const rows = db.prepare(`SELECT * FROM redirects ${where} ORDER BY source_key, folder LIMIT ? OFFSET ?`).all(like, like, PAGE_SIZE, (at - 1) * PAGE_SIZE) as unknown as Forward[];
  return { rows, total, all, page: at, pages };
}

export const forwardsCsv = (): string => exportCsv(allForwards());

export type SaveResult =
  | { status: 'saved'; id: number; source: string; target: string; added: boolean }
  | { status: 'unchanged' | 'conflict' }
  | { status: 'invalid'; error: string };

export interface ForwardInput { id: number; version: number; from: string; to: string; permanent: boolean }

/** Add (id 0) or change one forward. Version-checked; loops and chains are refused. */
export function saveForward(input: ForwardInput, userId: number, ip: string): SaveResult {
  const source = readSource(input.from);
  if ('error' in source) return { status: 'invalid', error: source.error };
  const target = readTarget(input.to, siteHost());
  if ('error' in target) return { status: 'invalid', error: target.error };
  return tx((): SaveResult => {
    const db = getDb();
    const rows = allForwards();
    const old = input.id ? rows.find((r) => r.id === input.id) : undefined;
    if (input.id && (!old || old.version !== input.version)) return { status: 'conflict' };
    if (!old && rows.length >= FORWARD_LIMIT) return { status: 'invalid', error: `There are already ${FORWARD_LIMIT.toLocaleString('en-US')} forwards, the most there can be. Remove some first.` };
    if (old && old.source === source.source && old.target === target.target && (old.permanent === 1) === input.permanent) return { status: 'unchanged' };
    const index = indexOf(rows.filter((r) => r !== old));
    const why = index.problem({ key: source.key, folder: source.folder, target: target.target, permanent: input.permanent });
    if (why) return { status: 'invalid', error: why };
    const now = Date.now();
    let id = old?.id ?? 0;
    if (old) {
      db.prepare('UPDATE redirects SET source = ?, source_key = ?, folder = ?, target = ?, permanent = ?, version = version + 1, updated_by = ?, updated_at = ? WHERE id = ?')
        .run(source.source, source.key, Number(source.folder), target.target, Number(input.permanent), userId, now, id);
    } else {
      id = Number(db.prepare('INSERT INTO redirects (source, source_key, folder, target, permanent, created_by, created_at, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(source.source, source.key, Number(source.folder), target.target, Number(input.permanent), userId, now, userId, now).lastInsertRowid);
    }
    // An address that is forwarded now is no longer a missed one.
    if (!source.folder) db.prepare('DELETE FROM redirect_missed WHERE path_key = ?').run(source.key);
    bumpRevision();
    audit(old ? 'redirect.update' : 'redirect.add', { userId, target: `redirect:${id}`, ip });
    return { status: 'saved', id, source: source.source, target: target.target, added: !old };
  });
}

export function removeForward(id: number, version: number, userId: number, ip: string): 'removed' | 'conflict' {
  return tx(() => {
    const done = getDb().prepare('DELETE FROM redirects WHERE id = ? AND version = ?').run(id, version);
    if (!done.changes) return 'conflict';
    bumpRevision();
    audit('redirect.remove', { userId, target: `redirect:${id}`, ip });
    return 'removed';
  });
}

// ---------- import ----------

export interface PlanRow { line: number; from: string; to: string; permanent: boolean; was?: string; reason?: string }
export interface Plan { add: PlanRow[]; change: PlanRow[]; skip: PlanRow[]; refuse: PlanRow[]; revision: number }

interface Change { row: PlanRow; source: string; key: string; folder: boolean; target: string; id: number }

function planImport(lines: ImportLine[]): { plan: Plan; changes: Change[] } {
  const rows = allForwards();
  const index = indexOf(rows);
  const existing = new Map(rows.map((r) => [`${r.folder}${r.source_key}`, r]));
  const plan: Plan = { add: [], change: [], skip: [], refuse: [], revision: settings().revision };
  const changes: Change[] = [];
  const seen = new Map<string, { line: number; target: string; permanent: boolean | undefined }>();
  let total = rows.length;
  const host = siteHost();
  for (const l of lines) {
    const row: PlanRow = { line: l.line, from: l.from, to: l.to, permanent: l.permanent ?? true };
    const refuse = (reason: string) => plan.refuse.push({ ...row, reason });
    if (l.error) { refuse(l.error); continue; }
    const source = readSource(l.from);
    if ('error' in source) { refuse(source.error); continue; }
    const target = readTarget(l.to, host);
    if ('error' in target) { refuse(target.error); continue; }
    const name = `${Number(source.folder)}${source.key}`;
    const earlier = seen.get(name);
    if (earlier) {
      if (earlier.target === target.target && earlier.permanent === l.permanent) plan.skip.push({ ...row, reason: `The same as line ${earlier.line}.` });
      else refuse(`Line ${earlier.line} already says where this address goes.`);
      continue;
    }
    seen.set(name, { line: l.line, target: target.target, permanent: l.permanent });
    const old = existing.get(name);
    const permanent = l.permanent ?? (old ? old.permanent === 1 : true);
    Object.assign(row, { from: source.source, to: target.target, permanent });
    if (old && old.target === target.target && (old.permanent === 1) === permanent) { plan.skip.push({ ...row, reason: 'Already forwarded that way.' }); continue; }
    if (!old && total >= FORWARD_LIMIT) { refuse(`There can be at most ${FORWARD_LIMIT.toLocaleString('en-US')} forwards.`); continue; }
    const rule: Rule = { key: source.key, folder: source.folder, target: target.target, permanent };
    if (old) index.remove(ruleOf(old));
    const why = index.problem(rule);
    if (why) {
      if (old) index.add(ruleOf(old));
      refuse(why);
      continue;
    }
    index.add(rule);
    if (old) plan.change.push({ ...row, was: old.target });
    else { plan.add.push(row); total++; }
    changes.push({ row, source: source.source, key: source.key, folder: source.folder, target: target.target, id: old?.id ?? 0 });
  }
  return { plan, changes };
}

function readLines(text: string): ImportLine[] | { error: string } {
  if (Buffer.byteLength(text) > IMPORT_MAX_BYTES) return { error: 'The file is larger than 1 MB.' };
  const lines = parseImport(text);
  if (Array.isArray(lines) && !lines.length) return { error: 'The file has no addresses in it.' };
  return lines;
}

/** What an import would do. Writes nothing. */
export function previewImport(text: string): Plan | { error: string } {
  const lines = readLines(text);
  return Array.isArray(lines) ? planImport(lines).plan : lines;
}

export type ImportResult = { status: 'done'; added: number; changed: number } | { status: 'conflict' } | { status: 'invalid'; error: string };

/** The confirmed step: everything the preview offered, in one transaction, only while the forwards are as it saw them. */
export function applyImport(text: string, revision: number, userId: number, ip: string): ImportResult {
  const lines = readLines(text);
  if (!Array.isArray(lines)) return { status: 'invalid', error: lines.error };
  return tx((): ImportResult => {
    if (settings().revision !== revision) return { status: 'conflict' };
    const { plan, changes } = planImport(lines);
    const db = getDb();
    const now = Date.now();
    const insert = db.prepare('INSERT INTO redirects (source, source_key, folder, target, permanent, created_by, created_at, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
    const update = db.prepare('UPDATE redirects SET source = ?, target = ?, permanent = ?, version = version + 1, updated_by = ?, updated_at = ? WHERE id = ?');
    const found = db.prepare('DELETE FROM redirect_missed WHERE path_key = ?');
    for (const c of changes) {
      if (c.id) update.run(c.source, c.target, Number(c.row.permanent), userId, now, c.id);
      else insert.run(c.source, c.key, Number(c.folder), c.target, Number(c.row.permanent), userId, now, userId, now);
      if (!c.folder) found.run(c.key);
    }
    if (changes.length) bumpRevision();
    audit('redirect.import', { userId, target: 'site:redirects', ip, detail: { added: plan.add.length, changed: plan.change.length, skipped: plan.skip.length, refused: plan.refuse.length } });
    return { status: 'done', added: plan.add.length, changed: plan.change.length };
  });
}

// ---------- missed addresses, the dashboard's side ----------

const oldestDay = (now: number) => zoneDay(now - MISSED_DAYS * 86_400_000);

/** Entries past their 90 days go: with the daily cleanup, so also from a list nobody opens or adds to. */
export function pruneMissed(now = Date.now()): void {
  getDb().prepare('DELETE FROM redirect_missed WHERE last_day < ?').run(oldestDay(now));
}

export function listMissed(): Missed[] {
  flushSeen();
  const db = getDb();
  // Old entries go when the screen is opened too, so a quiet or switched-off list does not keep them.
  pruneMissed();
  return db.prepare('SELECT * FROM redirect_missed ORDER BY hits DESC, last_day DESC, path_key LIMIT ?').all(MISSED_LIMIT) as unknown as Missed[];
}

export function setMissed(on: boolean, version: number, userId: number, ip: string): 'saved' | 'conflict' {
  return tx(() => {
    const now = settings();
    if (now.version !== version) return 'conflict';
    getDb().prepare('INSERT INTO redirect_settings (id, missed_on, version) VALUES (1, ?, 1) ON CONFLICT(id) DO UPDATE SET missed_on = excluded.missed_on, version = version + 1').run(Number(on));
    audit('redirect.missed', { userId, target: 'site:redirects', ip, detail: { on } });
    onCache = null;
    if (!on) misses.clear();
    return 'saved';
  });
}

/** One missed address, or all of them (`key` null). */
export function removeMissed(key: string | null, userId: number, ip: string): number {
  flushSeen();
  return tx(() => {
    const done = key === null ? getDb().prepare('DELETE FROM redirect_missed').run() : getDb().prepare('DELETE FROM redirect_missed WHERE path_key = ?').run(key);
    const count = Number(done.changes);
    if (count) audit('redirect.missed_clear', { userId, target: 'site:redirects', ip, detail: { count } });
    return count;
  });
}

// ---------- answering a reader ----------

const file = () => path.join(dataDir(), 'imconnected.db');
let reader: { db: DatabaseSync; file: string } | null = null;

function reading(): DatabaseSync | null {
  const at = file();
  if (reader && reader.file === at) return reader.db;
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(at, { readOnly: true });
    db.exec('PRAGMA busy_timeout = 50;'); // this read holds the whole server, so a locked database is not waited for
    db.prepare('SELECT 1 FROM redirects LIMIT 1').get();
    reader = { db, file: at };
    return db;
  } catch {
    db?.close(); // no database or no table yet: nothing is forwarded
    return null;
  }
}
const forget = () => { try { reader?.db.close(); } catch { /* already closed */ } reader = null; };

/** Folders deeper than this are not looked for; an exact forward still is. */
const DEPTH = 40;

export interface Match { id: number; location: string; permanent: boolean }

/** The forward for an address that would otherwise not be found: the exact one, else the longest folder. One hop. */
export function findForward(read: ReadPath, query: string): Match | null {
  if (read.path === '/' || neverForwarded(read.key)) return null;
  const db = reading();
  if (!db) return null;
  try {
    let row = db.prepare('SELECT id, source_key, folder, target, permanent FROM redirects WHERE source_key = ? AND folder = 0').get(read.key) as (Stored & { id: number }) | undefined;
    row ??= db.prepare('SELECT id, source_key, folder, target, permanent FROM redirects WHERE source_key IN (SELECT value FROM json_each(?)) AND folder = 1 ORDER BY length(source_key) DESC LIMIT 1')
      .get(JSON.stringify(foldersOf(read.key).slice(1, DEPTH))) as (Stored & { id: number }) | undefined;
    if (!row) return null;
    const location = destination(row, read, query);
    return location ? { id: row.id, location, permanent: row.permanent === 1 } : null;
  } catch {
    forget();
    return null;
  }
}

let onCache: { on: boolean; until: number; file: string } | null = null;
function missedOn(): boolean {
  const at = file(), now = Date.now();
  if (onCache && onCache.file === at && onCache.until > now) return onCache.on;
  let on = false;
  try {
    on = (reading()?.prepare('SELECT missed_on FROM redirect_settings WHERE id = 1').get() as { missed_on: number } | undefined)?.missed_on === 1;
  } catch { forget(); }
  onCache = { on, until: now + 1000, file: at };
  return on;
}

// What readers asked for is only counted in memory on the request itself, and written a few seconds later in one
// transaction. Both lists are bounded, so a flood of missing addresses grows neither the memory nor the database.
const PENDING_MISSES = 100;
const hits = new Map<number, number>();
const misses = new Map<string, { path: string; n: number }>();
let timer: ReturnType<typeof setTimeout> | null = null;
let writer: { db: DatabaseSync; file: string } | null = null;

function later(): void {
  if (timer) return;
  const wait = Number(process.env.REDIRECT_FLUSH_MS) || 5000;
  timer = setTimeout(flushSeen, wait);
  timer.unref();
}

export function noteHit(id: number): void {
  hits.set(id, (hits.get(id) ?? 0) + 1);
  later();
}

export function noteMiss(read: ReadPath): void {
  if (!missedOn() || !worthKeeping(read)) return;
  const known = misses.get(read.key);
  if (known) known.n++;
  else if (misses.size < PENDING_MISSES) misses.set(read.key, { path: read.path, n: 1 });
  else return;
  later();
}

/** Write what was counted. Never throws: a count that can't be written is dropped. */
export function flushSeen(): void {
  if (timer) clearTimeout(timer);
  timer = null;
  if (!hits.size && !misses.size) return;
  const counted = [...hits], missed = [...misses];
  hits.clear();
  misses.clear();
  try {
    const at = file();
    if (!writer || writer.file !== at) {
      if (!fs.existsSync(at)) return;
      const db = openDatabase(path.dirname(at));
      db.exec('PRAGMA busy_timeout = 50;');
      writer = { db, file: at };
    }
    const db = writer.db;
    const now = Date.now(), today = zoneDay(now);
    db.exec('BEGIN IMMEDIATE');
    try {
      const hit = db.prepare('UPDATE redirects SET hits = hits + ?, last_day = ? WHERE id = ?');
      for (const [id, n] of counted) hit.run(n, today, id);
      // Asked again inside the transaction: switched off means nothing more is kept.
      if (missed.length && (db.prepare('SELECT missed_on FROM redirect_settings WHERE id = 1').get() as { missed_on: number } | undefined)?.missed_on === 1) {
        const add = db.prepare('INSERT INTO redirect_missed (path_key, path, hits, first_day, last_day) VALUES (?, ?, ?, ?, ?) ON CONFLICT(path_key) DO UPDATE SET hits = hits + excluded.hits, last_day = excluded.last_day');
        for (const [key, m] of missed) add.run(key, m.path, m.n, today, today);
        db.prepare('DELETE FROM redirect_missed WHERE last_day < ?').run(oldestDay(now));
        // Most asked for first, with a share kept for the newest, or junk asked for twice would shut every new address out.
        if ((db.prepare('SELECT COUNT(*) AS n FROM redirect_missed').get() as { n: number }).n > MISSED_LIMIT) {
          db.prepare(`DELETE FROM redirect_missed WHERE path_key NOT IN (SELECT path_key FROM redirect_missed ORDER BY hits DESC, last_day DESC, path_key LIMIT ?)
            AND path_key NOT IN (SELECT path_key FROM redirect_missed WHERE path_key NOT IN (SELECT path_key FROM redirect_missed ORDER BY hits DESC, last_day DESC, path_key LIMIT ?) ORDER BY first_day DESC, last_day DESC, path_key LIMIT ?)`)
            .run(MISSED_LIMIT - MISSED_NEW, MISSED_LIMIT - MISSED_NEW, MISSED_NEW);
        }
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  } catch {
    try { writer?.db.close(); } catch { /* already closed */ }
    writer = null;
  }
}
