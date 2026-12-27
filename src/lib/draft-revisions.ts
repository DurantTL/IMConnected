import { chosenOpening } from './opening-store';
import { parseAdditionalSections, currentPlace } from './sections';
import { getDb } from './db';
import { publishingRules } from './publishing';
import type { DraftFields } from './drafts';
import { DRAFT_GROUP_SQL } from './work-sql';
import { draftTranslation } from './translations';
import { normalizeStoryBlocks, photoFit, photoFitFill, type PhotoFit, type PhotoFitFill } from './story-blocks';
import { normalizeAnnouncement } from './announcement';
import { readContentType, readDocument, readEpisode, readLiveDetails } from './content-types';
import { normalizeRef } from './newsletter-issues';
import { normalizeKeyPoints } from './key-points';
import { storyDesignOrDefault } from './story-design';
import { tagIds } from './topic-rules';
export interface RevisionPhoto { id: number; key: string; alt: string; caption: string; focalX: number; focalY: number; zoom: number; fit?: PhotoFit; fitFill?: PhotoFitFill }
export interface EditorialSnapshot {
  fields: DraftFields; photos: RevisionPhoto[];
  /** Issue #271: were these words a machine translation, and had someone checked them? Missing in a revision saved before
   * languages. Beside the fields on purpose: an older release reads those only. */
  machine?: false | 'unchecked' | 'checked';
}
/** The same story for a reader, words and photos alike. Whether it has been checked is not part of that. */
export const sameContent = (a: EditorialSnapshot, b: EditorialSnapshot): boolean => JSON.stringify({ ...a, machine: !!a.machine }) === JSON.stringify({ ...b, machine: !!b.machine });
/** Explicit editorial whitelist. Never spread Draft: it contains private submission/account data.
 * Scheduled publishing (issue #124) is deliberately absent: publish_at, publish_at_by and suggested_publish_at are actions and
 * advice, not editorial state, so restoring a revision never schedules, unschedules or reschedules anything.
 * Taken after takeVersion(): `was` is the version the draft had before it, so a check that ends with this write still counts
 * for the words the snapshot holds. */
