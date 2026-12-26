// Saving which features are on (issue #296, migration 068). The rules are in features-rules.ts, the row is read in
// features.ts. A save writes that one row and nothing else: turning a feature off deletes and changes no other data.
import { getDb } from './db';
import { tx } from './drafts';
import { audit } from './auth/audit';
import { invalidateStories } from './public-cache';
import { forgetFeatures, storedFeatures } from './features';
import { FEATURE_KEYS, readFeaturesRow, STARTS_OFF, type FeatureKey } from './features-rules';

export function featuresView() {
  const row = storedFeatures(getDb());
  const who = row?.updated_by ? (getDb().prepare('SELECT name FROM users WHERE id = ?').get(row.updated_by) as { name: string } | undefined)?.name : undefined;
  return { off: readFeaturesRow(row?.config), version: row?.version ?? 0, changedBy: row ? who || 'Someone who no longer has an account' : null, changedAt: row?.updated_at ?? null };
}

export type FeaturesSave = { status: 'saved' | 'unchanged' | 'conflict' } | { status: 'invalid'; error: string };

/** Version-checked. `on` are the features ticked. The audit entry names feature keys only. */
export function saveFeatures(on: readonly string[], expected: number, userId: number, ip: string): FeaturesSave {
  if (!Number.isSafeInteger(expected) || expected < 0) return { status: 'invalid', error: 'Reload the page before saving.' };
  const off = FEATURE_KEYS.filter((k) => !on.includes(k));
  const result = tx((): FeaturesSave => {
    const row = storedFeatures(getDb());
    if ((row?.version ?? 0) !== expected) return { status: 'conflict' };
    const before = readFeaturesRow(row?.config);
    const turnedOff = off.filter((k) => !before.includes(k)), turnedOn = before.filter((k) => !off.includes(k));
    if (!turnedOff.length && !turnedOn.length) return { status: 'unchanged' };
    // What this release does not know (a later one added it) is kept.
    let kept: Record<string, unknown> = {}, unknown: unknown[] = [], unknownOn: unknown[] = [];
    try {
      const old = JSON.parse(row?.config ?? '{}') as Record<string, unknown>;
      if (old && typeof old === 'object' && !Array.isArray(old)) kept = old;
      if (Array.isArray(kept.off)) unknown = kept.off.filter((k) => !FEATURE_KEYS.includes(k as FeatureKey));
      if (Array.isArray(kept.on)) unknownOn = kept.on.filter((k) => !FEATURE_KEYS.includes(k as FeatureKey));
    } catch { /* a damaged row is replaced */ }
    getDb().prepare('INSERT INTO feature_settings (id, config, version, updated_by, updated_at) VALUES (1, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET config = excluded.config, version = excluded.version, updated_by = excluded.updated_by, updated_at = excluded.updated_at')
      .run(JSON.stringify({ ...kept, off: [...off, ...unknown], on: [...STARTS_OFF.filter((k) => !off.includes(k)), ...unknownOn] }), expected + 1, userId, Date.now());
    audit('features.update', { userId, target: 'site:features', detail: { version: expected + 1, turnedOff, turnedOn }, ip });
    return { status: 'saved' };
  });
  if (result.status === 'saved') {
    forgetFeatures();
    invalidateStories();
  }
  return result;
}
