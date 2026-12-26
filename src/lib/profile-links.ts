// "Link existing stories" for author profiles (issue #184) and church and school entries (issue #185): an administrator links
// live stories whose typed text (author or church) is exactly one of the entry's names (spaces at the ends aside), after a
// preview, at most LINK_BATCH at a time, and can undo each step. Only the link column (and `rev`, which every write must
// bump) changes: never the text, the date, the order, updated_at or edited_at. edited_at marks a person's change to a story's
// CONTENT (the import script then leaves the story alone); the link is not content, every other writer keeps it, and setting
// it would freeze an archive story and move it in the "Recently edited" sort.
import { getDb } from './db';
import { audit } from './auth/audit';
import { invalidateStories } from './public-cache';
import { userMay } from './draft-access';
import type { GlobalAction } from './permissions';
import type { ProfileKind } from './profile-store';
import { readStoredStoryBlocks } from './story-blocks';
import { bylineKey, sameByline } from './byline';

export const LINK_BATCH = 50;
export const LINK_SKIPPED_SHOWN = 100;

export type SkipReason = 'other_profile' | 'not_live' | 'open_draft' | 'modules' | 'changed';
export const skipText = (other: string, choose: string): Record<SkipReason, string> => ({
  other_profile: `Already linked to another ${other}. Change it in that story’s draft if that is wrong.`,
  not_live: 'Not on the site.',
  open_draft: `Has changes in an open draft. Choose the ${choose} in that draft instead.`,
  modules: 'Uses modules from a newer version of the site, so it is left alone.',
  changed: 'Changed since the preview. Preview again.',
});

/** What one kind of entry links by. `column` and `field` are fixed names from this repository, never input. */
export interface LinkSpec<P extends { id: number; updatedAt: number }> {
  kind: ProfileKind;
  column: 'author_id' | 'church_id';
  field: 'author' | 'church';
  permission: GlobalAction;
  /** Who may do it, for the refusal message and the audit action prefix. */
  audit: 'author' | 'church';
  get: (id: number) => P | null;
  list: () => P[];
  names: (p: P) => string[];
}

/** `typed` is the story's author or church text. */
export interface LinkStory { slug: string; title: string; typed: string; date: string; rev: number }
export interface LinkPreview<P = unknown> {
  eligible: LinkStory[];
  /** All that could be linked, beyond the ones listed. */
  total: number;
  skipped: (LinkStory & { reason: SkipReason })[];
  skippedTotal: number;
  already: number;
  /** Other entries that answer to one of the same names: the administrator must tell the people apart. */
  sameName: P[];
}

type Row = { slug: string; title: string; typed: string; date: string; rev: number; linked: number | null; status: string; draft: number; story_blocks: string | null };
const openDraft = (slug: string) => !!getDb().prepare("SELECT 1 FROM drafts WHERE slug = ? AND status IN ('new', 'in_review')").get(slug);
const story = (r: Row): LinkStory => ({ slug: r.slug, title: r.title, typed: r.typed, date: r.date, rev: Number(r.rev) });

export type ApplyResult =
  | { ok: true; linked: number; skipped: { slug: string; reason: SkipReason }[]; batch: number | null }
  | { ok: false; message: string };
export interface Batch { id: number; createdAt: number; stories: number; undoneAt: number | null }
export type UndoResult = { ok: true; unlinked: number; open: number; changed: number } | { ok: false; message: string };

