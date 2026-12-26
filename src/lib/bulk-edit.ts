// Bulk edit of a few fields on drafts and live stories (issue #89). Only the fields the editor ticks change; everything
// else is carried over as stored. Drafts go through the editor's own version-checked save (which records a revision);
// live stories go through the story writer (one transaction, rev bumped, edited_at set, search entry, cache invalidation).
// Audit entries list field NAMES only, never values.
import { contentProblems, publishingRules } from './publishing';
import { featureOn, kindOn } from './features';
import { groupAllowed, groupNames, groupWord } from './groups';
import { getDraft, getDraftBySlug, isEditable, saveDraft, type DraftFields } from './drafts';
import { editLiveStory, validSlug } from './story-publish';
import { sections, getSection, isValidArea, normalizeAdditionalSections, parseAdditionalSections, currentPlace, currentSectionKey, retirements } from './sections';
import { validDate } from './storyfile';
import { EditorError, ERRORS } from './messages';
import { audit } from './auth/audit';
import { loadActor, loadDraftItem, userMay, storyItem, storyGroup } from './draft-access';
import { can, mayMoveDraft, mergeAdditional, type Actor } from './permissions';
import { normalizeAnnouncement, type Announcement } from './announcement';
import { getStoryBySlug } from './story-store';
import { magazineOn, monthName, place as placeInMagazine, sectionOptions, validIssueMonth } from './magazine';

/** What the editor ticked. A key that is absent is never touched. */
export interface EditChanges {
  /** New primary section and its category ('' when the section has none). */
  section?: { section: string; area: string };
  /** A category only, checked against each item's own section. */
  area?: string;
  add?: string[];
  remove?: string[];
  featured?: boolean;
  date?: string;
  /** Content type (issue #154). `eventDate` applies to every item set to Event. */
  contentType?: 'story' | 'announcement' | 'event';
  eventDate?: string;
  /** Conference or group (issue #267); '' = none. */
  group?: string;
  /** Issue #269: the magazine month ('' takes it out) and section. Planning information, so it is written by magazine.ts and never through a save. */
  magazine?: { month: string; section?: string };
}

export type EditResult = { ok: true; title: string; slug?: string; changed: string[] } | { ok: false; reason: string; code?: 'conflict' };

/** Every form field the edit step uses; the confirmation and retry forms carry them forward. */
export const EDIT_FORM_KEYS = ['tick_section', 'e_section', 'tick_area', 'e_area', 'tick_add', 'e_add', 'tick_remove', 'e_remove', 'tick_featured', 'e_featured', 'tick_date', 'e_date', 'tick_type', 'e_type', 'e_event_date', 'tick_group', 'e_group', 'tick_magazine', 'e_magazine_month', 'e_magazine_section'];

const allAreas = () => sections().flatMap((s) => (s.areas ?? []).map((a) => ({ section: s, key: a.key, label: a.label })));
const sectionLabelOf = (key: string) => getSection(key)?.label ?? key;

