// Rows that a section change left needing a touch (issue #188). No store or cache imports: the database opener uses it.
import type { DatabaseSync } from 'node:sqlite';
import { draftExtraSql } from './site';
import { readAdditionalSections, settleSections, splitAdditionalSections } from './sections';

/**
 * A story's `rev` moved for a reason that is not a link: both kinds' open "link existing stories" steps that were current
 * stay current, so an Undo still works (as carryOtherKind() does when one kind links). Same transaction.
 */
export function carryLinkRevs(db: DatabaseSync, slug: string, rev: number): void {
  db.prepare('UPDATE profile_link_items SET rev = rev + 1 WHERE slug = ? AND rev = ? AND batch_id IN (SELECT id FROM profile_link_batches WHERE undone_at IS NULL)').run(slug, rev);
}

interface Row { id: number; slug: string | null; rev?: number; section: string; area: string | null; additional_sections: string; extra_sections: string | null; inherited: string }

const ADDED = 'SELECT key FROM added_sections';
const RETIRED = 'SELECT key FROM added_sections WHERE retired_at IS NOT NULL';
/** A row that names a retired section, or keeps an added one in the column meant for the original four. */
const needs = (extra: string) => `section IN (${RETIRED}) OR EXISTS (SELECT 1 FROM json_each(additional_sections) WHERE value IN (${ADDED})) OR EXISTS (SELECT 1 FROM json_each(${extra}) WHERE value IN (${RETIRED}))`;

/**
 * An earlier release, run after a rollback, can leave a key of this release in `additional_sections` (a restored draft
 * version) or file a draft under a retired section. Put those rows right. Run once when the database is opened; it only
 * reads when there is nothing to do, and running it again changes nothing. Keys from a newer release are left alone.
 */
export function tidySections(db: DatabaseSync): number {
  if (!db.prepare('SELECT 1 FROM added_sections LIMIT 1').get()) return 0;
  const find = {
    stories: `SELECT id, slug, rev, section, area, additional_sections, extra_sections, extra_sections AS inherited FROM stories WHERE ${needs('extra_sections')}`,
    drafts: `SELECT id, slug, section, area, additional_sections, extra_sections, ${draftExtraSql('drafts')} AS inherited FROM drafts WHERE ${needs("COALESCE(extra_sections, '[]')")}`,
  };
  if (!db.prepare(find.stories).get() && !db.prepare(find.drafts).get()) return 0;
  let changed = 0;
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const table of ['stories', 'drafts'] as const) {
      const update = db.prepare(`UPDATE ${table} SET section = ?, area = ?, additional_sections = ?, extra_sections = ?${table === 'stories' ? ', rev = rev + 1' : ''} WHERE id = ?`);
      for (const r of db.prepare(find[table]).all() as unknown as Row[]) {
        const listed = readAdditionalSections(r.additional_sections, r.inherited);
        const next = settleSections(db, { section: r.section, area: r.area ?? '', additionalSections: listed });
        const [builtIn, extra] = splitAdditionalSections(next.additionalSections ?? []);
        // A draft that said nothing about added sections still says nothing, unless there is now something to say.
        const keepUnset = table === 'drafts' && r.extra_sections === null && readAdditionalSections(r.additional_sections, '[]').length === JSON.parse(builtIn).length && extra === '[]';
        update.run(next.section, table === 'stories' ? next.area || null : next.area ?? '', builtIn, keepUnset ? null : extra, r.id);
        if (table === 'stories') carryLinkRevs(db, r.slug!, r.rev!);
        changed++;
      }
    }
    db.exec('COMMIT');
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* already rolled back */ }
    throw err;
  }
  return changed;
}
