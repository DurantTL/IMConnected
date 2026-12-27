// Studio designs and saved templates (issue #273): the only reader and writer of `designs` and `design_templates`, and the
// one answer to who may do what with a design. Nothing here writes to a story; a change of the design that opens a draft's
// story counts as a change of that draft (opening-store.ts, openingEdited()). Every write checks the person and the version
// again inside its transaction and audits ids only.
import { createHash } from 'node:crypto';
import { getDb } from './db';
import { openingEdited } from './opening-store';
import { audit } from './auth/audit';
import { can, draftScope, type Actor } from './permissions';
import { organization } from './organization';
import { loadActor, loadDraftItem } from './draft-access';
import { getDraft, isEditable, listPhotos, scopeSql, tx } from './drafts';
import { adminPhotoSrc } from './admin-photo';
import { cleanImage } from './photo-clean.mjs';
import { imageSizeOfBytes } from './image-size';
import { featureOn, hiddenKindSql } from './features';
import { shownName } from './last-change';
import { DESIGN_LIMITS, checkDesign, readDesign, type Design } from './design-data';
import { fromTemplate, makeIdea, toTemplate, type StoryWords } from './design-ideas';
import { IDEAS, blankDesign, type IdeaKey } from './design-data';
import { currentKeys, withoutKeys } from './design-edit';

export type DesignError = 'hidden' | 'forbidden' | 'invalid' | 'conflict' | 'limit' | 'newer' | 'name';
/** `dropped`: photos the design named that are not this story's, so they were taken out of it. */
export type DesignResult<T> = { ok: true; value: T; dropped?: string[] } | { ok: false; error: DesignError; message: string };
const fail = <T>(error: DesignError, message = ''): DesignResult<T> => ({ ok: false, error, message });
export const DESIGN_MESSAGES: Record<DesignError, string> = {
  hidden: 'That design was not found.', forbidden: 'You may look at this design but not change it.', invalid: 'The design could not be saved.',
  conflict: 'Someone else saved this design first. What you have here was not saved.', limit: 'There is no room for another one.',
  newer: 'This design was made by a newer version of the site, so it can be looked at but not changed.', name: 'Give it a name of up to 80 characters.',
};

export type DesignAccess = 'hidden' | 'read' | 'write';

/** May this person open the designs of this draft, and change them? A closed draft's designs are read only. */
export function designAccess(actor: Actor | null, draftId: number): DesignAccess {
  const item = loadDraftItem(draftId);
  if (!actor || !item || !can(actor, 'draft.view', item)) return 'hidden';
  return can(actor, 'design.use') && isEditable({ status: item.status as 'new' }) && can(actor, 'draft.edit', item) ? 'write' : 'read';
}

export const cleanName = (value: unknown, fallback = ''): string => (typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim() : '') || fallback;

export interface DesignRow { id: number; draftId: number; name: string; version: number; updatedAt: number; updatedBy: number | null; updatedByName: string }
export interface StoredDesign extends DesignRow { design: Design; newer: boolean }
type Row = Record<string, unknown>;
const SELECT = 'SELECT x.id, x.draft_id, x.name, x.version, x.data, x.updated_at, x.updated_by, u.name AS by_name FROM designs x LEFT JOIN users u ON u.id = x.updated_by';
const row = (r: Row): DesignRow => ({ id: Number(r.id), draftId: Number(r.draft_id), name: String(r.name), version: Number(r.version), updatedAt: Number(r.updated_at), updatedBy: r.updated_by == null ? null : Number(r.updated_by), updatedByName: shownName(r.by_name) });

/** A replaced photo's old key leads to the new one. */
const photoAliases = (draftId: number): Record<string, string> =>
  Object.fromEntries((getDb().prepare('SELECT old_key, new_key FROM draft_photo_key_aliases WHERE draft_id = ?').all(draftId) as Row[]).map((r) => [String(r.old_key), String(r.new_key)]));
/** A stored design as its draft's photos are now: every design is read through here. */
function readFor(draftId: number, data: string, aliases = photoAliases(draftId)): { design: Design; newer: boolean } {
  const read = readDesign(data);
  return { design: currentKeys(read.design, aliases), newer: read.newer };
}

export function getDesign(id: number): StoredDesign | null {
  const r = getDb().prepare(`${SELECT} WHERE x.id = ?`).get(id) as Row | undefined;
  return r ? { ...row(r), ...readFor(Number(r.draft_id), String(r.data)) } : null;
}