/** Read the ticked fields. Returns `error` (plain words) when nothing is ticked or a ticked value is not valid. */
export function parseEditChanges(form: FormData): { changes: EditChanges; error?: string } {
  const changes: EditChanges = {};
  const ticked = (k: string) => form.get(`tick_${k}`) !== null;
  const text = (k: string) => (typeof form.get(k) === 'string' ? String(form.get(k)) : '');
  const list = (k: string) => form.getAll(k).filter((v): v is string => typeof v === 'string');
  const fail = (error: string) => ({ changes: {} as EditChanges, error });
  if (ticked('section')) {
    const [rawSection, rawArea = ''] = text('e_section').split('|');
    const { section, area } = currentPlace(rawSection, rawArea);
    if (!getSection(section) || !isValidArea(section, area || undefined)) return fail('Choose a section and category from the list.');
    changes.section = { section, area };
  }
  if (ticked('area')) {
    const area = text('e_area');
    if (!allAreas().some((a) => a.key === area)) return fail('Choose a category from the list.');
    if (changes.section) return fail('Change either the section and category together, or the category alone, not both.');
    changes.area = area;
  }
  for (const k of ['add', 'remove'] as const) {
    if (!ticked(k)) continue;
    // Taking away a retired section must not take away the one that replaced it.
    if (k === 'remove' && list('e_remove').some((v) => retirements().has(v))) return fail('A section you chose to remove has since been retired. Reload the page and choose again.');
    const keys = list(`e_${k}`).map((v) => currentSectionKey(v));
    const known = sections().map((s) => s.key);
    if (!keys.length || keys.some((v) => !known.includes(v as never))) return fail(`Choose at least one section to ${k}.`);
    changes[k] = known.filter((key) => keys.includes(key));
  }
  if (changes.add?.some((key) => changes.remove?.includes(key))) return fail('A section cannot be both added and removed.');
  if (ticked('featured')) {
    const v = text('e_featured');
    if (v !== 'on' && v !== 'off') return fail('Choose whether the stories are featured or not.');
    changes.featured = v === 'on';
  }
  if (ticked('date')) {
    const d = text('e_date');
    if (!validDate(d)) return fail('Enter a valid date.');
    changes.date = d;
  }
  if (ticked('type')) {
    const t = text('e_type');
    if (t !== 'story' && t !== 'announcement' && t !== 'event') return fail('Choose Story, Announcement or Event.');
    if (!kindOn(t)) return fail(ERRORS.feature_off);
    changes.contentType = t;
    const d = text('e_event_date').trim();
    if (t === 'event' && d) {
      if (!validDate(d)) return fail('Enter a valid event date.');
      changes.eventDate = d;
    }
  }
  if (ticked('group')) {
    const v = text('e_group');
    const key = v === 'none' ? '' : v;
    if (!featureOn('groups') || !v || !groupAllowed(key)) return fail(ERRORS.bad_group);
    changes.group = key;
  }
  if (ticked('magazine')) {
    const month = text('e_magazine_month') === 'none' ? '' : text('e_magazine_month');
    const section = text('e_magazine_section');
    if (!magazineOn() || (text('e_magazine_month') !== 'none' && !validIssueMonth(month)) || (section && !sectionOptions().some((s) => s.key === section))) return fail(ERRORS.magazine_bad);
    changes.magazine = { month, ...(section ? { section } : {}) };
  }
  if (Object.keys(changes).length === 0) return fail('Tick at least one field to change.');
  return { changes };
}

/** One plain sentence per ticked field, for the confirmation page. */
export function describeChanges(c: EditChanges): string[] {
  const out: string[] = [];
  if (c.section) {
    const area = getSection(c.section.section)?.areas?.find((a) => a.key === c.section!.area)?.label;
    out.push(`Section and category: ${sectionLabelOf(c.section.section)}${area ? ` / ${area}` : ''}`);
  }
  if (c.area) out.push(`Category only: ${allAreas().find((a) => a.key === c.area)?.label} (an item whose section has no such category is skipped, with a reason)`);
  if (c.add) out.push(`Additional sections: add ${c.add.map(sectionLabelOf).join(', ')}`);
  if (c.remove) out.push(`Additional sections: remove ${c.remove.map(sectionLabelOf).join(', ')}`);
  if (c.featured !== undefined) out.push(`Featured: ${c.featured ? 'on' : 'off'}`);
  if (c.date) out.push(`Date: ${c.date}`);
  if (c.contentType) {
    const label = { story: 'Story (any event date, location, links and video are cleared)', announcement: 'Announcement', event: c.eventDate ? `Event (items without an event date get ${c.eventDate}; an existing event date is kept)` : 'Event (an item with no event date is skipped, with a reason)' }[c.contentType];
    out.push(`Content type: ${label}`);
  }
  if (c.magazine) {
    const name = c.magazine.section && sectionOptions().find((s) => s.key === c.magazine!.section)?.name;
    out.push(c.magazine.month ? `Magazine: the ${monthName(c.magazine.month)} issue${name ? `, in ${name}` : ''}` : 'Magazine: taken out of the issue');
  }
  if (c.group !== undefined) out.push(`${groupWord()}: ${c.group ? groupNames().get(c.group) ?? c.group : 'None'}`);
  return out;
}

interface EditTarget { contentType?: string; section: string; area?: string; column?: string; additionalSections?: string[]; featured: boolean; date: string; announcement?: Announcement | null; groupKey?: string }
interface Patch { groupKey?: string; contentType?: ''; section: string; area: string; column: string; additionalSections: string[]; featured: boolean; date: string; announcement?: Announcement | null }

