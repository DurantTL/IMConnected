// The CURRENT organization details (issue #255): the one module that reads and writes the organization_settings row, and
// the one that says what day and time it is for this organization. No row, or an unreadable one, is exactly the
// defaults in site.ts.
//
// Like sections.ts, the row is read on its own read-only connection (asking never creates, migrates or adopts a
// database), kept in memory for one second and cleared at once by a save in this process. Explicit .ts imports: the
// pure date modules use this one and tests load them straight from source.
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { dataDir } from './db/db-core.mjs';
import { DEFAULT_ORGANIZATION, placeWords, readOrganizationRow, type Organization } from './organization-rules.ts';

export type { Organization };

const TTL_MS = 1000;
/** `raw` is null when the last read failed and nothing had been read before. */
let cache: { at: number; raw: string | null; value: Organization } | undefined;
const listeners = new Set<() => void>();
/** Called when the saved details are seen to have changed (the page cache clears itself). */
export const onOrganizationChanged = (fn: () => void) => { listeners.add(fn); };
/** Read again on the next request. The save calls this. */
export const forgetOrganization = () => { if (cache) cache.at = 0; };

function peek(): string {
  const file = path.join(dataDir(), 'imconnected.db');
  if (!fs.existsSync(file)) return '';
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    db.exec('PRAGMA busy_timeout = 50;'); // this read blocks the whole server, so a locked database is not waited for
    return storedOrganization(db)?.config ?? '';
  } catch (err) {
    if (err instanceof Error && /no such table/i.test(err.message)) return '';
    throw err;
  } finally {
    db?.close();
  }
}

/** The details in use. Never throws: with nothing saved or nothing readable, the defaults. */
export function organization(): Organization {
  const now = Date.now();
  if (cache && now - cache.at < TTL_MS && now >= cache.at) return cache.value;
  let raw: string;
  try {
    raw = peek();
  } catch {
    // Keep what was last read: a moment's lock must not put the old name or time zone back.
    if (!cache) cache = { at: now, raw: null, value: DEFAULT_ORGANIZATION };
    cache.at = now;
    return cache.value;
  }
  if (cache && cache.raw === raw) { cache.at = now; return cache.value; }
  const changed = !!cache;
  cache = { at: now, raw, value: raw ? readOrganizationRow(raw) : DEFAULT_ORGANIZATION };
  if (changed) for (const fn of listeners) fn();
  return cache.value;
}
/** For pages that are also built ahead of time: the build never opens the database, so they are built with the defaults. */
export const organizationFor = (prerendered: boolean): Organization => (prerendered ? DEFAULT_ORGANIZATION : organization());
/** A label of the site's own, with "church" said the organization's way. Never pass it anything a person typed. */
export const inPlaceWords = (text: string): string => placeWords(text, organization());

// ---------- the row (organization-store.ts adds the transaction, the audit entry and the cache) ----------
export const storedOrganization = (db: DatabaseSync) =>
  db.prepare('SELECT version, config, updated_by, updated_at FROM organization_settings WHERE id = 1').get() as { version: number; config: string; updated_by: number | null; updated_at: number } | undefined;
export function writeOrganization(db: DatabaseSync, config: string, version: number, userId: number): void {
  db.prepare('INSERT INTO organization_settings (id, config, version, updated_by, updated_at) VALUES (1, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET config = excluded.config, version = excluded.version, updated_by = excluded.updated_by, updated_at = excluded.updated_at').run(config, version, userId, Date.now());
}

// ---------- the organization's time zone ----------
// Stored moments are never changed and a day stored as text ("2027-03-04") never moves: the zone only says which day a
// moment falls on, when a day begins, and what a clock there reads.
const formats = new Map<string, Intl.DateTimeFormat>();
function format(key: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const zone = organization().timeZone;
  let f = formats.get(`${zone} ${key}`);
  if (!f) formats.set(`${zone} ${key}`, (f = new Intl.DateTimeFormat('en-US', { ...options, timeZone: zone })));
  return f;
}
/** A moment as written in the organization's zone, in en-US. */
export const inZone = (ms: number, options: Intl.DateTimeFormatOptions): string => format(JSON.stringify(options), options).format(new Date(ms));

/** What a clock there reads. */
export function zoneParts(ms: number): { y: number; mo: number; d: number; h: number; mi: number } {
  const f = format('parts', { hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  const p = Object.fromEntries(f.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { y: Number(p.year), mo: Number(p.month), d: Number(p.day), h: Number(p.hour) % 24, mi: Number(p.minute) };
}
/** The day there, as YYYY-MM-DD. */
export function zoneDay(ms: number = Date.now()): string {
  const p = zoneParts(ms);
  return `${String(p.y).padStart(4, '0')}-${String(p.mo).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`;
}
/** The first moment of a day there, in ms (not always midnight: some zones skip it). */
export function dayStartMs(day: string): number {
  const base = Date.parse(`${day}T00:00:00Z`);
  let before = base - 48 * 3_600_000, on = base + 48 * 3_600_000;
  while (on - before > 1000) {
    const mid = before + Math.floor((on - before) / 2000) * 1000;
    if (zoneDay(mid) < day) before = mid;
    else on = mid;
  }
  return on;
}

const namePart = (ms: number, timeZoneName: 'long' | 'short' | 'longGeneric' | 'shortGeneric'): string =>
  format(timeZoneName, { timeZoneName }).formatToParts(new Date(ms)).find((p) => p.type === 'timeZoneName')?.value ?? organization().timeZone;
/** "Central Time", "Japan Standard Time": the zone in words, whatever the season. */
export const zoneWords = (): string => namePart(Date.now(), 'longGeneric');
/** "CT". */
export const zoneShortWords = (): string => namePart(Date.now(), 'shortGeneric');
/** "CST" or "CDT" at that moment. */
export const zoneAbbreviation = (ms: number): string => namePart(ms, 'short');
/** Whether the clock reading at `ms` happens twice (the hour repeated when clocks go back). */
export function clockRepeats(ms: number): boolean {
  const wall = (t: number) => JSON.stringify(zoneParts(t));
  return [1_800_000, 3_600_000].some((step) => wall(ms - step) === wall(ms) || wall(ms + step) === wall(ms));
}
