// The only place that decides what a signed-in person may do (issue #177). Pure functions over (actor, action, item):
// no database (the only imports are the section list and the review states), and everything that is not recognised is refused. Loading the actor
// or an item for a check is src/lib/draft-access.ts. The AI agent, Studio, the public form and the scheduler's own
// housekeeping are not people and never come here.
//
// Section editors (issue #178): full draft and story actions where the item's PRIMARY section is one of theirs (never
// Featured), Contributor rights on drafts they started elsewhere, nothing else. With no valid section they are a
// Contributor. Additional sections never grant anything.
import { writerMayEdit } from './review-state.ts';
import { canonicalSectionKey } from './site.ts';
import { sections } from './sections.ts';

export type Level = 'admin' | 'editor' | 'section' | 'contributor';

export interface Actor {
  id: number;
  /** users.role: 'admin' or 'editor'. */
  role: string;
  /** users.access: 'full' makes a non-administrator an Editor, 'section' a section editor; anything else is a Contributor. */
  access?: string | null;
  /** user_sections, as a list or the comma-joined text of group_concat. Only meaningful for a section editor. */
  sections?: readonly string[] | string | null;
  /** When given, only 'active' may do anything. */
  status?: string;
}

/** What a decision about a draft needs. */
export interface DraftItem {
  createdBy: number | null;
  source: string;
  status: string;
  /** It has (or had) a live story: a slug or any published marker. */
  everLive: boolean;
  /** A scheduled publish is still going to run. */
  scheduled: boolean;
  section: string;
  /** The effective review step (issue #179, review-state.ts). Anything but 'draft' or 'changes' is read only for a writer. */
  reviewState: string;
}

/** What a decision about a live story needs. */
export interface StoryItem {
  section: string;
}

/** Actions that need no item. */
export const GLOBAL_ACTIONS = ['admin.manage', 'editors.view', 'account.manage', 'draft.create', 'bulk.use', 'story.list', 'submission.notify', 'media.use', 'media.manage', 'author.manage', 'author.link', 'church.manage', 'church.link', 'correction.remove', 'page.manage', 'topic.manage', 'profile.edit', 'services.manage'] as const;
export type GlobalAction = (typeof GLOBAL_ACTIONS)[number];
/** Actions on one draft. */
export const DRAFT_ACTIONS = ['draft.view', 'draft.edit', 'draft.publish', 'draft.schedule', 'draft.unschedule', 'draft.reject', 'draft.restore', 'draft.feature', 'draft.set_issue', 'draft.private', 'draft.submit', 'draft.withdraw', 'draft.request_changes', 'draft.approve', 'draft.assign', 'draft.note'] as const;
/** Actions on one live story. */
// story.note (issue #191): add an "Updated" or "Correction" note when publishing a change over this story.
export const STORY_ACTIONS = ['story.edit', 'story.unpublish', 'story.feature', 'story.note'] as const;
export const ACTIONS = [...GLOBAL_ACTIONS, ...DRAFT_ACTIONS, ...STORY_ACTIONS] as const;
export type Action = (typeof ACTIONS)[number];

/** null = not a person we recognise: refused everything. */
export function effectiveLevel(actor: Actor | null | undefined): Level | null {
  if (!actor || !Number.isInteger(actor.id) || actor.id <= 0) return null;
  if (actor.status !== undefined && actor.status !== 'active') return null;
  if (actor.role === 'admin') return 'admin';
  if (actor.role !== 'editor') return null;
  return actor.access === 'full' ? 'editor' : actor.access === 'section' ? 'section' : 'contributor';
}

/** Where a person starts after signing in (issue #180): My work for Contributors only, the lists for everyone else. */
export function homePath(actor: Actor | null | undefined): '/admin' | '/admin/my-work' {
  return effectiveLevel(actor) === 'contributor' ? '/admin/my-work' : '/admin';
}

/** May this person publish any draft at all, so "sent for review" can ever reach them (issue #181)? */
export function mayReview(actor: Actor | null | undefined): boolean {
  const level = rights(actor);
  return level !== null && level !== 'contributor';
}

/** The valid section keys in a stored or posted value: the columns alias mapped, unknown and retired ones dropped, in the order shown. */
export function sectionKeys(value: unknown): string[] {
  const list = typeof value === 'string' ? value.split(',') : Array.isArray(value) ? value : [];
  const found = new Set(list.map((k) => canonicalSectionKey(k)));
  // The sections in use now. A retired one is NOT read as its replacement: a retirement never gives anyone a section.
  return sections().map((s) => s.key).filter((k) => found.has(k));
}

/** The same person once a section has been retired: it is gone from what they hold (issue #188). */
export const withoutSection = (actor: Actor, retired: string): Actor => ({ ...actor, sections: (typeof actor.sections === 'string' ? actor.sections.split(',') : actor.sections ?? []).filter((k) => k !== retired) });

/** The sections a section editor looks after; empty for everyone else. */
export const sectionsOf = (actor: Actor | null | undefined): string[] => (effectiveLevel(actor) === 'section' ? sectionKeys(actor!.sections) : []);