/**
 * The announcement an item gets from the ticked content type. Story clears it; Announcement keeps what is stored (an event's
 * details carry over) or starts empty; Event needs a date: an item's own date is kept, and the bulk date only fills items that have none. The result goes through
 * normalizeAnnouncement, and an item that fails it is refused with nothing changed.
 */
function nextAnnouncement(cur: Announcement | null, c: EditChanges): { ok: true; value: Announcement | null } | { ok: false; reason: string } {
  if (c.contentType === 'story') return { ok: true, value: null };
  const eventDate = cur?.eventDate ?? (c.contentType === 'event' ? c.eventDate : undefined);
  if (c.contentType === 'event' && !eventDate) return { ok: false, reason: 'An event needs a date, and this item has none. Enter an event date for the batch, or open it to set one. Nothing was changed.' };
  try {
    return { ok: true, value: normalizeAnnouncement({ ...(cur ?? { links: [] }), kind: c.contentType, ...(eventDate ? { eventDate } : {}) }) };
  } catch (e) {
    return { ok: false, reason: `${(e as Error).message} Nothing was changed.` };
  }
}

/**
 * Apply the ticked changes to one item's current values; everything not ticked is carried over. A section change does not
 * move the old primary into the extras, and the new primary is dropped from the extras (the rule everywhere else, see
 * docs/MULTIPLE-SECTIONS.md). Returns the new values and the NAMES of the fields that really changed.
 */
export function applyEdit(cur: EditTarget, c: EditChanges, actor: Actor | null): { ok: true; patch: Patch; changed: string[] } | { ok: false; reason: string } {
  let section = cur.section;
  let area = cur.area ?? '';
  if (c.section) { section = c.section.section; area = c.section.area; }
  if (c.area !== undefined) {
    if (!isValidArea(section, c.area)) return { ok: false, reason: `The category "${allAreas().find((a) => a.key === c.area)?.label}" does not belong to this item's section (${sectionLabelOf(section)}). Nothing was changed.` };
    area = c.area;
  }
  const extras = new Set<string>(cur.additionalSections ?? []);
  for (const k of c.add ?? []) extras.add(k);
  for (const k of c.remove ?? []) extras.delete(k);
  // Issue #178: a section editor adds and removes only their own sections; the others stored stay.
  const additionalSections = parseAdditionalSections(mergeAdditional(actor, cur.additionalSections ?? [], [...extras]), section);
  const patch: Patch = { section, area, column: '', additionalSections, featured: c.featured ?? cur.featured, date: c.date ?? cur.date };
  if (c.contentType) {
    const next = nextAnnouncement(cur.announcement ?? null, c);
    if (!next.ok) return next;
    patch.contentType = ''; // issue #259: an item has one type
    patch.announcement = next.value;
  }
  if (c.group !== undefined) patch.groupKey = c.group;
  const before = parseAdditionalSections(cur.additionalSections ?? [], cur.section);
  const changed: string[] = [];
  if (patch.section !== cur.section) changed.push('section');
  if (patch.area !== (cur.area ?? '')) changed.push('area');
  if (JSON.stringify(before) !== JSON.stringify(additionalSections)) changed.push('additionalSections');
  if (patch.featured !== cur.featured) changed.push('featured');
  if (patch.date !== cur.date) changed.push('date');
  if (patch.groupKey !== undefined && patch.groupKey !== (cur.groupKey ?? '')) changed.push('group');
  if (c.contentType && (JSON.stringify(patch.announcement ?? null) !== JSON.stringify(cur.announcement ?? null) || !!cur.contentType)) changed.push('announcement');
  return { ok: true, patch, changed };
}

/** One answer for a draft or story this person may not open and for a missing one: no title, no details. */
export const CANNOT_OPEN = 'You can’t open this item, or it no longer exists. Nothing was changed.';
const FEATURED_REASON = 'Only an Editor or an administrator can change Featured. Nothing was changed.';

const CONFLICT_REASON = 'Version conflict: this draft was changed after the list loaded, so nothing was changed. Open it to review the changes.';
const writeFailed = (err: unknown) => {
  console.error('[bulk] edit failed', err instanceof Error ? err.message.slice(0, 200) : 'unknown error');
  return { ok: false as const, reason: ERRORS.generic };
};