export function editorialSnapshot(id: number, f: DraftFields, was?: number): EditorialSnapshot {
  const fields: DraftFields = {
    title: f.title, dek: f.dek, section: f.section, additionalSections: parseAdditionalSections(f.additionalSections, f.section), area: f.area, column: '', author: f.author, authorTitle: f.authorTitle,
    newsletterIssue: normalizeRef(f.newsletterIssue), // number and position only; an older revision has none (null)
    keyPoints: normalizeKeyPoints(f.keyPoints),
    church: f.church, date: f.date, photoCredit: f.photoCredit, photoLayout: f.photoLayout, storyDesign: storyDesignOrDefault(f.storyDesign), dropCap: f.dropCap === true, featured: f.featured, body: f.body,
    storyBlocks: normalizeStoryBlocks(f.storyBlocks ?? []), announcement: normalizeAnnouncement(f.announcement),
    // Issue #259. A revision saved before content types has no key, so restoring it keeps the type.
    ...(f.contentType === undefined ? {} : { contentType: f.contentType, liveDetails: f.liveDetails ?? null }),
    ...(f.document === undefined ? {} : { document: f.document }), // issue #310
    ...(f.episode === undefined ? {} : { episode: f.episode }),
  };
  // Author profile (issue #184) and church page (issue #185): the choice in effect (the draft's, else its story's; 0 = none),
  // so restoring a revision that had no link removes a later one. A revision saved before them has no key, and restoring it
  // keeps the link.
  const links = getDb().prepare('SELECT COALESCE(d.author_id, s.author_id, 0) AS a, COALESCE(d.church_id, s.church_id, 0) AS c FROM drafts d LEFT JOIN stories s ON s.slug = d.slug WHERE d.id = ?').get(id) as { a: number; c: number } | undefined;
  fields.authorId = Number(links?.a ?? 0);
  fields.churchId = Number(links?.c ?? 0);
  // Issue #267: the conference or group in effect. A revision saved before groups has no key, so restoring it keeps the group.
  fields.groupKey = (getDb().prepare(`SELECT ${DRAFT_GROUP_SQL} AS g FROM drafts d WHERE d.id = ?`).get(id) as { g: string } | undefined)?.g ?? '';
  // Issue #271: the language in effect (stored form). A revision saved before languages has no key and keeps it.
  fields.language = draftTranslation(id).language;
  // Topics and series (issue #190), the same way: what is in effect, so a revision saved before them (no key) keeps them.
  const tags = getDb().prepare('SELECT d.topics AS t, d.series_id AS i, d.series_part AS p, s.topics AS st, s.series_id AS si, s.series_part AS sp FROM drafts d LEFT JOIN stories s ON s.slug = d.slug WHERE d.id = ?').get(id) as { t: string | null; i: number | null; p: number | null; st: string | null; si: number | null; sp: number | null } | undefined;
  fields.topics = tagIds(tags?.t ?? tags?.st);
  fields.seriesId = Number((tags?.i ?? tags?.si) ?? 0);
  fields.seriesPart = fields.seriesId ? (tags?.i == null ? tags?.sp : tags.p) ?? null : null;
  // Search and sharing (issue #264): what is in effect, so restoring puts back what readers would have seen.
  const search = getDb().prepare('SELECT COALESCE(d.search_title, s.search_title) AS t, COALESCE(d.search_description, s.search_description) AS x, COALESCE(d.focus_words, s.focus_words) AS f FROM drafts d LEFT JOIN stories s ON s.slug = d.slug WHERE d.id = ?').get(id) as { t: string | null; x: string | null; f: string | null } | undefined;
  fields.searchTitle = search?.t ?? '';
  fields.searchDescription = search?.x ?? '';
  fields.focusWords = search?.f ?? '';
  fields.openingDesign = chosenOpening(id); // issue #274; a revision saved before openings has no key, so it keeps the choice
  const rows = getDb().prepare('SELECT id, media_key, alt, caption, focal_x, focal_y, zoom, fit, fit_fill FROM draft_photos WHERE draft_id=? ORDER BY position, id').all(id) as Record<string, unknown>[];
  const photos = rows.map((p) => ({ id: Number(p.id), key: String(p.media_key), alt: String(p.alt), caption: String(p.caption), focalX: Number(p.focal_x), focalY: Number(p.focal_y), zoom: Number(p.zoom), fit: photoFit(p.fit), fitFill: photoFitFill(p.fit_fill) }));
  const t = draftTranslation(id, was);
  return { fields, photos, machine: t.machine && (t.checked ? 'checked' : 'unchecked') };
}
export function recordDraftRevision(id: number, userId: number | null, snapshot: EditorialSnapshot): void {
  const payload = JSON.stringify(snapshot);
  if (payload.length > 600_000) throw new Error('The story revision is too large.');
  getDb().prepare('INSERT INTO draft_revisions(draft_id,user_id,created_at,payload) VALUES(?,?,?,?)').run(id, userId, Date.now(), payload);
  // Issue #304: where a second person must approve, a change of content also ends "Approved", a publisher's own included.
  if (publishingRules().secondPerson) getDb().prepare("UPDATE drafts SET review_state='submitted', review_version=NULL WHERE id=? AND review_state='approved'").run(id);
  getDb().prepare('DELETE FROM draft_revisions WHERE draft_id=? AND id NOT IN (SELECT id FROM draft_revisions WHERE draft_id=? ORDER BY id DESC LIMIT 20)').run(id, id);
}
export function listDraftRevisions(id: number): { id: number; createdAt: number; editor: string }[] {
  return (getDb().prepare("SELECT r.id,r.created_at,COALESCE(u.name,'Former editor or Studio') editor FROM draft_revisions r LEFT JOIN users u ON u.id=r.user_id WHERE r.draft_id=? ORDER BY r.id DESC LIMIT 20").all(id) as { id: number; created_at: number; editor: string }[]).map((r) => ({ id: r.id, createdAt: r.created_at, editor: r.editor }));
}
export function readDraftRevision(draftId: number, revisionId: number): EditorialSnapshot | null {
  const row = getDb().prepare('SELECT payload FROM draft_revisions WHERE draft_id=? AND id=?').get(draftId, revisionId) as { payload: string } | undefined;
  if (!row) return null;
  const snapshot = JSON.parse(row.payload) as EditorialSnapshot;
  Object.assign(snapshot.fields, currentPlace(snapshot.fields.section, snapshot.fields.area)); // issue #188: a retired section restores as its replacement And (issue #136): a revision saved while Columns existed restores as Features, and a column name restores as empty (column names are retired)
  snapshot.fields.column = '';
  snapshot.fields.additionalSections = parseAdditionalSections(snapshot.fields.additionalSections, snapshot.fields.section);
  snapshot.fields.newsletterIssue = normalizeRef(snapshot.fields.newsletterIssue);
  snapshot.fields.keyPoints = normalizeKeyPoints(snapshot.fields.keyPoints); // an older revision has none: it restores to []
  snapshot.fields.storyDesign = storyDesignOrDefault(snapshot.fields.storyDesign); // a revision saved before designs was Standard
  snapshot.fields.dropCap = snapshot.fields.dropCap === true;
  // A revision saved before issue #264 had none: it restores to empty.
  for (const key of ['searchTitle', 'searchDescription', 'focusWords'] as const) snapshot.fields[key] = typeof snapshot.fields[key] === 'string' ? snapshot.fields[key] : '';
  if (snapshot.fields.contentType !== undefined) {
    snapshot.fields.contentType = readContentType(snapshot.fields.contentType);
    snapshot.fields.liveDetails = readLiveDetails(snapshot.fields.liveDetails);
  }
  if (snapshot.fields.document !== undefined) snapshot.fields.document = readDocument(snapshot.fields.document);
  if (snapshot.fields.episode !== undefined) snapshot.fields.episode = readEpisode(snapshot.fields.episode);
  return snapshot;
}
