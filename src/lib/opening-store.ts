// Which design opens a story (issue #274): the draft's choice, what stops it, and the snapshot taken at publish. A choice
// is editorial state of the draft (version, revision, audit), never of the design.
import { getDb } from './db';
import { audit } from './auth/audit';
import { featureOn } from './features';
import { designAccess, designPhotos, getDesign, listDesigns, DESIGN_MESSAGES, type DesignError } from './design-store';
import { getDraft, takeVersion, tx } from './drafts';
import { editorialSnapshot, recordDraftRevision } from './draft-revisions';
import { getStoryBySlug } from './story-store';
import { oldWords, openingJson, photoBoxes, readOpening, type Opening } from './opening';
import type { Design } from './design-data';

type Row = Record<string, unknown>;

export const draftOpening = (draftId: number): number | null => {
  const r = getDb().prepare('SELECT opening_design FROM drafts WHERE id = ?').get(draftId) as Row | undefined;
  return r?.opening_design == null ? null : Number(r.opening_design);
};
export function writeDraftOpening(draftId: number, value: number | null): void {
  getDb().prepare('UPDATE drafts SET opening_design = ? WHERE id = ?').run(value, draftId);
}

/** What the draft's story has now, or null. */
function storyOpening(draftId: number): Opening | null {
  const slug = (getDb().prepare('SELECT slug FROM drafts WHERE id = ?').get(draftId) as Row | undefined)?.slug;
  return slug ? readOpening(getStoryBySlug(String(slug), { includeUnpublished: true })?.opening) : null;
}

/** The draft's choice as it shows: its own, else the published story's. 0 is none. */
export const chosenOpening = (draftId: number): number => draftOpening(draftId) ?? storyOpening(draftId)?.id ?? 0;

/** A save's choice: a design of this draft, or 0. Anything else is left as it was. Call inside the save's transaction. */
export function chooseOpening(draftId: number, posted: number | undefined, restoring = false): void {
  if (posted === undefined || !Number.isInteger(posted) || posted < 0) return;
  if (!featureOn('designs')) {
    // While Studio is off: the design the story has can be taken off, and that can be undone. Nothing else.
    const has = storyOpening(draftId)?.id ?? 0;
    const own = draftOpening(draftId);
    if (has && !posted && own !== 0) writeDraftOpening(draftId, 0);
    else if (has && posted === has && own === 0) writeDraftOpening(draftId, null);
    return;
  }
  if (posted === chosenOpening(draftId)) return;
  if (posted && !restoring && getDesign(posted)?.draftId !== draftId) return;
  writeDraftOpening(draftId, posted);
}

/** Why this design would not open the page, or ''. Its photos must be the story's own. */
function problemWith(draftId: number, design: Design, newer: boolean): string {
  if (newer) return 'It was made by a newer version of the site.';
  const { photos, aliases } = designPhotos(draftId);
  const known = new Set(photos.map((p) => p.key));
  const boxes = photoBoxes(design);
  const phone = design.layers.some((l) => l.type === 'phone');
  const gone = boxes.some((k, i) => (k ? !known.has(k) && !known.has(aliases[k] ?? '') : !(i === 0 && design.bg.photo)));
  if (gone) return 'It has a photo box with no photo of this story in it.';
  if (phone && !photos.length) return 'Its phone screen needs a photo in the story.';
  return '';
}

export interface OpeningState {
  chosen: number;
  choices: { id: number; name: string }[];
  /** The editor's note: what stops the chosen design, or what to know about it. */
  note: string;
  /** Readers would not see the chosen design: said before publishing too. */
  stops: boolean;
  /** Where that is put right, when it is in Studio. */
  fix: string;
}

const LISTED = (what: string[]): string => (what.length > 1 ? 'title and summary are' : `${what[0]} is`);

export function openingState(draftId: number): OpeningState {
  const draft = getDraft(draftId)!;
  const has = storyOpening(draftId);
  if (!featureOn('designs')) {
    const chosen = draftOpening(draftId) === 0 ? 0 : has?.id ?? 0;
    const old = has && chosen ? oldWords(has.design, draft, has) : [];
    const note = !has ? '' : !chosen ? 'Publishing gives the story its ordinary opening.'
      : old.length ? `Readers will see the ordinary opening: the ${LISTED(old)} different in the design. Studio is off, so the design can’t be changed now.`
        : 'Studio is off. The story keeps the design it was published with until you choose the ordinary opening.';
    return { chosen, choices: has ? [{ id: has.id, name: 'The design it has now' }] : [], note, stops: old.length > 0, fix: '' };
  }
  const designs = listDesigns(draftId);
  const chosen = chosenOpening(draftId);
  const found = designs.find((d) => d.id === chosen);
  let note = '', stops = false, fix = '';
  if (chosen && (draft.announcement || draft.contentType)) note = 'This kind of item always has its ordinary opening.';
  else if (chosen && !found) {
    // A design of an earlier draft of this story is still there; it can't be changed from here.
    stops = !getDesign(chosen);
    note = stops ? 'The chosen design was deleted. Publishing gives the story its ordinary opening.' : 'The story keeps the design it was published with.';
  } else if (found) {
    const problem = problemWith(draftId, found.design, found.newer);
    const old = problem ? [] : oldWords(found.design, draft, has && has.id === chosen ? has : undefined);
    stops = !!problem || old.length > 0;
    if (problem) note = `Readers will see the ordinary opening. ${problem}`;
    else if (old.length) note = `Readers will see the ordinary opening: the ${LISTED(old)} different in the design. Open the design and press “Use the story’s words in the design”.`;
    if (stops && !found.newer) fix = `/admin/designs/${found.id}`;
  }
  return { chosen, choices: designs.map((d) => ({ id: d.id, name: d.name })), note, stops, fix };
}

