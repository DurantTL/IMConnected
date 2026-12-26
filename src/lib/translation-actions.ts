// What a person does with versions in the editor (issue #271): make one, say a machine translation was checked, unlink.
import fs from 'node:fs';
import { getDb } from './db';
import { audit } from './auth/audit';
import { createDraft, draftGroup, getDraft, isEditable, listPhotos, takeVersion, tx, uploadFile, writeDraftTopics, writeUpload, removeUploadFiles, type Draft } from './drafts';
import { loadActor, loadDraftItem, storyItem } from './draft-access';
import { can } from './permissions';
import { carryLinkRevs } from './section-tidy';
import { resolveMediaFile } from './media';
import { invalidateStories } from './public-cache';
import { mapStoryPhotos, normalizeStoryBlocks, storyBlocksToMarkdown } from './story-blocks';
import { tagIds } from './topic-rules';
import { kindOn } from './features';
import type { ErrorCode } from './messages';
import { draftTranslation, effective, languageAllowed, languagesOn, markChecked, markMachine, newSetKey, storedCode, versionsOf, writeDraftSet, type Version } from './translations';
import { isLanguageCode } from './languages';

/**
 * The other versions of a draft, as this person may be told about them: a live story as readers see it, with its draft (and
 * that draft's title) only for someone who may open it; anything else only for someone with rights over it.
 */
export function versionsFor(userId: number, draft: Draft): Version[] {
  const actor = loadActor(userId);
  return versionsOf(draftTranslation(draft.id).set)
    .filter((v) => v.draftId !== draft.id && !(v.slug !== null && v.slug === draft.slug))
    .flatMap((v): Version[] => {
      const opens = v.draftId !== null && can(actor, 'draft.view', loadDraftItem(v.draftId));
      if (v.state === 'live') return [opens ? { ...v, title: v.draftTitle ?? v.title } : { ...v, draftId: null, draftTitle: undefined }];
      return opens || (v.draftId === null && can(actor, 'story.edit', storyItem(v.slug, v.section))) ? [v] : [];
    });
}

export type VersionResult = { ok: true; id: number } | { ok: false; code: ErrorCode };

class Refused extends Error { constructor(readonly code: ErrorCode) { super(code); } }

/** The bytes of a draft photo, from its upload or the story's public copy. */
function photoBytes(path: string | null, url: string | null): { bytes: Buffer; ext: string } | null {
  let file: string | null = null;
  if (path) file = uploadFile(path);
  else if (url?.startsWith('/media/')) file = resolveMediaFile(url.slice('/media/'.length))?.file ?? null;
  if (!file) return null;
  const ext = /\.(jpg|png|webp|avif)$/.exec(file)?.[1];
  try { return ext ? { bytes: fs.readFileSync(file), ext } : null; } catch { return null; }
}

/**
 * A new draft in `code`, linked to this one, with its text, photos, section, group, topics and event details, for the
 * person to translate. It is their own draft. Nothing public changes.
 */
