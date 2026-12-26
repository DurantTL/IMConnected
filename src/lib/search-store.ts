// The search settings and the searches that found nothing (issue #262, migration 072): the only reader and writer.
// The rules are in search-words.ts. What a visitor searched for is never logged, audited or kept with anything about them.
import type { DatabaseSync } from 'node:sqlite';
import { getDb } from './db';
import { tx } from './drafts';
import { audit } from './auth/audit';
import { chicagoDay } from './work-sql';
import { DEFAULT_SEARCH_SETTINGS, SEARCH_LIMITS, cleanGroup, cleanPhrase, isCrawler, missWords, phraseKey, readSearchSettings, slugFrom, type SearchSettings } from './search-words';

interface Row { version: number; config: string; updated_by: number | null; updated_at: number }
const stored = (db: DatabaseSync) => db.prepare('SELECT version, config, updated_by, updated_at FROM search_settings WHERE id = 1').get() as Row | undefined;

/** What a search uses. Never throws: an unreadable row is the defaults, so search keeps working. */
export function searchSettings(): SearchSettings {
  try {
    const row = stored(getDb());
    return row ? readSearchSettings(row.config) : DEFAULT_SEARCH_SETTINGS;
  } catch (err) {
    console.error('[search] could not read the settings:', err instanceof Error ? err.message.slice(0, 200) : 'unknown error');
    return DEFAULT_SEARCH_SETTINGS;
  }
}

export function searchSettingsView() {
  const row = stored(getDb());
  const who = row?.updated_by ? (getDb().prepare('SELECT name FROM users WHERE id = ?').get(row.updated_by) as { name: string } | undefined)?.name : undefined;
  return { settings: readSearchSettings(row?.config), version: row?.version ?? 0, changedBy: row ? who || 'Someone who no longer has an account' : null, changedAt: row?.updated_at ?? null };
}

export type SearchChange =
  | { op: 'options'; typo: boolean; log: boolean }
  | { op: 'syn-add'; words: string }
  | { op: 'syn-remove'; index: number }
  | { op: 'pin-add'; words: string; story: string }
  | { op: 'pin-remove'; index: number };
export type SearchSave = { status: 'saved' | 'unchanged' | 'conflict' } | { status: 'invalid'; error: string };

class Refused extends Error {}
const refuse = (error: string): never => { throw new Refused(error); };

function changed(before: SearchSettings, change: SearchChange, db: DatabaseSync): SearchSettings {
  const next: SearchSettings = { ...before, synonyms: [...before.synonyms], pins: [...before.pins] };
  if (change.op === 'options') return { ...next, typo: change.typo, log: change.log };
  if (change.op === 'syn-add') {
    const cleaned = cleanGroup(change.words);
    if (!cleaned.ok) return refuse(cleaned.error);
    if (next.synonyms.length >= SEARCH_LIMITS.groups) return refuse(`There is room for ${SEARCH_LIMITS.groups} groups. Remove one first.`);
    next.synonyms.push(cleaned.group);
  } else if (change.op === 'pin-add') {
    const cleaned = cleanPhrase(change.words, SEARCH_LIMITS.pinChars, SEARCH_LIMITS.pinWords);
    if (!cleaned.ok) return refuse(cleaned.error);
    const slug = slugFrom(change.story);
    if (!slug || !db.prepare("SELECT 1 FROM stories WHERE slug = ? AND status = 'live' AND draft = 0").get(slug)) return refuse('Choose a story that is on the site now.');
    if (next.pins.some((p) => phraseKey(p.words) === phraseKey(cleaned.value))) return refuse('Those words already show a story first. Remove that one first.');
    if (next.pins.length >= SEARCH_LIMITS.pins) return refuse(`There is room for ${SEARCH_LIMITS.pins} of these. Remove one first.`);
    next.pins.push({ words: cleaned.value, slug });
  } else {
    const list = change.op === 'syn-remove' ? next.synonyms : next.pins;
    if (!Number.isInteger(change.index) || change.index < 0 || change.index >= list.length) return refuse('That entry is no longer there.');
    list.splice(change.index, 1);
  }
  return next;
}

/** One change, version-checked. The audit entry names the changed fields only, never a word. */
export function saveSearch(change: SearchChange, expected: number, userId: number, ip: string): SearchSave {
  if (!Number.isSafeInteger(expected) || expected < 0) return { status: 'invalid', error: 'Reload the page before saving.' };
  try {
    const result = tx((): SearchSave => {
      const db = getDb();
      const row = stored(db);
      if ((row?.version ?? 0) !== expected) return { status: 'conflict' };
      const before = readSearchSettings(row?.config);
      const next = changed(before, change, db);
      const fields = (['typo', 'log', 'synonyms', 'pins'] as const).filter((k) => JSON.stringify(before[k]) !== JSON.stringify(next[k]));
      if (!fields.length) return { status: 'unchanged' };
      // What a later release keeps here and this one does not know stays.
      let kept: Record<string, unknown> = {};
      try {
        const old = JSON.parse(row?.config ?? '{}');
        if (old && typeof old === 'object' && !Array.isArray(old)) kept = old;
      } catch { /* a damaged row is replaced */ }
      db.prepare('INSERT INTO search_settings (id, config, version, updated_by, updated_at) VALUES (1, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET config = excluded.config, version = excluded.version, updated_by = excluded.updated_by, updated_at = excluded.updated_at')
        .run(JSON.stringify({ ...kept, ...next }), expected + 1, userId, Date.now());
      audit('search.update', { userId, target: 'site:search', detail: { version: expected + 1, fields }, ip });
      return { status: 'saved' };
    });
    if (result.status === 'saved' && change.op === 'options' && !change.log) pending.clear();
    return result;
  } catch (err) {
    if (err instanceof Refused) return { status: 'invalid', error: err.message };
    throw err;
  }
}

