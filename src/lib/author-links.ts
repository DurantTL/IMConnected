// "Link existing stories" (issue #184): an administrator links live stories whose typed author is exactly one of the
// profile's names (spaces at the ends aside), after a preview, at most LINK_BATCH at a time, and can undo each step.
// Only stories.author_id (and `rev`, which every write must bump) changes: never the text, the date, the order, updated_at
// or edited_at. edited_at marks a person's change to a story's CONTENT (the import script then leaves the story alone); the
// link is not content, every other writer keeps it, and setting it would freeze an archive story and move it in the
// "Recently edited" sort.
import { getDb } from './db';
import { audit } from './auth/audit';
import { invalidateStories } from './public-cache';
import { userMay } from './draft-access';
import { readStoredStoryBlocks } from './story-blocks';
import { authorNames, getAuthor, listAuthors, type Author, type ProfileKind } from './authors';
import { bylineKey, sameByline } from './byline';

/** The `kind` of the link batches kept here. */
const AUTHOR: ProfileKind = 'author';
export const LINK_BATCH = 50;
export const LINK_SKIPPED_SHOWN = 100;

export type SkipReason = 'other_profile' | 'not_live' | 'open_draft' | 'modules' | 'changed';
export const SKIP_TEXT: Record<SkipReason, string> = {
  other_profile: 'Already linked to another profile. Change it in that story’s draft if that is wrong.',
  not_live: 'Not on the site.',
  open_draft: 'Has changes in an open draft. Choose the profile in that draft instead.',
  modules: 'Uses modules from a newer version of the site, so it is left alone.',
  changed: 'Changed since the preview. Preview again.',
};

export interface LinkStory { slug: string; title: string; author: string; date: string; rev: number }
export interface LinkPreview {
  eligible: LinkStory[];
  /** All that could be linked, beyond the ones listed. */
  total: number;
  skipped: (LinkStory & { reason: SkipReason })[];
  skippedTotal: number;
  already: number;
  /** Other profiles that answer to one of the same names: the administrator must tell the people apart. */
  sameName: Author[];
}

type Row = { slug: string; title: string; author: string; date: string; rev: number; author_id: number | null; status: string; draft: number; story_blocks: string | null };
const COLUMNS = 'slug, title, author, date, rev, author_id, status, draft, story_blocks';

const openDraft = (slug: string) => !!getDb().prepare("SELECT 1 FROM drafts WHERE slug = ? AND status IN ('new', 'in_review')").get(slug);

/** Why this story (whose byline matches) can't be linked now, 'already' when it is, or null when it can. */
function skip(r: Row, authorId: number): SkipReason | 'already' | null {
  if (Number(r.author_id) === authorId) return 'already';
  if (r.status !== 'live' || Number(r.draft) === 1) return 'not_live';
  if (r.author_id && getAuthor(Number(r.author_id))) return 'other_profile';
  if (openDraft(r.slug)) return 'open_draft';
  if (readStoredStoryBlocks(r.story_blocks) === null) return 'modules';
  return null;
}

const story = (r: Row): LinkStory => ({ slug: r.slug, title: r.title, author: r.author, date: r.date, rev: Number(r.rev) });

export function previewLinks(a: Author): LinkPreview {
  const names = authorNames(a);
  const out: LinkPreview = { eligible: [], total: 0, skipped: [], skippedTotal: 0, already: 0, sameName: listAuthors().filter((o) => o.id !== a.id && authorNames(o).some((n) => sameByline(n, names))) };
  for (const r of getDb().prepare(`SELECT ${COLUMNS} FROM stories ORDER BY date DESC, published_at DESC, slug`).all() as Row[]) {
    if (!sameByline(r.author, names)) continue;
    const why = skip(r, a.id);
    if (why === 'already') out.already++;
    else if (why === null) { out.total++; if (out.eligible.length < LINK_BATCH) out.eligible.push(story(r)); }
    else { out.skippedTotal++; if (out.skipped.length < LINK_SKIPPED_SHOWN) out.skipped.push({ ...story(r), reason: why }); }
  }
  return out;
}

export type ApplyResult =
  | { ok: true; linked: number; skipped: { slug: string; reason: SkipReason }[]; batch: number | null }
  | { ok: false; message: string };