/** The magazine field on its own, or after the other changes went through. Its own checks, in magazine.ts. */
function withMagazine(result: EditResult, work: string, changes: EditChanges, userId: number, ip: string): EditResult {
  if (!result.ok || !changes.magazine) return result;
  const placed = placeInMagazine(userId, work, changes.magazine, ip);
  if (placed === 'saved') return { ...result, changed: [...result.changed, 'magazine'] };
  if (placed === 'unchanged') return result;
  const why = placed === 'hidden' ? CANNOT_OPEN : ERRORS[placed === 'bad' ? 'magazine_bad' : 'not_allowed'];
  return { ok: false, reason: result.changed.length ? `The other changes were saved, but the magazine choice was not: ${why}` : why };
}
const onlyMagazine = (c: EditChanges) => !!c.magazine && Object.keys(c).length === 1;

/** Edit the ticked fields of one new or in-review draft through the editor's own version-checked save (it records a revision). */
export function editDraftItem(draftId: number, version: number, changes: EditChanges, userId: number, ip: string): EditResult {
  if (!userMay(userId, 'bulk.use')) return { ok: false, reason: ERRORS.not_allowed };
  // Only the magazine: nothing of the draft is read or written, so no version is compared.
  if (onlyMagazine(changes)) {
    const seen = can(loadActor(userId), 'draft.view', loadDraftItem(draftId)) ? getDraft(draftId) : null;
    if (!seen) return { ok: false, reason: CANNOT_OPEN };
    return withMagazine({ ok: true, title: seen.title || 'Untitled story', changed: [] }, `d:${draftId}`, changes, userId, ip);
  }
  return withMagazine(editDraftContent(draftId, version, changes, userId, ip), `d:${draftId}`, changes, userId, ip);
}

function editDraftContent(draftId: number, version: number, changes: EditChanges, userId: number, ip: string): EditResult {
  const actor = loadActor(userId), item = loadDraftItem(draftId);
  if (!can(actor, 'draft.view', item)) return { ok: false, reason: CANNOT_OPEN };
  const draft = getDraft(draftId);
  if (!draft) return { ok: false, reason: CANNOT_OPEN };
  if (!isEditable(draft)) return { ok: false, reason: 'Only a new or opened draft can be edited. This one is closed.' };
  if (version !== draft.updatedAt) return { ok: false, reason: CONFLICT_REASON, code: 'conflict' };
  if (!can(actor, 'draft.edit', item)) return { ok: false, reason: item!.off ? ERRORS.feature_off : ERRORS.not_allowed };
  if (changes.featured !== undefined && !can(actor, 'draft.feature', item)) return { ok: false, reason: FEATURED_REASON };
  const applied = applyEdit({ ...draft, groupKey: item!.group }, changes, actor);
  if (!applied.ok) return applied;
  const toGroup = applied.patch.groupKey ?? item!.group;
  if (changes.featured !== undefined && !can(actor, 'draft.feature', { ...item!, section: applied.patch.section, group: toGroup })) return { ok: false, reason: FEATURED_REASON };
  if (!mayMoveDraft(actor, item!, applied.patch.section, toGroup)) return { ok: false, reason: toGroup === item!.group ? ERRORS.section_not_yours : ERRORS.group_not_yours };
  const title = draft.title || 'Untitled story';
  if (applied.changed.length === 0) return { ok: true, title, changed: [] };
  // An explicit whitelist of editorial fields (never contact details). storyBlocks stays undefined (and announcement unless the content type is ticked) so the save keeps them.
  const fields: DraftFields = {
    title: draft.title, dek: draft.dek, section: applied.patch.section, additionalSections: applied.patch.additionalSections, area: applied.patch.area,
    column: applied.patch.column, author: draft.author, authorTitle: draft.authorTitle, church: draft.church, date: applied.patch.date,
    photoCredit: draft.photoCredit, photoLayout: draft.photoLayout, featured: applied.patch.featured, body: draft.body,
    ...(applied.patch.announcement !== undefined ? { announcement: applied.patch.announcement } : {}),
    ...(applied.patch.contentType === '' ? { contentType: '' } : {}),
    ...(applied.changed.includes('group') ? { groupKey: applied.patch.groupKey } : {}),
  };
  try {
    const r = saveDraft(draft.id, version, fields, new Map(), userId);
    if (!r.ok) return r.reason === 'conflict' ? { ok: false, reason: CONFLICT_REASON, code: 'conflict' } : { ok: false, reason: r.message };
  } catch (err) {
    return writeFailed(err);
  }
  try {
    audit('draft.bulk_edit', { userId, target: `draft:${draft.id}`, detail: { fields: applied.changed }, ip });
  } catch { /* the audit entry is a convenience */ }
  return { ok: true, title, changed: applied.changed };
}