// ---------- searches that found nothing ----------
// Held in memory and written together a little later, so a search never waits for a write, a flood of made-up searches is
// one short transaction every few seconds, and the table never holds more than 500 rows.

const PENDING_MAX = 200;
const testMs = process.env.STORY_SYNC_TEST === '1' && process.env.SEARCH_LOG_FLUSH_MS !== undefined ? Number(process.env.SEARCH_LOG_FLUSH_MS) : NaN; // test hook
const FLUSH_MS = Number.isFinite(testMs) ? testMs : 5000;
const pending = new Map<string, number>();
let timer: ReturnType<typeof setTimeout> | undefined;

/** Note a search that found nothing. Never throws and never waits. */
export function recordMiss(raw: string, userAgent: string | null, settings: SearchSettings): void {
  try {
    if (!settings.log || isCrawler(userAgent)) return;
    const words = missWords(raw);
    if (!words || (!pending.has(words) && pending.size >= PENDING_MAX)) return;
    pending.set(words, Math.min((pending.get(words) ?? 0) + 1, 1_000_000));
    later();
  } catch { /* a search never fails for this */ }
}

function later(): void {
  if (timer) return;
  timer = setTimeout(() => { timer = undefined; flushMisses(); }, FLUSH_MS);
  timer.unref?.();
}

const cutoff = (now: number) => chicagoDay(now - SEARCH_LIMITS.missDays * 24 * 60 * 60 * 1000);

/** Write what is waiting and drop what is too old or too much. A busy database is tried again later, never waited for. */
export function flushMisses(now = Date.now()): void {
  if (!pending.size) return;
  let db: DatabaseSync;
  try { db = getDb(); } catch { return; }
  try {
    db.exec('PRAGMA busy_timeout = 0');
    db.exec('BEGIN IMMEDIATE');
    try {
      const row = stored(db);
      if (row && readSearchSettings(row.config).log) {
        const day = chicagoDay(now);
        const add = db.prepare('INSERT INTO search_misses (query, count, first_day, last_day) VALUES (?, ?, ?, ?) ON CONFLICT(query) DO UPDATE SET count = count + excluded.count, last_day = excluded.last_day');
        for (const [words, n] of pending) add.run(words, n, day, day);
        // The least asked go first, so a flood of made-up searches pushes out its own, not what many people asked.
        db.prepare('DELETE FROM search_misses WHERE last_day < ?').run(cutoff(now));
        db.prepare('DELETE FROM search_misses WHERE query IN (SELECT query FROM search_misses ORDER BY count DESC, last_day DESC, first_day DESC LIMIT -1 OFFSET ?)').run(SEARCH_LIMITS.missRows);
      }
      db.exec('COMMIT');
      pending.clear();
    } catch (err) {
      try { db.exec('ROLLBACK'); } catch { /* already rolled back */ }
      throw err;
    }
  } catch (err) {
    if (err instanceof Error && /locked|busy/i.test(err.message)) later();
    else {
      pending.clear();
      console.error('[search] could not keep searches that found nothing:', err instanceof Error ? err.message.slice(0, 200) : 'unknown error');
    }
  } finally {
    try { db.exec('PRAGMA busy_timeout = 5000'); } catch { /* the connection is gone */ }
  }
}

/** The daily cleanup: 90 days and no longer, also when nobody searches. */
export function pruneMisses(now = Date.now()): void {
  getDb().prepare('DELETE FROM search_misses WHERE last_day < ?').run(cutoff(now));
}

export interface Miss { query: string; count: number; firstDay: string; lastDay: string }
export function listMisses(now = Date.now()): Miss[] {
  flushMisses(now);
  pruneMisses(now);
  return getDb().prepare('SELECT query, count, first_day AS firstDay, last_day AS lastDay FROM search_misses ORDER BY count DESC, last_day DESC, query LIMIT ?').all(SEARCH_LIMITS.missRows) as unknown as Miss[];
}

/** Remove one row, or all of them (`query` null). The audit entry holds a number, never the words. */
export function clearMisses(query: string | null, userId: number, ip: string): number {
  if (query === null) pending.clear(); else pending.delete(query);
  return tx(() => {
    const done = query === null ? getDb().prepare('DELETE FROM search_misses').run() : getDb().prepare('DELETE FROM search_misses WHERE query = ?').run(query);
    const removed = Number(done.changes);
    if (removed) audit('search.misses_clear', { userId, target: 'site:search', detail: { removed, all: query === null }, ip });
    return removed;
  });
}
