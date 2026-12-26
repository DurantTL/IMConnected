// The "Google and sharing" settings (issue #264, migration 075): the only reader and writer.
import { getDb } from './db';
import { tx } from './drafts';
import { audit } from './auth/audit';
import { invalidateStories } from './public-cache';
import { readRobotsChoice, type RobotsChoice } from './robots';

interface Row { version: number; config: string; updated_at: number }
const stored = () => getDb().prepare('SELECT version, config, updated_at FROM google_settings WHERE id = 1').get() as Row | undefined;

/** What robots.txt says. Throws when the table can't be read (the route then answers 503). */
export const robotsChoice = (): RobotsChoice => readRobotsChoice(stored()?.config);

export function googleSettingsView() {
  const row = stored();
  return { choice: readRobotsChoice(row?.config), version: row?.version ?? 0 };
}

export type GoogleSave = { status: 'saved' | 'unchanged' | 'conflict' | 'invalid' };

/** Version-checked. The audit entry names the changed fields only. */
export function saveGoogleSettings(next: RobotsChoice, expected: number, userId: number, ip: string): GoogleSave {
  if (!Number.isSafeInteger(expected) || expected < 0) return { status: 'invalid' };
  const result = tx((): GoogleSave => {
    const row = stored();
    if ((row?.version ?? 0) !== expected) return { status: 'conflict' };
    const before = readRobotsChoice(row?.config);
    const fields = (['training', 'aiSearch'] as const).filter((k) => before[k] !== next[k]);
    if (!fields.length) return { status: 'unchanged' };
    // What a later release keeps here and this one does not know stays.
    let kept: Record<string, unknown> = {};
    try {
      const old = JSON.parse(row?.config ?? '{}');
      if (old && typeof old === 'object' && !Array.isArray(old)) kept = old;
    } catch { /* replaced */ }
    getDb()
      .prepare('INSERT INTO google_settings (id, config, version, updated_by, updated_at) VALUES (1, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET config = excluded.config, version = excluded.version, updated_by = excluded.updated_by, updated_at = excluded.updated_at')
      .run(JSON.stringify({ ...kept, training: next.training, aiSearch: next.aiSearch }), expected + 1, userId, Date.now());
    audit('google.update', { userId, target: 'google_settings', ip, detail: { fields, version: expected + 1 } });
    return { status: 'saved' };
  });
  if (result.status === 'saved') invalidateStories();
  return result;
}