/**
 * The story's opening as a publish writes it: undefined keeps what the story has, null takes it off. `urls` are the
 * draft photos' published addresses by photo id. Read inside the publish transaction.
 */
export function openingForPublish(draftId: number, ordinaryOnly: boolean, urls: Map<number, string>, words: { title: string; dek: string }): string | null | undefined {
  const own = draftOpening(draftId);
  // With Studio off the story keeps what it has, unless a person chose the ordinary opening.
  if (!featureOn('designs')) return own === 0 ? null : undefined;
  // A draft that follows its story takes its design again, so what was changed in Studio goes out with "Publish changes".
  const choice = own ?? chosenOpening(draftId);
  if (choice === null || (own === null && !choice)) return undefined;
  if (!choice || ordinaryOnly) return null;
  const found = getDesign(choice);
  // A deleted design: the ordinary opening, as the editor says. One of an earlier draft of the story stays as published.
  if (!found) return null;
  if (found.draftId !== draftId) return own === null ? undefined : null;
  if (found.newer) return undefined;
  const keys = new Map((getDb().prepare('SELECT id, media_key FROM draft_photos WHERE draft_id = ? ORDER BY position, id').all(draftId) as Row[]).map((r) => [String(r.media_key), Number(r.id)]));
  const design = found.design;
  const lead = [...keys.keys()][0] ?? '';
  const photos: Record<string, string> = {};
  for (const key of [...photoBoxes(design), lead]) {
    const url = keys.has(key) ? urls.get(keys.get(key)!) : undefined;
    if (url) photos[key] = url;
  }
  return openingJson({ id: choice, design, photos, lead, title: words.title, dek: words.dek });
}

export type OpeningResult = { ok: true } | { ok: false; error: DesignError; message: string };

/**
 * A person changed or deleted the design that opens this draft's story: that is a change of the story's content, like any
 * save of it (version, who changed it last, review, revision and so the second-person rule). Call inside the transaction
 * that writes the design, before it; false when the draft moved meanwhile. Any other design changes nothing.
 */
export function openingEdited(userId: number, draftId: number, designId: number, action: 'draft.opening_change' | 'draft.opening_delete'): boolean {
  if (chosenOpening(draftId) !== designId) return true;
  const draft = getDraft(draftId)!;
  if (draft.announcement || draft.contentType) return true;
  const before = editorialSnapshot(draftId, draft, draft.updatedAt);
  if (takeVersion(draftId, draft.updatedAt, userId, "status = 'in_review'") === null) return false;
  // The story's own fields are the same as at the last design save: one revision of them is enough, so that a long evening in
  // Studio does not push the story's earlier words out of its 20. (Deleted and written again: writing one also ends approvals.)
  getDb().prepare('DELETE FROM draft_revisions WHERE id = (SELECT MAX(id) FROM draft_revisions WHERE draft_id = ?) AND payload = ?').run(draftId, JSON.stringify(before));
  recordDraftRevision(draftId, userId, before);
  audit(action, { userId, target: `draft:${draftId}`, detail: { design: designId } });
  return true;
}

/** "Use as this story's opening" (designId), or the ordinary opening (0), from Studio. */
export function setOpening(userId: number, draftId: number, designId: number, actor: Parameters<typeof designAccess>[0]): OpeningResult {
  const no = (error: DesignError, message = DESIGN_MESSAGES[error]): OpeningResult => ({ ok: false, error, message });
  return tx((): OpeningResult => {
    const access = designAccess(actor, draftId);
    if (access !== 'write') return no(access === 'hidden' ? 'hidden' : 'forbidden');
    const draft = getDraft(draftId)!;
    if (designId) {
      const found = getDesign(designId);
      if (!found || found.draftId !== draftId) return no('hidden');
      if (draft.announcement || draft.contentType) return no('invalid', 'This kind of item always has its ordinary opening.');
    }
    if (chosenOpening(draftId) === designId && draftOpening(draftId) !== null) return { ok: true };
    const before = editorialSnapshot(draftId, draft, draft.updatedAt);
    if (takeVersion(draftId, draft.updatedAt, userId, "status = 'in_review'") === null) return no('conflict');
    writeDraftOpening(draftId, designId);
    recordDraftRevision(draftId, userId, before);
    audit('draft.opening', { userId, target: `draft:${draftId}`, detail: { opening: designId } });
    return { ok: true };
  });
}