/** The level decisions use: a section editor with no valid section left has Contributor rights only. */
function rights(actor: Actor | null | undefined): Level | null {
  const level = effectiveLevel(actor);
  return level === 'section' && sectionsOf(actor).length === 0 ? 'contributor' : level;
}

export const LEVEL_LABEL: Record<Level, string> = { admin: 'Administrator', editor: 'Editor', section: 'Section editor', contributor: 'Contributor' };
export const levelLabel = (actor: Actor | null | undefined): string => LEVEL_LABEL[effectiveLevel(actor) ?? 'contributor'];

/** The stored (role, access) pair for a role an administrator picked, or null for anything else. */
export function storedLevel(level: string): { role: 'admin' | 'editor'; access: 'full' | 'section' | 'contributor' } | null {
  if (level === 'admin') return { role: 'admin', access: 'full' };
  if (level === 'editor') return { role: 'editor', access: 'full' };
  if (level === 'section') return { role: 'editor', access: 'section' };
  if (level === 'contributor') return { role: 'editor', access: 'contributor' };
  return null;
}

/** A Contributor's own draft: they made it in the dashboard and it has never been live. */
const isOwn = (actor: Actor, item: DraftItem) => item.createdBy === actor.id && item.source === 'editor' && item.everLive === false;

/** Their own draft with no pending schedule: the only one a person may move where they have no rights. */
const isFreeOwn = (actor: Actor, item: DraftItem) => isOwn(actor, item) && item.scheduled === false;

function canDraft(actor: Actor, level: Level, action: (typeof DRAFT_ACTIONS)[number], item: DraftItem): boolean {
  if (level === 'admin' || level === 'editor') return true;
  // A section editor: everything but Featured on a draft whose primary section is theirs; elsewhere as a Contributor.
  if (level === 'section' && sectionsOf(actor).includes(item.section)) return action !== 'draft.feature';
  if (!isOwn(actor, item)) return false;
  // Notes (issue #180): anyone who may open the draft reads and writes them.
  if (action === 'draft.view' || action === 'draft.note') return true;
  const open = item.status === 'new' || item.status === 'in_review';
  // Once someone has scheduled it, a change would go live without anyone reading it: read only until the schedule is gone.
  // While it waits for review or is approved (issue #179), it is read only until it is withdrawn or sent back.
  if (action === 'draft.edit') return open && item.scheduled === false && writerMayEdit(item.reviewState);
  // Sending it for review and taking it back; the state machine says from which step.
  return open && (action === 'draft.submit' || action === 'draft.withdraw');
}

export function can(actor: Actor | null | undefined, action: string, item?: DraftItem | StoryItem | null): boolean {
  const level = rights(actor);
  if (!level || !actor) return false;
  if ((GLOBAL_ACTIONS as readonly string[]).includes(action)) {
    if (level === 'admin') return true;
    // Pages (issue #189): Editors and administrators only, like the profiles below.
    // Author profiles (issue #184) and church and school entries (issue #185): Editors and administrators manage them; only
    // administrators link existing stories. Only an administrator takes a published correction down (issue #191).
    // Topics and series (issue #190) are managed by Editors and administrators too.
    // Keys for outside services (issue #247) are the administrators' only.
    if (action === 'services.manage' || action === 'admin.manage' || action === 'author.link' || action === 'church.link' || action === 'correction.remove') return false;
    if (level === 'editor') return true;
    // My profile (issue #219): everyone, for the profile connected to their own login only (the routes take no other).
    // Approving, connecting and sending back are author.manage.
    if (action === 'profile.edit') return true;
    // The photo library (issue #183): everyone may look, choose and upload; only Editors and administrators change details or delete.
    if (action === 'account.manage' || action === 'draft.create' || action === 'media.use') return true;
    // A section editor gets the lists, bulk actions and submission notices (each still checked per item), not the accounts list.
    return level === 'section' && action !== 'editors.view' && action !== 'media.manage' && action !== 'author.manage' && action !== 'church.manage' && action !== 'page.manage' && action !== 'topic.manage';
  }
  if (!item) return false;
  if ((DRAFT_ACTIONS as readonly string[]).includes(action)) return canDraft(actor, level, action as (typeof DRAFT_ACTIONS)[number], item as DraftItem);
  if ((STORY_ACTIONS as readonly string[]).includes(action)) {
    if (level === 'admin' || level === 'editor') return true;
    return level === 'section' && action !== 'story.feature' && sectionsOf(actor).includes(item.section);
  }
  return false;
}

/**
 * May this person be given this draft to work on (issue #180)? An open draft they may open and edit. The one carve-out: a
 * writer's own draft waiting for review or approved still counts, because it can be sent back to them. An assignment
 * never grants anything; this only says who may be named, and when a name no longer fits ("Needs a new owner").
 * src/lib/work-sql.ts says the same in SQL.
 */
export function canBeAssigned(actor: Actor | null | undefined, item: DraftItem | null): boolean {
  return !!item && (item.status === 'new' || item.status === 'in_review') && can(actor, 'draft.edit', { ...item, reviewState: 'draft' });
}

