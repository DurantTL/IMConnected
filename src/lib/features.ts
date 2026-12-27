// Which features are on (issue #296): the one module that reads the feature_settings row. Everything else asks
// featureOn('events') (or one of the helpers here, which all ask it). No row, or an unreadable one, is what a new site has:
// everything on except the features that start off.
//
// Like organization.ts, the row is read on its own read-only connection, kept one second and cleared at once by a save
// in this process. Explicit .ts imports: permissions.ts uses this one and tests load that straight from source.
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { dataDir } from './db/db-core.mjs';
import { CONTENT_TYPES, isContentType, TYPE_FEATURE, TYPE_SQL, type ContentType } from './content-types.ts';
import { FEATURE_KEYS, FEATURES, pathIsOff, readFeaturesRow, STARTS_OFF, type FeatureEntry, type FeatureKey } from './features-rules.ts';

export type { FeatureKey };

const TTL_MS = 1000;
let cache: { at: number; raw: string | null; off: readonly FeatureKey[] } | undefined;
const listeners = new Set<() => void>();
/** Called when the saved choices are seen to have changed (the page cache clears itself). */
export const onFeaturesChanged = (fn: () => void) => { listeners.add(fn); };
/** Read again on the next request. The save calls this. */
export const forgetFeatures = () => { if (cache) cache.at = 0; };

export const storedFeatures = (db: DatabaseSync) =>
  db.prepare('SELECT version, config, updated_by, updated_at FROM feature_settings WHERE id = 1').get() as { version: number; config: string; updated_by: number | null; updated_at: number } | undefined;

function peek(): string {
  const file = path.join(dataDir(), 'imconnected.db');
  if (!fs.existsSync(file)) return '';
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    db.exec('PRAGMA busy_timeout = 50;'); // this read blocks the whole server, so a locked database is not waited for
    return storedFeatures(db)?.config ?? '';
  } catch (err) {
    if (err instanceof Error && /no such table/i.test(err.message)) return '';
    throw err;
  } finally {
    db?.close();
  }
}

/** The features turned off. Never throws: with nothing saved or nothing readable, those that start off. */
export function featuresOff(): readonly FeatureKey[] {
  const now = Date.now();
  if (cache && now - cache.at < TTL_MS && now >= cache.at) return cache.off;
  let raw: string;
  try {
    raw = peek();
  } catch {
    // Keep what was last read: a moment's lock must not bring back what was turned off.
    if (!cache) cache = { at: now, raw: null, off: STARTS_OFF };
    cache.at = now;
    return cache.off;
  }
  if (cache && cache.raw === raw) { cache.at = now; return cache.off; }
  const changed = !!cache;
  cache = { at: now, raw, off: readFeaturesRow(raw) };
  if (changed) for (const fn of listeners) fn();
  return cache.off;
}

export const featureOn = (key: FeatureKey): boolean => !featuresOff().includes(key);

export const sitePathOff = (pathname: string): boolean => pathIsOff(pathname, featuresOff(), 'site');
export const adminPathOff = (pathname: string): boolean => pathIsOff(pathname, featuresOff(), 'admin');
export const actionOff = (action: string): boolean => {
  const off = featuresOff();
  return off.length > 0 && (FEATURES as readonly FeatureEntry[]).some((f) => !!f.actions?.includes(action) && off.includes(f.key as FeatureKey));
};

// ---------- announcements and events: a type of content, not only a screen ----------
export type NoticeKind = 'announcement' | 'event';
const KIND_FEATURE = { announcement: 'announcements', event: 'events' } as const;
/** Is this type of content on? A story (and anything this release does not know) always is. */
export const kindOn = (kind: string | null | undefined): boolean => (kind === 'announcement' || kind === 'event' ? featureOn(KIND_FEATURE[kind]) : isContentType(kind) ? featureOn(TYPE_FEATURE[kind]) : true);
/** The content types (issue #259) that are off. */
export const offTypes = (): ContentType[] => CONTENT_TYPES.filter((t) => !featureOn(TYPE_FEATURE[t]));
export const offKinds = (): NoticeKind[] => (['announcement', 'event'] as const).filter((k) => !kindOn(k));

/** SQL leaving out rows of a type that is off ('' when none is): `alias` is the table's, with its dot. Constant words only. */
export function hiddenKindSql(alias = ''): string {
  const types = offTypes();
  return offKinds().map((k) => ` AND (CASE WHEN json_valid(${alias}announcement) THEN json_extract(${alias}announcement, '$.kind') END) IS NOT '${k}'`).join('')
    + (types.length ? ` AND (${TYPE_SQL(alias)}) NOT IN (${types.map((t) => `'${t}'`).join(', ')})` : '');
}

/** After a type's name in the dashboard's lists, so a hidden item is found and understood. */
export const kindOffNote = (kind: string): string => (kindOn(kind) ? '' : ' (turned off)');

export { FEATURE_KEYS };
