// Which design opens a story (issue #274): the draft's choice, what stops it, and the snapshot taken at publish. A choice
// is editorial state of the draft (version, revision, audit), never of the design.
import { getDb } from './db';
import { audit } from './auth/audit';
import { featureOn } from './features';
import { designAccess, designPhotos, getDesign, listDesigns, DESIGN_MESSAGES, type DesignError } from './design-store';
import { getDraft, takeVersion, tx } from './drafts';
import { editorialSnapshot, recordDraftRevision } from './draft-revisions';
import { getStoryBySlug } from './story-store';
import { openingJson, photoBoxes, readOpening, sameWords } from './opening';
import type { Design } from './design-data';

type Row = Record<string, unknown>;

export const draftOpening = (draftId: number): number | null => {
  const r = getDb().prepare('SELECT opening_design FROM drafts WHERE id = ?').get(draftId) as Row | undefined;
  return r?.opening_design == null ? null : Number(r.opening_design);
};
export function writeDraftOpening(draftId: number, value: number | null): void {
  getDb().prepare('UPDATE drafts SET opening_design = ? WHERE id = ?').run(value, draftId);
}

/** The draft's choice as it shows: its own, else the published story's. 0 is none. */
export function chosenOpening(draftId: number): number {
  const own = draftOpening(draftId);
  if (own !== null) return own;
  const slug = (getDb().prepare('SELECT slug FROM drafts WHERE id = ?').get(draftId) as Row | undefined)?.slug;
  return slug ? readOpening(getStoryBySlug(String(slug), { includeUnpublished: true })?.opening)?.id ?? 0 : 0;
}

/** A save's choice: a design of this draft, or 0. Anything else is left as it was. Call inside the save's transaction. */
export function chooseOpening(draftId: number, posted: number | undefined, restoring = false): void {
  if (posted === undefined || !Number.isInteger(posted) || posted < 0 || !featureOn('designs') || posted === chosenOpening(draftId)) return;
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
}

export function openingState(draftId: number): OpeningState {
  const draft = getDraft(draftId)!;
  const designs = listDesigns(draftId);
  const chosen = chosenOpening(draftId);
  const found = designs.find((d) => d.id === chosen);
  let note = '';
  if (chosen && (draft.announcement || draft.contentType)) note = 'This kind of item always has its ordinary opening.';
  else if (chosen && !found) note = 'The chosen design was deleted. Publishing gives the story its ordinary opening.';
  else if (found) {
    const problem = problemWith(draftId, found.design, found.newer);
    if (problem) note = `Readers will see the ordinary opening. ${problem}`;
    else if (found.design.layers.some((l) => l.type === 'text' && l.role === 'title' && !sameWords(l.text, draft.title))) note = 'The design’s title is not the story’s title. The page shows both.';
  }
  return { chosen, choices: designs.map((d) => ({ id: d.id, name: d.name })), note };
}

/**
 * The story's opening as a publish writes it: undefined keeps what the story has, null takes it off. `urls` are the
 * draft photos' published addresses by photo id. Read inside the publish transaction.
 */
export function openingForPublish(draftId: number, ordinaryOnly: boolean, urls: Map<number, string>): string | null | undefined {
  if (!featureOn('designs')) return undefined;
  const own = draftOpening(draftId);
  // A draft that follows its story takes its design again, so what was changed in Studio goes out with "Publish changes".
  const choice = own ?? chosenOpening(draftId);
  if (choice === null || (own === null && !choice)) return undefined;
  if (!choice || ordinaryOnly) return null;
  const found = getDesign(choice);
  if (!found || found.draftId !== draftId) return own === null ? undefined : null;
  if (found.newer) return undefined;
  const keys = new Map((getDb().prepare('SELECT id, media_key FROM draft_photos WHERE draft_id = ? ORDER BY position, id').all(draftId) as Row[]).map((r) => [String(r.media_key), Number(r.id)]));
  const design = found.design;
  const lead = [...keys.keys()][0] ?? '';
  const photos: Record<string, string> = {};
  for (const key of [...photoBoxes(design), lead]) {
    const url = keys.has(key) ? urls.get(keys.get(key)!) : undefined;
    if (url) photos[key] = url;
  }
  return openingJson({ id: choice, design, photos, lead });
}

export type OpeningResult = { ok: true } | { ok: false; error: DesignError; message: string };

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
    audit('draft.save', { userId, target: `draft:${draftId}`, detail: { opening: designId } });
    return { ok: true };
  });
}