export function listDesigns(draftId: number): StoredDesign[] {
  const aliases = photoAliases(draftId);
  return (getDb().prepare(`${SELECT} WHERE x.draft_id = ? ORDER BY x.id`).all(draftId) as Row[]).map((r) => ({ ...row(r), ...readFor(draftId, String(r.data), aliases) }));
}

export const countDesigns = (draftId: number): number => Number((getDb().prepare('SELECT COUNT(*) AS n FROM designs WHERE draft_id = ?').get(draftId) as { n: number }).n);

/** Few at once: each is drawn with full-size photos until there are real thumbnails (#274). */
export const PAGE_SIZE = 8;
/** The designs of every draft this person may see, newest first. */
export function listAllDesigns(actor: Actor, page: number): { items: (DesignRow & { title: string })[]; total: number; page: number; pages: number } {
  const scope = scopeSql(draftScope(actor));
  const where = `WHERE 1 = 1${scope.sql ? ` AND ${scope.sql}` : ''}${hiddenKindSql('d.')}`;
  const from = 'FROM designs x JOIN drafts d ON d.id = x.draft_id LEFT JOIN users u ON u.id = x.updated_by';
  const total = Number((getDb().prepare(`SELECT COUNT(*) AS n ${from} ${where}`).get(...scope.args) as { n: number }).n);
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const at = Math.min(Math.max(1, Math.floor(page) || 1), pages);
  const rows = getDb().prepare(`SELECT x.id, x.draft_id, x.name, x.version, x.updated_at, x.updated_by, u.name AS by_name, d.title AS title ${from} ${where} ORDER BY x.updated_at DESC, x.id DESC LIMIT ? OFFSET ?`)
    .all(...scope.args, PAGE_SIZE, (at - 1) * PAGE_SIZE) as Row[];
  return { items: rows.map((r) => ({ ...row(r), title: String(r.title ?? '') })), total, page: at, pages };
}

// ---------- the draft's own photos ----------
export interface DesignPhoto { key: string; src: string; alt: string }

/** The draft's photos by media_key, in their order; a replaced photo's old key leads to the new file. */
export function designPhotos(draftId: number): { photos: DesignPhoto[]; aliases: Record<string, string> } {
  const keys = new Map((getDb().prepare('SELECT id, media_key FROM draft_photos WHERE draft_id = ?').all(draftId) as Row[]).map((r) => [Number(r.id), String(r.media_key)]));
  const photos = listPhotos(draftId).flatMap((p) => { const src = adminPhotoSrc(p); return src ? [{ key: keys.get(p.id) ?? '', src, alt: p.alt }] : []; });
  return { photos, aliases: photoAliases(draftId) };
}

export function photoLookup(draftId: number): (key: string) => string | null {
  const { photos, aliases } = designPhotos(draftId);
  const by = new Map(photos.map((p) => [p.key, p.src]));
  return (key) => by.get(key) ?? by.get(aliases[key] ?? '') ?? null;
}

const usedKeys = (design: Design): string[] => [design.bg.key, ...design.layers.flatMap((l) => (l.type === 'photo' ? [l.key] : []))].filter(Boolean);

/**
 * A design may name this draft's photos, and ones it already named (now gone). Any other is taken out, never stored and
 * never a reason to refuse the save: a photo may have been replaced or deleted while its design was open.
 */
function withoutStrangers(draftId: number, design: Design, before: Design | null): { design: Design; dropped: string[] } {
  const { photos, aliases } = designPhotos(draftId);
  const known = new Set([...photos.map((p) => p.key), ...Object.keys(aliases), ...(before ? usedKeys(before) : [])]);
  const dropped = [...new Set(usedKeys(design))].filter((k) => !known.has(k));
  return { design: dropped.length ? withoutKeys(design, dropped) : design, dropped };
}

/** The story's words and first photo, for the ideas, templates and the phone screen. */
export function designStory(draftId: number): StoryWords & { key: string } {
  const draft = getDraft(draftId);
  return { title: draft?.title ?? '', summary: draft?.dek ?? '', site: organization().name, key: designPhotos(draftId).photos[0]?.key ?? '' };
}

/** A new design's first content: 'idea:<name>', 'template:<id>' or 'blank'. */
export function startingDesign(draftId: number, start: string): Design | null {
  const story = designStory(draftId);
  if (start === 'blank') return blankDesign();
  if (start.startsWith('idea:')) return Object.hasOwn(IDEAS, start.slice(5)) ? makeIdea(start.slice(5) as IdeaKey, story, story.key) : null;
  const template = start.startsWith('template:') ? listTemplates().find((t) => String(t.id) === start.slice(9)) : undefined;
  return template ? fromTemplate(template.design, story, story.key) : null;
}