export function makeVersion(sourceId: number, code: string, userId: number, ip: string): VersionResult {
  const written: string[] = [];
  try {
    return tx((): VersionResult => {
      const db = getDb();
      const source = getDraft(sourceId);
      const actor = loadActor(userId), item = loadDraftItem(sourceId);
      if (!source || !can(actor, 'draft.view', item)) throw new Refused('draft_gone');
      if (!languagesOn() || !can(actor, 'draft.create')) throw new Refused('not_allowed');
      if (source.modulesUnreadable) throw new Refused('modules_newer');
      if (!kindOn(source.announcement?.kind) || !kindOn(source.contentType)) throw new Refused('feature_off');
      const from = draftTranslation(sourceId);
      if (!isLanguageCode(code) || !languageAllowed(code, '')) throw new Refused('bad_language');
      if (code === effective(from.language) || versionsFor(userId, source).some((v) => v.language === code && v.state !== 'rejected')) throw new Refused('translation_exists');
      let set = from.set;
      if (!set) {
        // Naming a set writes to the source draft, so it takes the right to edit it.
        if (!can(actor, 'draft.edit', item)) throw new Refused('not_allowed');
        set = newSetKey();
        writeDraftSet(sourceId, set);
      }
      const blocks = normalizeStoryBlocks(source.storyBlocks ?? []);
      const id = createDraft({
        source: 'editor', userId,
        fields: {
          title: source.title, dek: source.dek, section: source.section, additionalSections: source.additionalSections, area: source.area,
          author: source.author, authorTitle: source.authorTitle, church: source.church, date: source.date, photoCredit: source.photoCredit,
          photoLayout: source.photoLayout, storyDesign: source.storyDesign, dropCap: source.dropCap, body: source.body, storyBlocks: blocks,
          keyPoints: source.keyPoints, announcement: source.announcement, contentType: source.contentType, liveDetails: source.liveDetails,
          document: source.document, groupKey: draftGroup(sourceId), language: storedCode(code), translationSet: set,
        },
      });
      // Words a machine wrote stay that in a copy, to be checked there: a check is of one draft's version, not of a copy that
      // can then be given any language.
      if (from.machine) markMachine(id);
      // Topics in effect: the draft's choice, else its story's.
      const tags = db.prepare('SELECT COALESCE(d.topics, s.topics) AS t FROM drafts d LEFT JOIN stories s ON s.slug = d.slug WHERE d.id = ?').get(sourceId) as { t: string | null } | undefined;
      writeDraftTopics(id, tagIds(tags?.t));
      // Recordings, clips and documents the source uploaded may be used by the new draft too (the files are shared).
      for (const table of ['draft_audio', 'draft_video', 'draft_documents']) {
        const cols = (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
        db.prepare(`INSERT OR IGNORE INTO ${table} (${cols.join(', ')}) SELECT ${cols.map((c) => (c === 'draft_id' ? '?' : c)).join(', ')} FROM ${table} WHERE draft_id = ?`).run(id, sourceId);
      }
      const moved = new Map<number, number>();
      const insert = db.prepare('INSERT INTO draft_photos (draft_id, path, url, ext, alt, caption, position, created_at, focal_x, focal_y, zoom, fit, fit_fill, library_sha) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
      const shas = new Map((db.prepare('SELECT id, library_sha FROM draft_photos WHERE draft_id = ?').all(sourceId) as { id: number; library_sha: string | null }[]).map((r) => [Number(r.id), r.library_sha]));
      for (const p of listPhotos(sourceId)) {
        let path: string | null = null, url = p.url ?? null, ext: string | null = null;
        const held = photoBytes(p.path ?? null, url);
        if (held) {
          path = writeUpload(id, held.bytes, held.ext);
          written.push(path);
          url = null; ext = held.ext;
        } else if (!url || !/^https:\/\//i.test(url)) throw new Refused('translation_copy');
        const r = insert.run(id, path, url, ext, p.alt, p.caption, p.position, Date.now(), p.focalX ?? 50, p.focalY ?? 50, p.zoom ?? 1, p.fit ?? 'cover', p.fitFill ?? 'blur', shas.get(p.id) ?? null);
        moved.set(p.id, Number(r.lastInsertRowid));
      }
      if (blocks.length) {
        const next = mapStoryPhotos(blocks, (b) => (b.photoId === undefined ? b : { ...b, photoId: moved.get(b.photoId) }));
        db.prepare('UPDATE drafts SET story_blocks = ?, body = ? WHERE id = ?').run(JSON.stringify(next), storyBlocksToMarkdown(next), id);
      }
      audit('draft.create', { userId, target: `draft:${id}`, detail: { source: 'editor', versionOf: sourceId, language: code }, ip });
      return { ok: true, id };
    });
  } catch (err) {
    removeUploadFiles(written);
    if (err instanceof Refused) return { ok: false, code: err.code };
    throw err;
  }
}

/** "I have checked this translation": counts for the version checked. */
export function checkTranslation(id: number, version: number, userId: number, ip: string): { ok: true } | { ok: false; code: ErrorCode } {
  return tx(() => {
    const actor = loadActor(userId), item = loadDraftItem(id);
    const draft = getDraft(id);
    if (!draft || !can(actor, 'draft.view', item)) return { ok: false as const, code: 'draft_gone' as const };
    if (!can(actor, 'translation.check')) return { ok: false as const, code: 'not_allowed' as const };
    if (!isEditable(draft)) return { ok: false as const, code: 'closed' as const };
    if (!markChecked(id, version, userId)) return { ok: false as const, code: 'conflict' as const };
    audit('draft.translation_check', { userId, target: `draft:${id}`, ip });
    return { ok: true as const };
  });
}

/** Take this version out of its set. When both sides are live the public pages change, so it takes the right to publish. */
export function unlinkVersion(id: number, version: number, userId: number, ip: string): { ok: true } | { ok: false; code: ErrorCode } {
  const res = tx(() => {
    const db = getDb();
    const draft = getDraft(id);
    const actor = loadActor(userId), item = loadDraftItem(id);
    if (!draft || !can(actor, 'draft.view', item)) return { ok: false as const, code: 'draft_gone' as const };
    if (!isEditable(draft)) return { ok: false as const, code: 'closed' as const };
    const set = draftTranslation(id).set;
    // Only a version this person may be told about makes it unlinkable: a hidden one is not hinted at.
    const others = versionsFor(userId, draft);
    if (!others.length) return { ok: false as const, code: 'draft_gone' as const };
    const story = draft.slug ? (db.prepare('SELECT status, draft, rev FROM stories WHERE slug = ?').get(draft.slug) as { status: string; draft: number; rev: number } | undefined) : undefined;
    const live = story?.status === 'live' && !story.draft && others.some((v) => v.state === 'live');
    if (!can(actor, live ? 'draft.publish' : 'draft.edit', item)) return { ok: false as const, code: 'not_allowed' as const };
    if (takeVersion(id, version, userId, '', true) === null) return { ok: false as const, code: 'conflict' as const };
    if (story) {
      db.prepare('UPDATE stories SET translation_set = ?, rev = rev + 1 WHERE slug = ?').run(newSetKey(), draft.slug);
      carryLinkRevs(db, draft.slug!, Number(story.rev)); // an Undo of "link existing stories" still works afterwards
      writeDraftSet(id, null);
    } else writeDraftSet(id, '');
    audit('draft.translation_unlink', { userId, target: `draft:${id}`, ip });
    return { ok: true as const };
  });
  if (res.ok) invalidateStories();
  return res;
}