/** For a route: 'hidden' answers 404 (the draft's existence is private), 'forbidden' answers 403. */
export function decideDraft(actor: Actor | null | undefined, action: string, item: DraftItem | null): 'ok' | 'forbidden' | 'hidden' {
  if (!item || !can(actor, 'draft.view', item)) return 'hidden';
  return can(actor, action, item) ? 'ok' : 'forbidden';
}

/**
 * May the primary section of a draft this person can edit change from item.section (the stored one) to `to`?
 * A section editor needs both, except on a draft they started themselves and that nobody has scheduled, where they choose
 * freely as a Contributor does (they can publish it only if it ends up in one of their sections). While it is scheduled,
 * a move would carry the scheduler's authority somewhere the mover has none.
 */
export function mayMoveDraft(actor: Actor | null | undefined, item: DraftItem, to: string): boolean {
  const level = rights(actor);
  if (!level || !actor) return false;
  if (to === item.section || level === 'admin' || level === 'editor' || isFreeOwn(actor, item)) return true;
  const mine = sectionsOf(actor);
  return level === 'section' && mine.includes(item.section) && mine.includes(to);
}

/** The same for a live story: both sections, no exception. */
export function mayMoveStory(actor: Actor | null | undefined, from: string, to: string): boolean {
  return can(actor, 'story.edit', { section: from }) && can(actor, 'story.edit', { section: to });
}

/** Primary sections to offer for a draft: null = all. The stored one is always kept in the menu by the caller. */
export function sectionChoices(actor: Actor | null | undefined, item: DraftItem): string[] | null {
  return rights(actor) === 'section' && !isFreeOwn(actor!, item) ? sectionsOf(actor) : null;
}

/** The additional sections this person may add or remove: null = any. */
export function extraChoices(actor: Actor | null | undefined): string[] | null {
  return rights(actor) === 'section' ? sectionsOf(actor) : null;
}

/**
 * What additional sections to store when this person posts `posted`: a section editor changes only their own keys; the
 * others already stored are kept, and forged ones are ignored.
 */
export function mergeAdditional<T extends string>(actor: Actor | null | undefined, stored: readonly T[], posted: readonly T[]): T[] {
  const mine = extraChoices(actor);
  if (!mine) return [...posted];
  return [...stored.filter((k) => !mine.includes(k)), ...posted.filter((k) => mine.includes(k))];
}

/** Which drafts a person's lists, counts and badges cover: their own as a Contributor, plus (section editor) `sections`. */
export type DraftScope = 'all' | 'none' | { own: number; sections?: string[] };
export function draftScope(actor: Actor | null | undefined): DraftScope {
  const level = rights(actor);
  if (!level || !actor) return 'none';
  if (level === 'contributor') return { own: actor.id };
  return level === 'section' ? { own: actor.id, sections: sectionsOf(actor) } : 'all';
}

/** Which live stories a person's lists and counts cover, by primary section. */
export type StoryScope = 'all' | 'none' | { sections: string[] };
export function storyScope(actor: Actor | null | undefined): StoryScope {
  const level = rights(actor);
  if (level === 'admin' || level === 'editor') return 'all';
  return level === 'section' ? { sections: sectionsOf(actor) } : 'none';
}

// The first layer (src/middleware.ts): a Contributor reaches only these admin addresses; a new route is refused until listed.
const CONTRIBUTOR_PATHS: RegExp[] = [
  /^\/admin(\/announcements|\/events|\/my-work|\/calendar|\/drafts|\/drafts\/\d{1,12}(\/notes)?|\/account|\/login|\/2fa|\/2fa\/setup)?$/,
  /^\/admin\/invite\/[^/]+$/,
  /^\/admin\/media(\/pick|\/[0-9a-f]{64})?$/,
  /^\/admin\/profile(\/photo)?$/,
  /^\/api\/admin\/profile\/check$/,
  /^\/api\/admin\/media\/[0-9a-f]{64}$/,
  /^\/admin\/oauth\/(google|microsoft)(\/callback)?$/,
  /^\/api\/admin\/(logout|layouts|drafts\/new)$/,
  /^\/api\/admin\/passkeys\/(options|login\/options|register\/options)$/,
  /^\/api\/admin\/drafts\/\d{1,12}\/[a-z]+$/,
  /^\/admin\/drafts\/\d{1,12}\/canvas$/,
  /^\/api\/admin\/photos\/\d{1,12}$/,
];
/** What a section editor reaches as well (each route still checks every item). */
const SECTION_PATHS: RegExp[] = [/^\/admin\/(published|bulk)$/, /^\/admin\/drafts\/\d{1,12}\/publish$/, /^\/api\/admin\/stories\/(edit|unpublish)$/];
export function mayReachPath(actor: Actor | null | undefined, path: string): boolean {
  const level = rights(actor);
  if (level === 'contributor') return CONTRIBUTOR_PATHS.some((re) => re.test(path));
  if (level === 'section') return [...CONTRIBUTOR_PATHS, ...SECTION_PATHS].some((re) => re.test(path));
  return level !== null;
}