/** The drafts a person may open, for the "Story" menu: the 50 changed last. */
export function storyChoices(actor: Actor): { id: number; title: string }[] {
  const scope = scopeSql(draftScope(actor));
  return (getDb().prepare(`SELECT d.id, d.title FROM drafts d WHERE d.status IN ('new', 'in_review')${scope.sql ? ` AND ${scope.sql}` : ''}${hiddenKindSql('d.')} ORDER BY d.updated_at DESC, d.id DESC LIMIT 50`)
    .all(...scope.args) as Row[]).map((r) => ({ id: Number(r.id), title: String(r.title || 'Untitled story') }));
}

// ---------- writes ----------
const actorFor = (userId: number) => loadActor(userId);
function writable(userId: number, draftId: number): DesignResult<never> | null {
  const access = designAccess(actorFor(userId), draftId);
  return access === 'write' ? null : fail(access === 'hidden' ? 'hidden' : 'forbidden');
}

export function createDesign(userId: number, draftId: number, name: string, value: unknown): DesignResult<number> {
  const checked = checkDesign(value);
  if (!checked.ok) return fail('invalid', checked.error);
  const title = cleanName(name);
  if (!title || title.length > DESIGN_LIMITS.name) return fail('name');
  return tx(() => {
    const no = writable(userId, draftId);
    if (no) return no;
    if (countDesigns(draftId) >= DESIGN_LIMITS.perDraft) return fail('limit', `A story can have ${DESIGN_LIMITS.perDraft} designs. Delete one first.`);
    const { design } = withoutStrangers(draftId, checked.design, null);
    const now = Date.now();
    const id = Number(getDb().prepare('INSERT INTO designs (draft_id, name, data, created_by, created_at, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(draftId, title, JSON.stringify(design), userId, now, userId, now).lastInsertRowid);
    audit('design.create', { userId, target: String(id), detail: { draft: draftId } });
    return { ok: true, value: id };
  });
}

interface Held { id: number; draft_id: number; version: number; name: string; data: string }
const held = (id: number) => getDb().prepare('SELECT id, draft_id, version, name, data FROM designs WHERE id = ?').get(id) as unknown as Held | undefined;

/** One save, inside the caller's transaction. */
function writeDesign(userId: number, id: number, version: number, title: string, design: Design): DesignResult<number> {
  const now = held(id);
  if (!now) return fail('hidden');
  const no = writable(userId, now.draft_id);
  if (no) return no;
  const before = readFor(now.draft_id, now.data);
  if (before.newer) return fail('newer');
  const kept = withoutStrangers(now.draft_id, currentKeys(design, photoAliases(now.draft_id)), before.design);
  const data = JSON.stringify(kept.design);
  const done = (value: number): DesignResult<number> => ({ ok: true, value, ...(kept.dropped.length ? { dropped: kept.dropped } : {}) });
  if (now.version !== version) {
    // The answer to an earlier save was lost on its way: what is stored is what is sent now, so it is saved.
    return now.name === title && JSON.stringify(before.design) === data ? done(now.version) : fail('conflict');
  }
  if (JSON.stringify(before.design) !== data && !openingEdited(userId, now.draft_id, id, 'draft.opening_change')) return fail('conflict');
  getDb().prepare('UPDATE designs SET name = ?, data = ?, version = version + 1, updated_by = ?, updated_at = ? WHERE id = ?').run(title, data, userId, Date.now(), id);
  audit('design.save', { userId, target: String(id), detail: { draft: now.draft_id } });
  return done(version + 1);
}

export function saveDesign(userId: number, id: number, version: number, name: string, value: unknown): DesignResult<number> {
  const checked = checkDesign(value);
  if (!checked.ok) return fail('invalid', checked.error);
  const title = cleanName(name);
  if (!title || title.length > DESIGN_LIMITS.name) return fail('name');
  return tx(() => writeDesign(userId, id, version, title, checked.design));
}

export function deleteDesign(userId: number, id: number, version: number): DesignResult<number> {
  return tx(() => {
    const now = held(id);
    if (!now) return fail('hidden');
    const no = writable(userId, now.draft_id);
    if (no) return no;
    if (now.version !== version) return fail('conflict');
    if (!openingEdited(userId, now.draft_id, id, 'draft.opening_delete')) return fail('conflict');
    getDb().prepare('DELETE FROM designs WHERE id = ?').run(id);
    audit('design.delete', { userId, target: String(id), detail: { draft: now.draft_id } });
    return { ok: true, value: now.draft_id };
  });
}

// ---------- templates ----------
export interface Template { id: number; name: string; version: number; design: Design; newer: boolean }
export const listTemplates = (): Template[] =>
  (getDb().prepare('SELECT id, name, version, data FROM design_templates ORDER BY name COLLATE NOCASE, id').all() as Row[])
    .map((r) => ({ id: Number(r.id), name: String(r.name), version: Number(r.version), ...readDesign(String(r.data)) }));

/**
 * A template from a design the person may see: the words and photos are taken out here, whatever was posted. With `save`
 * (the plain form, whose page is gone afterwards) the design is saved in the same step: both are stored or neither is.
 */
export function saveTemplate(userId: number, designId: number, name: string, value: unknown, save?: { version: number; name: string }): DesignResult<number> {
  const checked = checkDesign(value);
  if (!checked.ok) return fail('invalid', checked.error);
  const title = cleanName(name);
  if (!title || title.length > DESIGN_LIMITS.name) return fail('name', 'Give the template a name of up to 80 characters.');
  const own = save ? cleanName(save.name) : '';
  if (save && (!own || own.length > DESIGN_LIMITS.name)) return fail('name');
  return tx(() => {
    const from = held(designId);
    const actor = actorFor(userId);
    if (!from || designAccess(actor, from.draft_id) === 'hidden') return fail('hidden');
    if (!can(actor, 'design.use')) return fail('forbidden');
    if (Number((getDb().prepare('SELECT COUNT(*) AS n FROM design_templates').get() as { n: number }).n) >= DESIGN_LIMITS.templates) return fail('limit', `The site can keep ${DESIGN_LIMITS.templates} templates.`);
    if (save) {
      const saved = writeDesign(userId, designId, save.version, own, checked.design);
      if (!saved.ok) return saved;
    }
    const now = Date.now();
    const id = Number(getDb().prepare('INSERT INTO design_templates (name, data, created_by, created_at, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(title, JSON.stringify(toTemplate(checked.design)), userId, now, userId, now).lastInsertRowid);
    audit('design.template_save', { userId, target: String(id), detail: { design: designId } });
    return { ok: true, value: id };
  });
}

function changeTemplate(userId: number, id: number, version: number, work: () => void, action: string): DesignResult<number> {
  return tx(() => {
    if (!can(actorFor(userId), 'design.manage')) return fail('forbidden');
    const now = getDb().prepare('SELECT version FROM design_templates WHERE id = ?').get(id) as { version: number } | undefined;
    if (!now) return fail('hidden');
    if (Number(now.version) !== version) return fail('conflict');
    work();
    audit(action, { userId, target: String(id) });
    return { ok: true, value: id };
  });
}

export function renameTemplate(userId: number, id: number, version: number, name: string): DesignResult<number> {
  const title = cleanName(name);
  if (!title || title.length > DESIGN_LIMITS.name) return fail('name');
  return changeTemplate(userId, id, version, () => getDb().prepare('UPDATE design_templates SET name = ?, version = version + 1, updated_by = ?, updated_at = ? WHERE id = ?').run(title, userId, Date.now(), id), 'design.template_rename');
}

export const deleteTemplate = (userId: number, id: number, version: number): DesignResult<number> =>
  changeTemplate(userId, id, version, () => getDb().prepare('DELETE FROM design_templates WHERE id = ?').run(id), 'design.template_delete');

// ---------- small copies (issue #274) ----------
/** A design saved in the browser also keeps a small picture of itself, for the lists and the newsletter. */
export const SMALL = { bytes: 400 * 1024, width: 1200 } as const;
export interface DesignPicture { bytes: Uint8Array; type: 'image/png' | 'image/webp' | 'image/jpeg'; version: number; width: number; height: number }

const mark = (parts: string[]): string => createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 24);
const hasPhone = (design: Design): boolean => design.layers.some((l) => l.type === 'phone');
const currentPhotoKeys = (draftId: number): string[] => (getDb().prepare('SELECT media_key FROM draft_photos WHERE draft_id = ? ORDER BY position, id').all(draftId) as Row[]).map((r) => String(r.media_key));

/**
 * What a picture depends on besides the design's version: the photos it draws (by their keys as they are now, so a replaced
 * or deleted photo changes it) and, with a phone screen, the story's title, summary and first photo.
 */
function drawnFrom(draftId: number, design: Design): string {
  const here = currentPhotoKeys(draftId);
  const keys = [design.bg.photo ? design.bg.key : '', ...design.layers.flatMap((l) => (l.type === 'photo' ? [l.key] : []))].map((k) => (here.includes(k) ? k : ''));
  if (!hasPhone(design)) return JSON.stringify(keys);
  const { title, summary } = designStory(draftId);
  return JSON.stringify([...keys, here[0] ?? '', `words:${mark([title, summary])}`]);
}

/** What an open page of a design draws from. It comes back with the picture, so one drawn from older words or photos is not kept. */
export function pageMark(draftId: number): string {
  const here = currentPhotoKeys(draftId);
  const { title, summary } = designStory(draftId);
  return `${mark([...here].sort())}.${mark([title, summary, here[0] ?? ''])}`;
}

/**
 * The stored picture of a design, only while it is of the design as it is now (the same version and photos). For the
 * dashboard's lists and anything that wants a saved design's picture: the caller decides who may see it (designAccess()).
 */
export function designPicture(id: number): DesignPicture | null {
  const found = getDesign(id);
  const r = found && (getDb().prepare('SELECT version, photo_keys, type, bytes FROM design_thumbs WHERE design_id = ?').get(id) as Row | undefined);
  if (!found || !r || Number(r.version) !== found.version || String(r.photo_keys) !== drawnFrom(found.draftId, found.design)) return null;
  const bytes = r.bytes as Uint8Array;
  const size = imageSizeOfBytes(Buffer.from(bytes));
  return { bytes, type: String(r.type) as DesignPicture['type'], version: found.version, width: size?.width ?? SMALL.width, height: size?.height ?? 675 };
}

/** The version of a design's picture when it is current, else null. Reads the design but not the picture itself. */
export function pictureVersion(id: number): number | null {
  const r = getDb().prepare('SELECT version, photo_keys FROM design_thumbs WHERE design_id = ?').get(id) as Row | undefined;
  const found = r && getDesign(id);
  return found && Number(r.version) === found.version && String(r.photo_keys) === drawnFrom(found.draftId, found.design) ? found.version : null;
}

/** For the newsletter: the newest designs this person may open that have a picture as they are now. The words are its description. */
export function designPictures(actor: Actor): { id: number; name: string; title: string; version: number; words: string }[] {
  if (!featureOn('designs')) return [];
  const scope = scopeSql(draftScope(actor));
  const rows = getDb().prepare(`SELECT x.id, d.title AS title FROM designs x JOIN design_thumbs t ON t.design_id = x.id AND t.version = x.version JOIN drafts d ON d.id = x.draft_id WHERE 1 = 1${scope.sql ? ` AND ${scope.sql}` : ''}${hiddenKindSql('d.')} ORDER BY x.updated_at DESC, x.id DESC LIMIT 30`)
    .all(...scope.args) as Row[];
  return rows.flatMap((r) => {
    const id = Number(r.id), version = pictureVersion(id), found = version === null ? null : getDesign(id);
    if (!found || version === null) return [];
    const words = found.design.layers.flatMap((l) => (l.type === 'text' && l.text.trim() ? [l.text.replace(/\s+/g, ' ').trim()] : [])).join('. ');
    return [{ id, name: found.name, title: String(r.title || 'Untitled story'), version, words }];
  });
}

/** Takes the browser's picture through the same checks as any photo. */
export function savePicture(userId: number, id: number, version: number, sent: Uint8Array, from: string): DesignResult<number> {
  if (!sent.length || sent.length > SMALL.bytes) return fail('invalid', 'That picture is too large.');
  const clean = cleanImage(sent);
  if (!clean.ok || clean.ext === 'avif') return fail('invalid', 'That is not a JPEG, PNG or WebP picture.');
  const size = imageSizeOfBytes(Buffer.from(clean.bytes));
  if (!size || size.width > SMALL.width || size.height > SMALL.width * 2) return fail('invalid', 'That picture is too large.');
  return tx((): DesignResult<number> => {
    const now = held(id);
    if (!now) return fail('hidden');
    const no = writable(userId, now.draft_id);
    if (no) return no;
    if (now.version !== version) return fail('conflict');
    const found = getDesign(id)!;
    const [photos, words] = pageMark(now.draft_id).split('.');
    const [hadPhotos, hadWords] = from.split('.');
    if (photos !== hadPhotos || (hasPhone(found.design) && words !== hadWords)) return fail('conflict', 'The story changed after this picture was drawn.');
    getDb().prepare('INSERT OR REPLACE INTO design_thumbs (design_id, version, photo_keys, type, bytes) VALUES (?, ?, ?, ?, ?)')
      .run(id, version, drawnFrom(now.draft_id, found.design), `image/${clean.ext === 'jpg' ? 'jpeg' : clean.ext}`, clean.bytes);
    return { ok: true, value: version };
  });
}