/** Edit the ticked fields of one live story through the story writer. Refused when an open draft is linked to it. */
export function editStoryItem(slug: string, changes: EditChanges, userId: number, ip: string): EditResult {
  if (!userMay(userId, 'bulk.use')) return { ok: false, reason: ERRORS.not_allowed };
  if (!validSlug(slug)) return { ok: false, reason: ERRORS.slug_bad };
  // Only the magazine: an open draft is no reason to refuse, because the story is not touched.
  if (onlyMagazine(changes)) {
    const story = getStoryBySlug(slug, { includeUnpublished: true });
    if (!story || !can(loadActor(userId), 'story.edit', storyItem(slug, story.section))) return { ok: false, reason: CANNOT_OPEN };
    return withMagazine({ ok: true, title: story.title, slug, changed: [] }, `s:${slug}`, changes, userId, ip);
  }
  return withMagazine(editStoryContent(slug, changes, userId, ip), `s:${slug}`, changes, userId, ip);
}

function editStoryContent(slug: string, changes: EditChanges, userId: number, ip: string): EditResult {
  let changed: string[] = [];
  let refusal = '';
  try {
    const out = editLiveStory(slug, userId, (story) => {
      if (story.status !== 'live') { refusal = 'This story is not on the site, so it cannot be edited here.'; return null; }
      const linked = [getDraftBySlug(slug), story.draftId !== undefined ? getDraft(story.draftId) : null];
      if (linked.some((d) => d && isEditable(d))) {
        refusal = 'An open draft exists for this story. Edit it there, so the draft and the live story do not drift apart.';
        return null;
      }
      if (!kindOn(story.announcement?.kind) || !kindOn(story.contentType)) { refusal = ERRORS.feature_off; return null; }
      const actor = loadActor(userId);
      if (changes.featured !== undefined && !can(actor, 'story.feature', storyItem(slug, story.section))) { refusal = FEATURED_REASON; return null; }
      const applied = applyEdit({ ...story, groupKey: story.groupKey ?? storyGroup(slug) }, changes, actor);
      if (!applied.ok) { refusal = applied.reason; return null; }
      // Issue #304: this puts one person's change straight on the site, so the publishing rules hold for the story as it
      // would then read. Nothing is refused when nothing would change.
      if (applied.changed.length) {
        if (publishingRules().secondPerson) { refusal = 'A second person has to approve changes to live stories, so they can’t be bulk edited. Open the story, make the change and ask another editor to publish it.'; return null; }
        const [held] = contentProblems({ kind: (applied.patch.announcement === undefined ? story.announcement : applied.patch.announcement)?.kind, dek: story.dek ?? '', photoAlts: story.photoRows.map((p) => p.alt), body: story.body, blocks: story.storyBlocks });
        if (held) { refusal = ERRORS[held]; return null; }
      }
      if (changes.featured !== undefined && !can(actor, 'story.feature', { ...storyItem(slug, applied.patch.section), ...(applied.patch.groupKey === undefined ? {} : { group: applied.patch.groupKey }) })) { refusal = FEATURED_REASON; return null; }
      changed = applied.changed;
      if (changed.length === 0) return null;
      return {
        section: applied.patch.section, area: applied.patch.area || undefined, column: applied.patch.column || undefined,
        additionalSections: applied.patch.additionalSections, featured: applied.patch.featured, date: applied.patch.date,
        ...(applied.patch.announcement !== undefined ? { announcement: applied.patch.announcement } : {}),
        ...(applied.patch.contentType === '' ? { contentType: '' as const, liveDetails: null } : {}),
        ...(applied.changed.includes('group') ? { groupKey: applied.patch.groupKey } : {}),
      };
    });
    if (!out) return { ok: false, reason: ERRORS.story_missing };
    if (refusal) return { ok: false, reason: refusal };
    if (changed.length) {
      try {
        audit('story.bulk_edit', { userId, target: `story:${slug}`, detail: { fields: changed }, ip });
      } catch { /* the audit entry is a convenience */ }
    }
    return { ok: true, title: out.title, slug, changed };
  } catch (err) {
    if (err instanceof EditorError) return { ok: false, reason: err.message };
    return writeFailed(err);
  }
}
