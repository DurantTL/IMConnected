// Saving the section definitions (issue #187, migration 057). The rules live in section-settings.ts. Writes one settings
// row and nothing else: never a story or draft row, and never the saved website menu or home page layout.
import { getDb } from './db';
import fs from 'node:fs';
import { tx } from './drafts';
import { audit } from './auth/audit';
import { invalidateStories } from './public-cache';
import type { Section } from './site';
import { forgetSections, sectionsFor } from './sections';
import { normalizeSections, readableSections, sectionChanges, sectionsJsonKeeping, unknownSectionKeys, type SectionChange, type SectionInput } from './section-settings';

const row = () => getDb().prepare('SELECT version,data FROM section_settings WHERE id=1').get() as { version: number; data: string } | undefined;

/** The saved definitions and their version, read straight from the database (never the in-memory copy). */
export function readSectionSettings(): { version: number; sections: readonly Section[] } {
  const r = row();
  return r ? { version: r.version, sections: readableSections(r.data) } : { version: 0, sections: sectionsFor(true) };
}

/** A word already used as a story address is not given to a new category. */
const addressTaken = (key: string) => !!getDb().prepare('SELECT 1 FROM stories WHERE slug=? UNION ALL SELECT 1 FROM drafts WHERE slug=? LIMIT 1').get(key, key);

/** What a form would save, without saving it. Throws a sentence for anything that cannot be saved. */
export function planSections(input: readonly SectionInput[]): { sections: Section[]; changes: SectionChange[] } {
  const current = readSectionSettings().sections;
  // A new category never takes the address of a section a newer version added.
  const newer = unknownSectionKeys(row()?.data);
  const next = normalizeSections(input, current, (key) => newer.includes(key) || addressTaken(key));
  return { sections: next, changes: sectionChanges(current, next) };
}

/** Tests only: wait while the file named by SECTIONS_TEST_SAVE_HOLD exists, so a second server process can save first. */
function holdForTest(): void {
  const file = process.env.STORY_SYNC_TEST === '1' ? process.env.SECTIONS_TEST_SAVE_HOLD : undefined;
  for (let i = 0; file && i < 200 && fs.existsSync(file); i++) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
}

/** 'conflict' on a stale version, 'unchanged' when nothing differs (no version bump, no audit entry), else 'saved'. */
export function saveSections(input: readonly SectionInput[], expected: number, userId: number, ip: string): 'saved' | 'unchanged' | 'conflict' {
  if (!Number.isSafeInteger(expected) || expected < 0) throw new Error('Reload the page before saving.');
  holdForTest();
  const result = tx((): 'saved' | 'unchanged' | 'conflict' => {
    if ((row()?.version ?? 0) !== expected) return 'conflict';
    const { sections, changes } = planSections(input);
    if (!changes.length) return 'unchanged';
    getDb().prepare('INSERT INTO section_settings(id,version,data,updated_at) VALUES(1,?,?,?) ON CONFLICT(id) DO UPDATE SET version=excluded.version,data=excluded.data,updated_at=excluded.updated_at').run(expected + 1, sectionsJsonKeeping(row()?.data, sections), Date.now());
    audit('sections.update', { userId, target: 'site:sections', detail: { version: expected + 1, changed: [...new Set(changes.map((c) => c.field))] }, ip });
    return 'saved';
  });
  if (result === 'saved') { forgetSections(); invalidateStories(); }
  return result;
}