export function profileLinks<P extends { id: number; updatedAt: number }>(spec: LinkSpec<P>) {
  const { kind, column, field } = spec;
  // A story may have no church at all (NULL).
  const COLUMNS = `slug, title, COALESCE(${field}, '') AS typed, date, rev, ${column} AS linked, status, draft, story_blocks`;

  /** Why this story (whose text matches) can't be linked now, 'already' when it is, or null when it can. */
  function skip(r: Row, id: number): SkipReason | 'already' | null {
    if (Number(r.linked) === id) return 'already';
    if (r.status !== 'live' || Number(r.draft) === 1) return 'not_live';
    if (r.linked && spec.get(Number(r.linked))) return 'other_profile';
    if (openDraft(r.slug)) return 'open_draft';
    if (readStoredStoryBlocks(r.story_blocks) === null) return 'modules';
    return null;
  }

  /**
   * Linking changes only the link, but every write bumps a story's `rev`, which is what undo compares. So the other kind's open
   * steps that were current just before move along with it, and linking a church never makes an author step look edited (or the
   * other way round). A step of the same kind, or one a real change already made stale, is left alone. Same transaction.
   */
  function carryOtherKind(slug: string, rev: number): void {
    getDb().prepare('UPDATE profile_link_items SET rev = rev + 1 WHERE slug = ? AND rev = ? AND batch_id IN (SELECT id FROM profile_link_batches WHERE kind <> ? AND undone_at IS NULL)').run(slug, rev, kind);
  }

  function preview(p: P): LinkPreview<P> {
    const names = spec.names(p);
    const out: LinkPreview<P> = { eligible: [], total: 0, skipped: [], skippedTotal: 0, already: 0, sameName: spec.list().filter((o) => o.id !== p.id && spec.names(o).some((n) => sameByline(n, names))) };
    for (const r of getDb().prepare(`SELECT ${COLUMNS} FROM stories ORDER BY date DESC, published_at DESC, slug`).all() as Row[]) {
      if (!sameByline(r.typed, names)) continue;
      const why = skip(r, p.id);
      if (why === 'already') out.already++;
      else if (why === null) { out.total++; if (out.eligible.length < LINK_BATCH) out.eligible.push(story(r)); }
      else { out.skippedTotal++; if (out.skipped.length < LINK_SKIPPED_SHOWN) out.skipped.push({ ...story(r), reason: why }); }
    }
    return out;
  }

  /** Link the ticked stories. Everything is checked again inside the transaction, against the revision the preview showed. */
  function apply(userId: number, id: number, version: number, picked: { slug: string; rev: number }[], ip?: string): ApplyResult {
    if (!userMay(userId, spec.permission)) return { ok: false, message: 'You don’t have permission to link existing stories.' };
    if (!picked.length) return { ok: false, message: 'Tick at least one story to link.' };
    if (picked.length > LINK_BATCH) return { ok: false, message: `Link at most ${LINK_BATCH} stories at a time.` };
    const db = getDb();
    const skipped: { slug: string; reason: SkipReason }[] = [];
    let linked = 0, batch: number | null = null;
    db.exec('BEGIN IMMEDIATE');
    try {
      const p = spec.get(id);
      if (!p || p.updatedAt !== version) { db.exec('ROLLBACK'); return { ok: false, message: 'The profile changed since the preview, so nothing was linked. Preview again.' }; }
      const names = spec.names(p).map(bylineKey);
      for (const one of picked) {
        const r = db.prepare(`SELECT ${COLUMNS} FROM stories WHERE slug = ?`).get(one.slug) as Row | undefined;
        const why = !r || Number(r.rev) !== one.rev || !names.includes(bylineKey(r.typed)) ? 'changed' : skip(r, id);
        if (why === 'already') continue;
        if (why) { skipped.push({ slug: one.slug, reason: why }); continue; }
        if (batch === null) batch = Number(db.prepare("INSERT INTO profile_link_batches (kind, profile_id, created_by, created_at) VALUES (?, ?, ?, ?)").run(kind, id, userId, Date.now()).lastInsertRowid);
        db.prepare(`UPDATE stories SET ${column} = ?, rev = rev + 1 WHERE slug = ?`).run(id, one.slug);
        carryOtherKind(one.slug, one.rev);
        // A closed draft keeps no choice of its own, so publishing it again keeps the story's link.
        db.prepare(`UPDATE drafts SET ${column} = NULL WHERE slug = ? AND status IN ('published', 'rejected')`).run(one.slug);
        db.prepare('INSERT INTO profile_link_items (batch_id, slug, rev) SELECT ?, slug, rev FROM stories WHERE slug = ?').run(batch, one.slug);
        linked++;
      }
      if (batch !== null) audit(`${spec.audit}.link`, { userId, target: `${kind}:${id}`, ip, detail: { batch, linked, skipped: skipped.length } });
      db.exec('COMMIT');
    } catch (err) {
      try { db.exec('ROLLBACK'); } catch { /* already rolled back */ }
      throw err;
    }
    if (linked) invalidateStories();
    return { ok: true, linked, skipped, batch };
  }

  function batches(id: number): Batch[] {
    return (getDb().prepare("SELECT b.id, b.created_at, b.undone_at, (SELECT COUNT(*) FROM profile_link_items i WHERE i.batch_id = b.id) AS n FROM profile_link_batches b WHERE b.kind = ? AND b.profile_id = ? ORDER BY b.id DESC LIMIT 20").all(kind, id) as { id: number; created_at: number; undone_at: number | null; n: number }[])
      .map((r) => ({ id: Number(r.id), createdAt: Number(r.created_at), stories: Number(r.n), undoneAt: r.undone_at === null ? null : Number(r.undone_at) }));
  }

  /**
   * Take back one step. Only a story exactly as that step left it is unlinked: one changed since (its link may be one a
   * person or a newer step made) is left and counted, and one with an open draft is left for its editor, to undo later.
   */
  function undo(userId: number, id: number, batchId: number, ip?: string): UndoResult {
    if (!userMay(userId, spec.permission)) return { ok: false, message: 'You don’t have permission to undo linking.' };
    const db = getDb();
    let unlinked = 0, open = 0, changed = 0;
    db.exec('BEGIN IMMEDIATE');
    try {
      const b = db.prepare('SELECT undone_at FROM profile_link_batches WHERE id = ? AND kind = ? AND profile_id = ?').get(batchId, kind, id) as { undone_at: number | null } | undefined;
      if (!b || b.undone_at !== null) { db.exec('ROLLBACK'); return { ok: false, message: 'That step was already undone or is gone.' }; }
      for (const { slug, rev } of db.prepare('SELECT slug, rev FROM profile_link_items WHERE batch_id = ?').all(batchId) as { slug: string; rev: number }[]) {
        const r = db.prepare(`SELECT ${column} AS linked, rev FROM stories WHERE slug = ?`).get(slug) as { linked: number | null; rev: number } | undefined;
        if (!r || Number(r.linked) !== id) continue; // already unlinked
        if (openDraft(slug)) { open++; continue; }
        if (Number(r.rev) !== Number(rev)) { changed++; continue; }
        db.prepare(`UPDATE stories SET ${column} = NULL, rev = rev + 1 WHERE slug = ?`).run(slug);
        carryOtherKind(slug, Number(r.rev));
        db.prepare(`UPDATE drafts SET ${column} = NULL WHERE slug = ? AND status IN ('published', 'rejected')`).run(slug);
        unlinked++;
      }
      if (!open) db.prepare('UPDATE profile_link_batches SET undone_at = ? WHERE id = ?').run(Date.now(), batchId);
      audit(`${spec.audit}.link_undo`, { userId, target: `${kind}:${id}`, ip, detail: { batch: batchId, unlinked, open, changed } });
      db.exec('COMMIT');
    } catch (err) {
      try { db.exec('ROLLBACK'); } catch { /* already rolled back */ }
      throw err;
    }
    if (unlinked) invalidateStories();
    return { ok: true, unlinked, open, changed };
  }

  return { preview, apply, batches, undo };
}
