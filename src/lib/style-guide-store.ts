// Reading and saving the style guide (issue #260, migration 069). The rules are in style-guide.ts. A save writes that one
// row and no other.
import { getDb } from './db';
import { tx } from './drafts';
import { audit } from './auth/audit';
import { invalidateStories } from './public-cache';
import { inPlaceWords } from './organization';
import { GUIDE_PARTS, defaultGuide, normalizeGuide, readGuideRow, type Guide, type GuideInput } from './style-guide';

const stored = () => getDb().prepare('SELECT version, config, updated_by, updated_at FROM style_guide WHERE id = 1').get() as { version: number; config: string; updated_by: number | null; updated_at: number } | undefined;

/** The guide in use. Never throws: with nothing saved or nothing readable, it is off. */
export function readGuide(): Guide {
  try { return readGuideRow(stored()?.config, inPlaceWords); } catch { return defaultGuide(inPlaceWords); }
}

/** The guide with its version and who changed it, for the settings screen. */
export function guideView() {
  const row = stored();
  const who = row?.updated_by ? (getDb().prepare('SELECT name FROM users WHERE id = ?').get(row.updated_by) as { name: string } | undefined)?.name : undefined;
  return { guide: readGuideRow(row?.config, inPlaceWords), version: row?.version ?? 0, changedBy: row ? who || 'Someone who no longer has an account' : null, changedAt: row?.updated_at ?? null };
}

export type GuideSave = { status: 'saved' | 'unchanged' | 'conflict' } | { status: 'invalid'; error: string; field: string };

/** Version-checked. The audit entry names what changed, never the words. A suggestion left as it is, is not stored. */
export function saveGuide(input: GuideInput, expected: number, userId: number, ip: string): GuideSave {
  if (!Number.isSafeInteger(expected) || expected < 0) return { status: 'invalid', error: 'Reload the page before saving.', field: '' };
  const result = tx((): GuideSave => {
    const row = stored();
    if ((row?.version ?? 0) !== expected) return { status: 'conflict' };
    const before = readGuideRow(row?.config, inPlaceWords);
    const next = normalizeGuide(input, before);
    if (!next.ok) return { status: 'invalid', error: next.error, field: next.field };
    const after = next.value, fallback = defaultGuide(inPlaceWords);
    const fields = [
      ...(['on', 'publicLink'] as const).filter((k) => before[k] !== after[k]),
      ...GUIDE_PARTS.map((p) => p.key).filter((k) => before.parts[k] !== after.parts[k]),
      ...(JSON.stringify(before.words) !== JSON.stringify(after.words) ? ['words'] : []),
    ];
    if (!fields.length) return { status: 'unchanged' };
    // What this release does not know (a later one added it) is kept.
    let kept: { parts?: Record<string, unknown> } = {};
    try { const old = JSON.parse(row?.config ?? '{}') as unknown; if (old && typeof old === 'object' && !Array.isArray(old)) kept = old as typeof kept; } catch { /* a damaged row is replaced */ }
    const parts: Record<string, unknown> = { ...kept.parts };
    for (const p of GUIDE_PARTS) if (after.parts[p.key] === fallback.parts[p.key]) delete parts[p.key]; else parts[p.key] = after.parts[p.key];
    const config = JSON.stringify({ ...kept, on: after.on, publicLink: after.publicLink, parts, words: after.words });
    getDb().prepare('INSERT INTO style_guide (id, config, version, updated_by, updated_at) VALUES (1, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET config = excluded.config, version = excluded.version, updated_by = excluded.updated_by, updated_at = excluded.updated_at').run(config, expected + 1, userId, Date.now());
    audit('guide.update', { userId, target: 'site:style-guide', detail: { version: expected + 1, fields }, ip });
    return { status: 'saved' };
  });
  if (result.status === 'saved') invalidateStories();
  return result;
}