/** Link the ticked stories. Everything is checked again inside the transaction, against the revision the preview showed. */
export function applyLinks(userId: number, authorId: number, version: number, picked: { slug: string; rev: number }[], ip?: string, kind: ProfileKind = AUTHOR): ApplyResult {
  if (!userMay(userId, 'author.link')) return { ok: false, message: 'Only an administrator can link existing stories.' };
  if (!picked.length) return { ok: false, message: 'Tick at least one story to link.' };
  if (picked.length > LINK_BATCH) return { ok: false, message: `Link at most ${LINK_BATCH} stories at a time.` };
  const db = getDb();
  const skipped: { slug: string; reason: SkipReason }[] = [];
  let linked = 0, batch: number | null = null;
  db.exec('BEGIN IMMEDIATE');
  try {
    const a = getAuthor(authorId);
    if (!a || a.updatedAt !== version) { db.exec('ROLLBACK'); return { ok: false, message: 'The profile changed since the preview, so nothing was linked. Preview again.' }; }
    const names = authorNames(a).map(bylineKey);
    for (const p of picked) {
      const r = db.prepare(`SELECT ${COLUMNS} FROM stories WHERE slug = ?`).get(p.slug) as Row | undefined;
      const why = !r || Number(r.rev) !== p.rev || !names.includes(bylineKey(r.author)) ? 'changed' : skip(r, authorId);
      if (why === 'already') continue;
      if (why) { skipped.push({ slug: p.slug, reason: why }); continue; }
      if (batch === null) batch = Number(db.prepare("INSERT INTO profile_link_batches (kind, profile_id, created_by, created_at) VALUES (?, ?, ?, ?)").run(kind, authorId, userId, Date.now()).lastInsertRowid);
      db.prepare('UPDATE stories SET author_id = ?, rev = rev + 1 WHERE slug = ?').run(authorId, p.slug);
      // A closed draft keeps no choice of its own, so publishing it again keeps the story's link.
      db.prepare("UPDATE drafts SET author_id = NULL WHERE slug = ? AND status IN ('published', 'rejected')").run(p.slug);
      db.prepare('INSERT INTO profile_link_items (batch_id, slug, rev) SELECT ?, slug, rev FROM stories WHERE slug = ?').run(batch, p.slug);
      linked++;
    }
    if (batch !== null) audit('author.link', { userId, target: `author:${authorId}`, ip, detail: { batch, linked, skipped: skipped.length } });
    db.exec('COMMIT');
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* already rolled back */ }
    throw err;
  }
  if (linked) invalidateStories();
  return { ok: true, linked, skipped, batch };
}

export interface Batch { id: number; createdAt: number; stories: number; undoneAt: number | null }

export function listBatches(authorId: number, kind: ProfileKind = AUTHOR): Batch[] {
  return (getDb().prepare("SELECT b.id, b.created_at, b.undone_at, (SELECT COUNT(*) FROM profile_link_items i WHERE i.batch_id = b.id) AS n FROM profile_link_batches b WHERE b.kind = ? AND b.profile_id = ? ORDER BY b.id DESC LIMIT 20").all(kind, authorId) as { id: number; created_at: number; undone_at: number | null; n: number }[])
    .map((r) => ({ id: Number(r.id), createdAt: Number(r.created_at), stories: Number(r.n), undoneAt: r.undone_at === null ? null : Number(r.undone_at) }));
}

/**
 * Take back one step. Only a story exactly as that step left it is unlinked: one changed since (its link may be one a
 * person or a newer step made) is left and counted, and one with an open draft is left for its editor, to undo later.
 */
export function undoLinks(userId: number, authorId: number, batchId: number, ip?: string, kind: ProfileKind = AUTHOR): { ok: true; unlinked: number; open: number; changed: number } | { ok: false; message: string } {
  if (!userMay(userId, 'author.link')) return { ok: false, message: 'Only an administrator can undo linking.' };
  const db = getDb();
  let unlinked = 0, open = 0, changed = 0;
  db.exec('BEGIN IMMEDIATE');
  try {
    const b = db.prepare('SELECT undone_at FROM profile_link_batches WHERE id = ? AND kind = ? AND profile_id = ?').get(batchId, kind, authorId) as { undone_at: number | null } | undefined;
    if (!b || b.undone_at !== null) { db.exec('ROLLBACK'); return { ok: false, message: 'That step was already undone or is gone.' }; }
    for (const { slug, rev } of db.prepare('SELECT slug, rev FROM profile_link_items WHERE batch_id = ?').all(batchId) as { slug: string; rev: number }[]) {
      const r = db.prepare('SELECT author_id, rev FROM stories WHERE slug = ?').get(slug) as { author_id: number | null; rev: number } | undefined;
      if (!r || Number(r.author_id) !== authorId) continue; // already unlinked
      if (openDraft(slug)) { open++; continue; }
      if (Number(r.rev) !== Number(rev)) { changed++; continue; }
      db.prepare('UPDATE stories SET author_id = NULL, rev = rev + 1 WHERE slug = ?').run(slug);
      db.prepare("UPDATE drafts SET author_id = NULL WHERE slug = ? AND status IN ('published', 'rejected')").run(slug);
      unlinked++;
    }
    if (!open) db.prepare('UPDATE profile_link_batches SET undone_at = ? WHERE id = ?').run(Date.now(), batchId);
    audit('author.link_undo', { userId, target: `author:${authorId}`, ip, detail: { batch: batchId, unlinked, open, changed } });
    db.exec('COMMIT');
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* already rolled back */ }
    throw err;
  }
  if (unlinked) invalidateStories();
  return { ok: true, unlinked, open, changed };
}
