// Saving the section definitions (issue #187, migration 057; added sections, migration 058). The rules live in
// section-settings.ts. A save writes the definitions and nothing else: never a story or draft row, and never the saved
// website menu or home page layout. Adding and retiring sections is section-lifecycle.ts.
import { getDb } from './db';
import fs from 'node:fs';
import { tx } from './drafts';
import { audit } from './auth/audit';
import { invalidateStories } from './public-cache';
import type { Section } from './site';
import { forgetSections, readStored, sectionsFor, type AddedRow } from './sections';
import { normalizeSections, sectionChanges, sectionsJson, sectionsJsonKeeping, unknownSectionKeys, type SectionChange, type SectionInput } from './section-settings';

const row = () => getDb().prepare('SELECT version,data FROM section_settings WHERE id=1').get() as { version: number; data: string } | undefined;

export const addedRows = () => getDb().prepare('SELECT key,data,position,retired_at,replaced_by,area_map FROM added_sections ORDER BY position,key').all() as unknown as AddedRow[];

/** The saved definitions and their version, read straight from the database (never the in-memory copy). */
export function readSectionSettings(): { version: number; sections: readonly Section[] } {
  const r = row();
  return { version: r?.version ?? 0, sections: readStored(r?.data ?? '', addedRows()).list };
}

/** A word already used as a story address is not given to a new category. */
export const addressTaken = (key: string) => !!getDb().prepare('SELECT 1 FROM stories WHERE slug=? UNION ALL SELECT 1 FROM drafts WHERE slug=? LIMIT 1').get(key, key);

/** What a form would save, without saving it. Throws a sentence for anything that cannot be saved. */
export function planSections(input: readonly SectionInput[]): { sections: Section[]; changes: SectionChange[] } {
  const current = readSectionSettings().sections;
  // A new category never takes the address of a section a newer version added.
  const newer = [...unknownSectionKeys(row()?.data), ...addedRows().map((r) => r.key)]; // retired keys included
  const next = normalizeSections(input, current, (key) => newer.includes(key) || addressTaken(key));
  return { sections: next, changes: sectionChanges(current, next) };
}

/** The one version of everything about sections. Call inside a transaction, with the version already checked. */
export function writeSettings(version: number, data?: string): void {
  const keep = data ?? row()?.data ?? sectionsJson(DEFAULT_SECTION_LIST());
  getDb().prepare('INSERT INTO section_settings(id,version,data,updated_at) VALUES(1,?,?,?) ON CONFLICT(id) DO UPDATE SET version=excluded.version,data=excluded.data,updated_at=excluded.updated_at').run(version, keep, Date.now());
}
export const currentVersion = (): number => row()?.version ?? 0;
export const addedJson = (s: Section) => JSON.stringify({ label: s.label, short: s.short, blurb: s.blurb, submittable: s.submittable, areaRequired: !!s.areaRequired, areas: (s.areas ?? []).map((a) => ({ key: a.key, label: a.label, hidden: !!a.hidden })) });
/** With nothing saved, the built-in list is what gets written beside the first added or retired section. */
const DEFAULT_SECTION_LIST = () => sectionsFor(true);

/** Tests only: wait while the file named by SECTIONS_TEST_SAVE_HOLD exists, so a second server process can save first. */
export function holdForTest(): void {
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
    writeSettings(expected + 1, sectionsJsonKeeping(row()?.data, sections.filter((s) => !s.added)));
    // Added sections are kept apart (an older release's save cannot delete them), with their place in the whole list.
    const added = getDb().prepare('UPDATE added_sections SET data=?, position=? WHERE key=? AND retired_at IS NULL');
    sections.forEach((s, at) => { if (s.added) added.run(addedJson(s), at, s.key); });
    audit('sections.update', { userId, target: 'site:sections', detail: { version: expected + 1, changed: [...new Set(changes.map((c) => c.field))] }, ip });
    return 'saved';
  });
  if (result === 'saved') { forgetSections(); invalidateStories(); }
  return result;
}
