// The only place that decides what a signed-in person may do (issues #177, #244). Pure functions over
// (actor, action, item): no database (the only imports are the permission catalogue, the section list and the review
// states), and everything that is not recognised is refused. Loading the actor or an item for a check is
// src/lib/draft-access.ts. The AI agent, Studio, the public form and the scheduler's own housekeeping are not people and
// never come here.
//
// A person has one role (built in or made by the organization), which lists permissions from permission-catalogue.ts,
// plus extras of their own (a permission given or removed, optionally until a date, checked at the time of the decision).
// Story and draft permissions have a scope: everything, the person's sections (the item's PRIMARY section; additional
// sections never grant anything), their conferences or groups (the item's one group; issue #267, only while that feature
// is on), or their own. Fixed rules no role changes: administrators hold everything; writing
// your own drafts belongs to every role; someone who may not publish a draft edits it
// only where the review state machine lets a writer; a role, permission or scope that is not recognised grants nothing.
import { BUILTIN_ROLES, BUILTIN_ROLE_IDS, FLOOR, PERMISSIONS, grantable, permission, validScope, type Scope } from './permission-catalogue.ts';
import { writerMayEdit } from './review-state.ts';
import { canonicalSectionKey } from './site.ts';
import { sections } from './sections.ts';
import { actionOff, featureOn } from './features.ts';

export type Level = 'admin' | 'editor' | 'section' | 'contributor';

export interface Actor {
  id: number;
  /** users.role: 'admin' or 'editor'. */
  role: string;
  /** users.access: what an older image reads. Decides the built-in role when none is stored. */
  access?: string | null;
  /** user_sections, as a list or the comma-joined text of group_concat. Only meaningful for section-scoped rights. */
  sections?: readonly string[] | string | null;
  /** user_groups that are still in use (issue #267). Only meaningful for group-scoped rights. */
  groups?: readonly string[];
  /** All of user_groups, retired ones too: only for judging what may be passed on. */
  groupsStored?: readonly string[];
  /** When given, only 'active' may do anything. */
  status?: string;
  /** The role as loaded from the database (actor-sql.ts). */
  roleId?: string | null;
  roleName?: string | null;
  /** Issue #250: they chose the new dashboard. It changes where they start and how it looks, never what they may do. */
  newDashboard?: boolean;
  /** Issue #298: the new dashboard's color choice; how it looks, nothing else. */
  colorScheme?: 'device' | 'light' | 'dark';
  /** The role's (permission, scope) rows; null = the role is not known, which grants nothing; absent = built in. */
  rolePermissions?: readonly (readonly [string, string])[] | null;
  /** This person's own (permission, 'grant' | 'remove', scope, end time or null) rows. */
  extras?: readonly (readonly [string, string, string, number | null])[] | null;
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
  /** Its conference or group (issue #267); '' = none. */
  group: string;
  /** The effective review step (issue #179, review-state.ts). Anything but 'draft' or 'changes' is read only for a writer. */
  reviewState: string;
  /** Its type (announcement or event) is turned off (issue #296). */
  off?: boolean;
}

/** What a decision about a live story needs. `createdBy` is who started it in the dashboard; absent = nobody's own. */
export interface StoryItem {
  section: string;
  group: string;
  createdBy?: number | null;
  off?: boolean;
}

/** Actions that need no item. */
export const GLOBAL_ACTIONS = [
  'admin.manage', 'editors.view', 'account.manage', 'draft.create', 'bulk.use', 'story.list', 'submission.notify', 'media.use', 'media.manage', 'author.manage', 'author.link', 'church.manage', 'church.link', 'correction.remove', 'page.manage', 'topic.manage', 'profile.edit',
  'calendar.view', 'notes.moderate', 'issue.manage', 'navigation.manage', 'sections.manage', 'groups.manage', 'language.manage', 'translation.check', 'homepage.manage', 'chrome.manage', 'appearance.manage', 'backups.manage', 'people.manage', 'roles.manage', 'activity.view', 'services.manage', 'newsletter.connect', 'social.connect', 'security.manage', 'notices.manage', 'organization.manage', 'features.manage', 'publishing.manage', 'storage.view', 'guide.manage', 'redirects.manage', 'search.manage', 'google.manage', 'podcast.manage', 'sitecheck.view',
  'magazine.view', 'magazine.manage', 'family.manage', 'family.settings',
  // Studio designs (issue #273): which drafts they may be used on is decided by the draft (design-store.ts).
  'design.use', 'design.manage',
  // Email editions (issue #275): held for every edition, or for one's own groups (newsletterReach below).
  'newsletter.edit', 'newsletter.draft',
  // Social posts (issue #277): every post, or those for one's own groups (socialReach below).
  'social.edit',
  // Posting to Facebook and Instagram (issue #284): every post, or those for one's own groups (maySocialPost below).
  'social.post',
  // Visitor numbers (issue #279): all of them, or the stories of one's own sections or groups (audienceReach below).
  'audience.view', 'audience.manage',
  // Google Search Console (issue #281): the search words are for the whole site or nothing; connecting is apart.
  'searchconsole.view', 'searchconsole.connect',
  // Campaign links (issue #280): which links is decided by the page each one opens (linkReach below).
  'audience.links',
] as const;
export type GlobalAction = (typeof GLOBAL_ACTIONS)[number];
/** Actions on one draft. */
export const DRAFT_ACTIONS = ['draft.view', 'draft.edit', 'draft.publish', 'draft.schedule', 'draft.unschedule', 'draft.reject', 'draft.restore', 'draft.feature', 'draft.set_issue', 'draft.private', 'draft.submit', 'draft.withdraw', 'draft.request_changes', 'draft.approve', 'draft.assign', 'draft.note'] as const;
/** Actions on one live story. */
// story.note (issue #191): add an "Updated" or "Correction" note when publishing a change over this story.
export const STORY_ACTIONS = ['story.edit', 'story.unpublish', 'story.feature', 'story.note'] as const;
export const ACTIONS = [...GLOBAL_ACTIONS, ...DRAFT_ACTIONS, ...STORY_ACTIONS] as const;
export type Action = (typeof ACTIONS)[number];

/** null = not a person we recognise: refused everything. The base level of users.role and users.access. */
export function effectiveLevel(actor: Actor | null | undefined): Level | null {
  if (!actor || !Number.isInteger(actor.id) || actor.id <= 0) return null;
  if (actor.status !== undefined && actor.status !== 'active') return null;
  if (actor.role === 'admin') return 'admin';
  if (actor.role !== 'editor') return null;
  return actor.access === 'full' ? 'editor' : actor.access === 'section' ? 'section' : 'contributor';
}

/** Which permissions a person holds, each with its scopes. Status is not looked at here. */
export type Rights = ReadonlyMap<string, ReadonlySet<Scope>>;
const EVERYTHING: Rights = new Map(PERMISSIONS.map((p) => [p.key, new Set<Scope>(['all'])]));
const NOTHING: Rights = new Map();

/**
 * 'now' is what a person may do at this moment. Two more views are for judging who may give what (holdsAll): 'lasting'
 * leaves out what they were given only until a date, 'most' leaves out what was taken from them only until a date.
 */
export type RightsView = 'now' | 'lasting' | 'most';
export function rightsOf(actor: Actor, now: number = Date.now(), view: RightsView = 'now'): Rights {
  if (actor.role === 'admin') return EVERYTHING;
  // Only users.role makes an administrator; a role that claims to be one without it is not trusted.
  if (actor.role !== 'editor' || actor.roleId === 'admin' || actor.rolePermissions === null) return NOTHING;
  const base = actor.rolePermissions ?? BUILTIN_ROLES[actor.access === 'full' ? 'editor' : actor.access === 'section' ? 'section' : 'contributor'].grants;
  const out = new Map<string, Set<Scope>>();
  const add = (key: string, scope: string) => { if (validScope(key, scope) && grantable(key)) out.set(key, (out.get(key) ?? new Set<Scope>()).add(scope)); };
  for (const [key, scope] of base) add(key, scope);
  const running = (actor.extras ?? []).filter(([, , , ends]) => ends === null || ends > now);
  for (const [key, effect, scope, ends] of running) if (effect === 'grant' && !(view === 'lasting' && ends !== null)) add(key, scope);
  for (const [key, effect, , ends] of running) if (effect === 'remove' && !(view === 'most' && ends !== null)) out.delete(key);
  for (const key of FLOOR) out.set(key, new Set<Scope>(['all']));
  return out;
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

/** What a decision works with: the person's rights and the sections they can use them in. */
interface Holder { actor: Actor; rights: Rights; mine: string[]; groups: readonly string[]; admin: boolean }
function holder(actor: Actor | null | undefined, view: RightsView = 'now'): Holder | null {
  if (!effectiveLevel(actor) || !actor) return null;
  const rights = rightsOf(actor, Date.now(), view);
  const bySection = [...rights.values()].some((s) => s.has('sections'));
  return { actor, rights, mine: bySection ? sectionKeys(actor.sections) : [], groups: featureOn('groups') ? actor.groups ?? [] : [], admin: actor.role === 'admin' };
}

const has = (h: Holder, key: string): boolean => h.rights.has(key);
const scoped = (h: Holder, key: string, scope: Scope): boolean => h.rights.get(key)?.has(scope) ?? false;
/** Holds it somewhere: a section or group scope with no valid one left is nowhere. */
const somewhere = (h: Holder, key: string): boolean => scoped(h, key, 'all') || scoped(h, key, 'own') || (scoped(h, key, 'sections') && h.mine.length > 0) || (scoped(h, key, 'group') && h.groups.length > 0);
/** The rights that make other people's drafts and the live list part of someone's work. */
const EDITORIAL = ['stories.edit', 'stories.publish', 'stories.reject'];
const editorial = (h: Holder): boolean => EDITORIAL.some((k) => somewhere(h, k));
/** Where an item is: what a section or group scope is judged by. */
interface Place { section: string; group: string }
const covers = (h: Holder, key: string, at: Place, mineAlready: boolean): boolean =>
  scoped(h, key, 'all') || (scoped(h, key, 'sections') && h.mine.includes(at.section)) || (scoped(h, key, 'group') && at.group !== '' && h.groups.includes(at.group))
  || (scoped(h, key, 'own') && mineAlready);

/** The sections a section-scoped person holds; empty for everyone else. */
export const sectionsOf = (actor: Actor | null | undefined): string[] => holder(actor)?.mine ?? [];
/** The groups a group-scoped person holds; empty for everyone else and while the feature is off. */
export const groupsOf = (actor: Actor | null | undefined): string[] => {
  const h = holder(actor);
  return h && [...h.rights.values()].some((s) => s.has('group')) ? [...h.groups] : [];
};
/** Are any of this person's rights limited to their sections (whether or not they have one)? */
export const usesSections = (actor: Actor | null | undefined): boolean => [...(holder(actor)?.rights.values() ?? [])].some((s) => s.has('sections'));

export const LEVEL_LABEL: Record<Level, string> = { admin: 'Administrator', editor: 'Editor', section: 'Section editor', contributor: 'Contributor' };
export const levelLabel = (actor: Actor | null | undefined): string => {
  const level = effectiveLevel(actor);
  return !level ? LEVEL_LABEL.contributor : level === 'admin' ? LEVEL_LABEL.admin : actor!.roleName || LEVEL_LABEL[level];
};

/**
 * Where a person starts after signing in (issue #180): My work for writers only, the lists for everyone else; Home for
 * everyone who has switched to the new dashboard (issue #250).
 */
export function homePath(actor: Actor | null | undefined): '/admin' | '/admin/my-work' | '/admin/home' {
  const h = holder(actor);
  if (h && h.actor.newDashboard) return '/admin/home';
  return h && !EDITORIAL.some((k) => has(h, k)) ? '/admin/my-work' : '/admin';
}

/** May this person publish other people's drafts at all, so "sent for review" can ever reach them (issue #181)? */
export function mayReview(actor: Actor | null | undefined): boolean {
  const h = holder(actor);
  return !!h && (scoped(h, 'stories.publish', 'all') || (scoped(h, 'stories.publish', 'sections') && h.mine.length > 0) || (scoped(h, 'stories.publish', 'group') && h.groups.length > 0));
}

/** Where this person may publish (and so assign): null = everywhere, else these sections and these groups. */
export function publishReach(actor: Actor | null | undefined): { sections: string[]; groups: string[] } | null {
  const h = holder(actor);
  if (!h) return { sections: [], groups: [] };
  if (scoped(h, 'stories.publish', 'all')) return null;
  return { sections: scoped(h, 'stories.publish', 'sections') ? h.mine : [], groups: scoped(h, 'stories.publish', 'group') ? [...h.groups] : [] };
}

/**
 * Which email editions (issue #275) this person may see and change: null = every one, else those of these groups. An
 * empty list is none. An edition with no group is only for someone who holds the right everywhere.
 */
export function newsletterReach(actor: Actor | null | undefined): string[] | null {
  const h = holder(actor);
  if (!h || actionOff('newsletter.edit')) return [];
  if (scoped(h, 'newsletter.edit', 'all')) return null;
  return scoped(h, 'newsletter.edit', 'group') ? [...h.groups] : [];
}

/** Which social posts (issue #277) this person may see and change: null = every one, else those of these groups. */
export function socialReach(actor: Actor | null | undefined): string[] | null {
  const h = holder(actor);
  if (!h || actionOff('social.edit')) return [];
  if (scoped(h, 'social.edit', 'all')) return null;
  return scoped(h, 'social.edit', 'group') ? [...h.groups] : [];
}

/** May this person post a social post for this group ('' = no group) to the connected accounts? Issue #284. */
export function maySocialPost(actor: Actor | null | undefined, group: string): boolean {
  const h = holder(actor);
  if (!h || actionOff('social.post')) return false;
  return scoped(h, 'social.post', 'all') || (group !== '' && scoped(h, 'social.post', 'group') && h.groups.includes(group));
}

/**
 * Whose visitor numbers (issue #279) this person may see: null = the whole site's, else only those of the stories of
 * these sections and groups. Both lists empty is nothing.
 */
export function audienceReach(actor: Actor | null | undefined): { sections: string[]; groups: string[] } | null {
  const h = holder(actor);
  if (!h || actionOff('audience.view')) return { sections: [], groups: [] };
  if (scoped(h, 'audience.view', 'all')) return null;
  return { sections: scoped(h, 'audience.view', 'sections') ? h.mine : [], groups: scoped(h, 'audience.view', 'group') ? [...h.groups] : [] };
}
/**
 * Which campaign links (issue #280) this person may see and make: null = every one, else only those to the stories of
 * these sections and groups. It is what their right to links reaches AND what their visitor numbers reach.
 */
export function linkReach(actor: Actor | null | undefined): { sections: string[]; groups: string[] } | null {
  const h = holder(actor);
  if (!h || actionOff('audience.links')) return { sections: [], groups: [] };
  const links = scoped(h, 'audience.links', 'all') ? null
    : { sections: scoped(h, 'audience.links', 'sections') ? h.mine : [], groups: scoped(h, 'audience.links', 'group') ? [...h.groups] : [] };
  const numbers = audienceReach(actor);
  if (!links) return numbers;
  if (!numbers) return links;
  return { sections: links.sections.filter((s) => numbers.sections.includes(s)), groups: links.groups.filter((g) => numbers.groups.includes(g)) };
}

/** May this person make a draft at a newsletter service of an edition for this group ('' = no group)? Issue #276. */
export function mayDraftNewsletter(actor: Actor | null | undefined, group: string): boolean {
  const h = holder(actor);
  if (!h || actionOff('newsletter.draft')) return false;
  return scoped(h, 'newsletter.draft', 'all') || (group !== '' && scoped(h, 'newsletter.draft', 'group') && h.groups.includes(group));
}

/** Whose submitter details (contact.view) this person may see: every draft's, none, or those of `sections` and (own) their own. */
export type ContactScope = 'all' | 'none' | { sections: string[]; groups: string[]; own: number | null };
export function contactScope(actor: Actor | null | undefined): ContactScope {
  const h = holder(actor);
  if (!h) return 'none';
  if (scoped(h, 'contact.view', 'all')) return 'all';
  const sections = scoped(h, 'contact.view', 'sections') ? h.mine : [];
  const groups = scoped(h, 'contact.view', 'group') ? [...h.groups] : [];
  const own = scoped(h, 'contact.view', 'own') ? h.actor.id : null;
  return sections.length || groups.length || own !== null ? { sections, groups, own } : 'none';
}

/**
 * Who sent a family notice (issue #270): managing notices and the contact right together. A notice has a group but no
 * section and no owner, so a contact right held for sections or for one's own drafts does not reach it.
 */
export function mayContactNotice(actor: Actor | null | undefined, group: string): boolean {
  const scope = contactScope(actor);
  return can(actor, 'family.manage') && scope !== 'none' && (scope === 'all' || (group !== '' && scope.groups.includes(group)));
}

/**
 * Retiring a section moves everything in it, so it takes sections.manage and full editing and publishing rights, with no
 * right held only for certain sections (the move could bring drafts and contact details into them).
 */
export function mayRetireSections(actor: Actor | null | undefined): boolean {
  const h = holder(actor);
  if (!h || !can(actor, 'sections.manage')) return false;
  return h.admin || (scoped(h, 'stories.edit', 'all') && scoped(h, 'stories.publish', 'all') && ![...h.rights.values()].some((s) => s.has('sections') && !s.has('all')));
}

/** A writer's own draft: they made it in the dashboard and it has never been live. */
const isOwn = (actor: Actor, item: DraftItem) => item.createdBy === actor.id && item.source === 'editor' && item.everLive === false;
/** What an 'own' scope means: they started it in the dashboard, live or not. */
const isMine = (actor: Actor, item: DraftItem) => item.createdBy === actor.id && item.source === 'editor';
const isOpen = (item: DraftItem) => item.status === 'new' || item.status === 'in_review';

/** Their own draft with no pending schedule: the only one a person may move where they have no rights. */
const isFreeOwn = (actor: Actor, item: DraftItem) => isOwn(actor, item) && item.scheduled === false;

const PUBLISHING = new Set<string>(['draft.publish', 'draft.schedule', 'draft.unschedule', 'draft.request_changes', 'draft.approve', 'draft.assign']);

function canDraft(h: Holder, action: (typeof DRAFT_ACTIONS)[number], item: DraftItem): boolean {
  const on = (key: string) => covers(h, key, item, isMine(h.actor, item));
  const writes = has(h, 'stories.write') && isOwn(h.actor, item);
  if (PUBLISHING.has(action)) return on('stories.publish');
  if (action === 'draft.reject' || action === 'draft.restore') return on('stories.reject');
  if (action === 'draft.feature') return on('stories.feature');
  if (action === 'draft.set_issue') return on('stories.issue');
  if (action === 'draft.private') return on('contact.view');
  // Notes (issue #180): anyone who may open the draft reads and writes them.
  if (action === 'draft.view' || action === 'draft.note') return writes || EDITORIAL.some(on);
  // Sending it for review and taking it back; the state machine says from which step.
  if (action === 'draft.submit' || action === 'draft.withdraw') return on('stories.edit') || on('stories.publish') || (writes && isOpen(item));
  // Editing. Once someone has scheduled it, a change would go live without anyone reading it: read only for anyone who
  // may not publish it. While it waits for review or is approved (issue #179), the same until it is withdrawn or sent back.
  const writerStep = isOpen(item) && item.scheduled === false && writerMayEdit(item.reviewState);
  if (on('stories.edit') && (on('stories.publish') || writerStep)) return true;
  return writes && writerStep;
}

function canStory(h: Holder, action: (typeof STORY_ACTIONS)[number], item: StoryItem): boolean {
  const on = (key: string) => covers(h, key, item, item.createdBy === h.actor.id);
  if (action === 'story.feature') return on('stories.feature');
  if (action === 'story.unpublish') return on('stories.publish');
  // Editing a live story puts words on the site, so it takes both rights.
  return on('stories.edit') && on('stories.publish');
}

/**
 * Putting an item in a month of the print magazine (issue #269). The item is its open draft, its live story or both.
 * 'hidden' = the person may open neither. Otherwise it takes seeing the magazine, and then planning it or being able to
 * edit that item (so a communicator places their own conference's).
 */
export function decidePlacing(actor: Actor | null | undefined, draft: DraftItem | null, story: StoryItem | null): 'ok' | 'refused' | 'hidden' {
  const h = holder(actor);
  if (!h) return 'hidden';
  const sees = (!!draft && can(actor, 'draft.view', draft))
    || (!!story && ['stories.edit', 'stories.publish'].some((key) => covers(h, key, story, story.createdBy === h.actor.id)));
  if (!sees) return 'hidden';
  if (!can(actor, 'magazine.view') || draft?.off || story?.off) return 'refused';
  return can(actor, 'magazine.manage') || (!!draft && can(actor, 'draft.edit', draft)) || (!!story && can(actor, 'story.edit', story)) ? 'ok' : 'refused';
}

/** The live-story decisions for a long list (Site check, issue #265): the person's rights are worked out once. */
export function storyCan(actor: Actor | null | undefined): (action: (typeof STORY_ACTIONS)[number], item: StoryItem) => boolean {
  const h = holder(actor);
  return (action, item) => !!h && canStory(h, action, item);
}

/** What may still be done with a draft or story of a type that is turned off: look, keep it off the site, or turn it down. */
const WHEN_OFF = new Set(['draft.view', 'draft.private', 'draft.note', 'draft.reject', 'draft.restore', 'draft.unschedule', 'story.unpublish']);

export function can(actor: Actor | null | undefined, action: string, item?: DraftItem | StoryItem | null): boolean {
  const h = holder(actor);
  if (!h) return false;
  // Issue #296: a feature that is off is nobody's, an administrator's included.
  if (actionOff(action) || (item?.off && !WHEN_OFF.has(action))) return false;
  if ((GLOBAL_ACTIONS as readonly string[]).includes(action)) {
    if (h.admin) return true;
    if (action === 'admin.manage') return false;
    // My account and My profile (issue #219): everyone with a known role, for their own only (the routes take no other).
    if (action === 'account.manage' || action === 'profile.edit') return h.rights.size > 0;
    if (action === 'draft.create') return has(h, 'stories.write');
    // A group scope with no group (or with groups off) reaches no edition at all.
    if (action === 'newsletter.edit' || action === 'newsletter.draft' || action === 'social.edit' || action === 'social.post') return somewhere(h, action);
    if (action === 'audience.view') return somewhere(h, 'audience.view');
    // A link's results are visitor numbers, so both are needed.
    if (action === 'audience.links') return somewhere(h, 'audience.links') && somewhere(h, 'audience.view');
    // The search words are the whole site's, so the whole site's visitor numbers are needed too.
    if (action === 'searchconsole.view') return has(h, 'searchconsole.view') && scoped(h, 'audience.view', 'all');
    // Lists, bulk actions and submission notices, each still checked per item.
    if (action === 'bulk.use' || action === 'story.list' || action === 'submission.notify') return editorial(h);
    // Planning the magazine shows it, and so does editing other people's items anywhere (section editors, Communicators):
    // not a stored grant for them, so that a manager who could give those roles before the magazine still can.
    if (action === 'magazine.view') return has(h, 'magazine.view') || has(h, 'magazine.manage') || editorial(h);
    return !!permission(action) && has(h, action);
  }
  if (!item) return false;
  if ((DRAFT_ACTIONS as readonly string[]).includes(action)) return canDraft(h, action as (typeof DRAFT_ACTIONS)[number], item as DraftItem);
  if ((STORY_ACTIONS as readonly string[]).includes(action)) return canStory(h, action as (typeof STORY_ACTIONS)[number], item as StoryItem);
  return false;
}

/**
 * May this person be given this draft to work on (issue #180)? An open draft they may open and edit. The one carve-out: a
 * writer's own draft waiting for review or approved still counts, because it can be sent back to them. An assignment
 * never grants anything; this only says who may be named, and when a name no longer fits ("Needs a new owner").
 * src/lib/work-sql.ts says the same in SQL.
 */
export function canBeAssigned(actor: Actor | null | undefined, item: DraftItem | null): boolean {
  return !!item && isOpen(item) && can(actor, 'draft.edit', { ...item, reviewState: 'draft', off: false });
}

/** Publishes at least somewhere (issue #304: the second-person rule needs two such people). */
export function maySomehowPublish(actor: Actor | null | undefined): boolean {
  const h = holder(actor);
  return !!h && (h.admin || has(h, 'stories.publish'));
}

/** For a route: 'hidden' answers 404 (the draft's existence is private), 'forbidden' answers 403. */
export function decideDraft(actor: Actor | null | undefined, action: string, item: DraftItem | null): 'ok' | 'forbidden' | 'hidden' {
  if (!item || !can(actor, 'draft.view', item)) return 'hidden';
  return can(actor, action, item) ? 'ok' : 'forbidden';
}

/**
 * May a draft this person can edit move from where it is stored (`item`) to another primary section or group (issue #267)?
 * Someone limited to sections or groups needs both places, except on a draft they started themselves and that nobody has
 * scheduled, where they choose freely as a Contributor does (they can publish it only if it ends up within their reach).
 * While it is scheduled, a move would carry the scheduler's authority somewhere the mover has none.
 */
export function mayMoveDraft(actor: Actor | null | undefined, item: DraftItem, to: string, toGroup: string = item.group): boolean {
  const h = holder(actor);
  if (!h) return false;
  if ((to === item.section && toGroup === item.group) || (has(h, 'stories.write') && isFreeOwn(h.actor, item))) return true;
  const mine = isMine(h.actor, item);
  return covers(h, 'stories.edit', item, mine) && covers(h, 'stories.edit', { section: to, group: toGroup }, mine);
}

/** The same for a live story: both places, no exception. */
export function mayMoveStory(actor: Actor | null | undefined, from: string, to: string, createdBy: number | null = null, group: { from?: string; to?: string } = {}): boolean {
  return can(actor, 'story.edit', { section: from, group: group.from ?? '', createdBy }) && can(actor, 'story.edit', { section: to, group: group.to ?? group.from ?? '', createdBy });
}

/** Is this person's editing limited to their sections? */
const sectionBound = (h: Holder | null): boolean => !!h && !scoped(h, 'stories.edit', 'all') && scoped(h, 'stories.edit', 'sections') && h.mine.length > 0;

/** Primary sections to offer for a draft: null = all. The stored one is always kept in the menu by the caller. */
export function sectionChoices(actor: Actor | null | undefined, item: DraftItem): string[] | null {
  const h = holder(actor);
  if (!h || !sectionBound(h) || isFreeOwn(h.actor, item) || (scoped(h, 'stories.edit', 'own') && isMine(h.actor, item))
    || (scoped(h, 'stories.edit', 'group') && h.groups.includes(item.group))) return null;
  return h.mine;
}

/** The groups this person may move a draft to: null = any (or none). */
export function groupChoices(actor: Actor | null | undefined, item: DraftItem): string[] | null {
  const h = holder(actor);
  if (!h || scoped(h, 'stories.edit', 'all') || !scoped(h, 'stories.edit', 'group') || !h.groups.length || isFreeOwn(h.actor, item)
    || (scoped(h, 'stories.edit', 'own') && isMine(h.actor, item)) || (scoped(h, 'stories.edit', 'sections') && h.mine.includes(item.section))) return null;
  return [...h.groups];
}

/** The additional sections this person may add or remove: null = any. */
export function extraChoices(actor: Actor | null | undefined): string[] | null {
  const h = holder(actor);
  return sectionBound(h) ? h!.mine : null;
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

/**
 * Which drafts a person's lists, counts and badges cover: everything, or their own never-live drafts, plus (section
 * scope) `sections` and (own scope, `ownAll`) everything they started.
 */
export type DraftScope = 'all' | 'none' | { own: number; sections?: string[]; groups?: string[]; ownAll?: boolean };
export function draftScope(actor: Actor | null | undefined): DraftScope {
  const h = holder(actor);
  if (!h) return 'none';
  if (EDITORIAL.some((k) => scoped(h, k, 'all'))) return 'all';
  const bySection = h.mine.length > 0 && EDITORIAL.some((k) => scoped(h, k, 'sections'));
  const byGroup = h.groups.length > 0 && EDITORIAL.some((k) => scoped(h, k, 'group'));
  const ownAll = EDITORIAL.some((k) => scoped(h, k, 'own'));
  if (!has(h, 'stories.write') && !bySection && !byGroup && !ownAll) return 'none';
  return { own: h.actor.id, ...(bySection ? { sections: h.mine } : {}), ...(byGroup ? { groups: [...h.groups] } : {}), ...(ownAll ? { ownAll: true } : {}) };
}

/** Which live stories a person's lists and counts cover, by primary section, group (and, with an own scope, who started them). */
export type StoryScope = 'all' | 'none' | { sections: string[]; groups?: string[]; own?: number };
export function storyScope(actor: Actor | null | undefined): StoryScope {
  const h = holder(actor);
  if (!h) return 'none';
  const live = ['stories.edit', 'stories.publish'];
  if (live.some((k) => scoped(h, k, 'all'))) return 'all';
  const bySection = h.mine.length > 0 && live.some((k) => scoped(h, k, 'sections'));
  const byGroup = h.groups.length > 0 && live.some((k) => scoped(h, k, 'group'));
  const own = live.some((k) => scoped(h, k, 'own'));
  if (!bySection && !byGroup && !own) return 'none';
  return { sections: bySection ? h.mine : [], ...(byGroup ? { groups: [...h.groups] } : {}), ...(own ? { own: h.actor.id } : {}) };
}

/**
 * The permissions `target` holds that `actor` does not (in every section the target holds them): 'admin' when the target is
 * an administrator and the actor is not. The actor is judged by what they hold for good and the target by the most they can
 * come to hold, so a permission with an end date can't be passed on, and one taken away for a while still counts as the
 * target's.
 */
export function lacking(actor: Actor | null | undefined, target: Actor): string[] | 'admin' {
  const h = holder(actor, 'lasting');
  if (h?.admin) return [];
  if (target.role === 'admin') return 'admin';
  const theirs = rightsOf(target, Date.now(), 'most');
  const targetSections = sectionKeys(target.sections);
  // Judged by what is stored on both, whether or not the feature is on and the group in use: turning it on, or using a
  // retired group again, must not reveal a gift.
  const stored = (a: Actor) => a.groupsStored ?? a.groups ?? [];
  const reaches = (scope: Scope) => (scope === 'sections' ? targetSections.every((k) => h!.mine.includes(k))
    : scope === 'group' ? stored(target).every((g) => stored(h!.actor).includes(g)) : true);
  const out = new Set<string>();
  for (const [key, scopes] of theirs) {
    for (const scope of scopes) {
      if (h && (scoped(h, key, 'all') || (scope !== 'all' && scoped(h, key, scope) && reaches(scope)))) continue;
      out.add(key);
    }
  }
  return [...out];
}

/** Does `actor` hold everything `target` holds (nobody gives what they lack)? */
export function holdsAll(actor: Actor | null | undefined, target: Actor): boolean {
  if (!holder(actor, 'lasting')) return false;
  const missing = lacking(actor, target);
  return missing !== 'admin' && missing.length === 0;
}

/**
 * "See the dashboard as this role" (issue #245): the viewer, holding only what BOTH they and the role hold. Read only is
 * the middleware's part; this only says what can be seen. Where the two reach differently the narrower one wins, and two
 * reaches that can't be expressed together ('own' and 'sections') give nothing. Sections are the ones picked, never more
 * than the viewer's own where the viewer is limited to sections.
 */
export function viewingAs(viewer: Actor, role: { id: string; name: string; grants: readonly (readonly [string, string])[] }, picked: readonly string[], allGroups: readonly string[] = []): Actor {
  const mine = rightsOf(viewer);
  const theirs = rightsOf({ id: viewer.id, role: 'editor', roleId: role.id, rolePermissions: role.grants });
  const grants: [string, string][] = [];
  for (const [key, scopes] of theirs) {
    const own = mine.get(key);
    if (!own) continue;
    const both = new Set<Scope>();
    for (const scope of scopes) {
      if (own.has('all')) both.add(scope);
      else if (scope === 'all') for (const s of own) both.add(s);
      else if (own.has(scope)) both.add(scope);
    }
    for (const scope of both) grants.push([key, scope]);
  }
  const bound = [...mine.values()].some((s) => s.has('sections') && !s.has('all'));
  const roleBySection = [...theirs.values()].some((s) => s.has('sections'));
  const held = sectionKeys(viewer.sections);
  const within = roleBySection ? sectionKeys([...picked]).filter((k) => !bound || held.includes(k)) : bound ? held : [];
  // No group is picked in the view: a viewer limited to groups keeps theirs, anyone else sees the role across all of them.
  const byGroup = [...mine.values()].some((s) => s.has('group') && !s.has('all'));
  return { id: viewer.id, status: viewer.status, newDashboard: viewer.newDashboard, colorScheme: viewer.colorScheme, role: 'editor', access: 'contributor', sections: within, groups: byGroup ? viewer.groups ?? [] : allGroups, roleId: role.id, roleName: role.name, rolePermissions: grants, extras: [] };
}

/**
 * The only addresses that open while seeing the dashboard as a role: pages that change nothing when they are read. Anything
 * not listed here (the page editor, which saves by itself, among them) is refused then, so a new page is closed in that view until someone has checked it.
 */
const VIEW_AS_OPEN: RegExp[] = [
  /^\/(admin\/(find|help)|api\/admin\/find)$/,
  /^\/admin(\/(home|settings|content|announcements|events|my-work|drafts|review|calendar|published|account|profile|profile\/photo))?$/,
  /^\/admin\/drafts\/\d{1,12}(\/notes)?$/,
  /^\/admin\/media(\/[0-9a-f]{64})?$/,
  /^\/admin\/designs(\/\d{1,12}|\/templates)?$/, /^\/admin\/newsletters(\/\d{1,12})?$/,
  /^\/admin\/social(\/\d{1,12})?$/, /^\/api\/admin\/social\/\d{1,12}\/photo\/[a-z0-9]{1,16}$/,
  /^\/api\/admin\/newsletters\/(stories|picture\/[0-9a-f]{64}\.(jpg|png))$/,
  /^\/api\/admin\/(media\/[0-9a-f]{64}|photos\/\d{1,12}|pages\/\d{1,12}\/photos\/[0-9a-f]{64})$/,
  /^\/admin\/(authors|churches|topics)(\/\d{1,12})?$/,
  /^\/admin\/authors\/\d{1,12}\/photo$/,
  /^\/admin\/topics\/series\/\d{1,12}$/,
  /^\/admin\/magazine(\/sections|\/text)?$/,
  /^\/admin\/family-notices$/,
  /^\/admin\/audience$/,
  /^\/admin\/audience\/links(\/\d{1,12}(\/print|\/qr\.svg)?)?$/,
  /^\/admin\/(issues|navigation|sections|groups|languages|appearance|homepage|header-footer|audit|backups|storage|site-check|services|podcast|notices|editors|roles|pages)$/,
];
export const mayOpenInRoleView = (path: string): boolean => VIEW_AS_OPEN.some((re) => re.test(path));

// The first layer (src/middleware.ts): which permission each dashboard address needs. Every route is listed here (and in
// scripts/test-permissions.mjs, which fails otherwise); each page and action checks again.
type Need = 'signed-in' | 'stories' | 'editorial' | string[];
interface Route { re: RegExp; need: Need; write?: string[] }
const route = (re: RegExp, need: Need, write?: string[]): Route => ({ re, need, write });
const ROUTES: Route[] = [
  route(/^\/admin(\/home|\/settings|\/content|\/announcements|\/events|\/my-work|\/drafts|\/drafts\/\d{1,12}(\/notes)?|\/account|\/login|\/2fa|\/2fa\/setup)?$/, 'signed-in'),
  route(/^\/admin\/invite\/[^/]+$/, 'signed-in'),
  route(/^\/admin\/profile(\/photo)?$/, 'signed-in'),
  route(/^\/api\/admin\/profile\/check$/, 'signed-in'),
  route(/^\/admin\/oauth\/(google|microsoft)(\/callback)?$/, 'signed-in'),
  route(/^\/api\/admin\/(logout|layouts|drafts\/new)$/, 'signed-in'),
  // Switching between the current and the new dashboard (issue #250): only the person's own choice.
  route(/^\/api\/admin\/dashboard$/, 'signed-in'),
  // Quick search and Help (issue #253): read only; what they name is decided for each result and guide.
  route(/^\/(admin\/(find|help)|api\/admin\/find)$/, 'signed-in'),
  route(/^\/api\/admin\/passkeys\/(options|login\/options|register\/options)$/, 'signed-in'),
  route(/^\/api\/admin\/drafts\/\d{1,12}\/[a-z]+$/, 'signed-in'),
  route(/^\/admin\/drafts\/\d{1,12}\/(canvas|preview)$/, 'signed-in'),
  route(/^\/api\/admin\/photos\/\d{1,12}$/, 'signed-in'),
  // Issue #252: the page asks mayReview() again (a section editor needs a section of their own).
  route(/^\/admin\/review$/, ['stories.publish']),
  route(/^\/admin\/calendar$/, ['calendar.view']),
  // Studio (issue #273): whoever may open the draft may look, so every page asks designAccess() for itself.
  route(/^\/admin\/designs(\/\d{1,12}|\/templates)?$/, 'signed-in'),
  route(/^\/admin\/media(\/pick|\/[0-9a-f]{64})?$/, ['media.use']),
  route(/^\/api\/admin\/media\/[0-9a-f]{64}$/, ['media.use']),
  route(/^\/admin\/(published|bulk)$/, 'editorial'),
  route(/^\/admin\/drafts\/\d{1,12}\/publish$/, 'editorial'),
  route(/^\/api\/admin\/stories\/(edit|unpublish)$/, 'editorial'),
  route(/^\/admin\/editors$/, ['editors.view', 'people.manage'], ['people.manage']),
  route(/^\/api\/admin\/editors(\/.*)?$/, ['people.manage']),
  route(/^\/admin\/roles$/, ['roles.manage']),
  // Leaving "See the dashboard as this role" must work whatever that role holds.
  route(/^\/api\/admin\/view-as\/stop$/, 'signed-in'),
  route(/^\/admin\/authors\/\d{1,12}\/link$/, ['author.manage', 'author.link']),
  route(/^\/admin\/authors(\/.*)?$/, ['author.manage']),
  route(/^\/admin\/churches\/\d{1,12}\/link$/, ['church.manage', 'church.link']),
  route(/^\/admin\/churches(\/.*)?$/, ['church.manage']),
  route(/^\/admin\/topics(\/.*)?$/, ['topic.manage']),
  route(/^\/(api\/)?admin\/pages(\/.*)?$/, ['page.manage']),
  // Email editions (issue #275): which edition is the store's to decide (another group's answers 404).
  route(/^\/admin\/newsletters(\/add|\/\d{1,12})?$/, ['newsletter.edit']),
  route(/^\/api\/admin\/newsletters\/(\d{1,12}\/(save|export)|pictures|stories|picture\/[0-9a-f]{64}\.(jpg|png))$/, ['newsletter.edit']),
  // Social posts (issue #277): which post is the store's to decide (another group's answers 404).
  route(/^\/admin\/social(\/\d{1,12})?$/, ['social.edit']),
  route(/^\/api\/admin\/social\/\d{1,12}\/photo\/[a-z0-9]{1,16}$/, ['social.edit']),
  // Posting straight to Facebook and Instagram (issue #284).
  route(/^\/admin\/social\/connect(\/callback)?$/, ['social.connect']),
  route(/^\/admin\/social\/\d{1,12}\/post$/, ['social.post']),
  route(/^\/api\/admin\/social\/\d{1,12}\/pictures(\/[A-Za-z0-9_-]{24}\/\d)?$/, ['social.post']),
  route(/^\/admin\/issues$/, ['issue.manage']),
  route(/^\/admin\/magazine\/sections$/, ['magazine.manage']),
  route(/^(\/api\/admin\/magazine\/place|\/admin\/magazine(\/text)?)$/, ['magazine.view', 'magazine.manage']),
  route(/^\/admin\/magazine\/notices$/, ['family.manage']),
  route(/^\/admin\/family-notices(\/(new|\d{1,12}))?$/, ['family.manage']),
  route(/^\/api\/admin\/family-notices\/\d{1,12}\/photo$/, ['family.manage']),
  route(/^\/admin\/family-notices\/settings$/, ['family.settings']),
  route(/^\/admin\/navigation$/, ['navigation.manage']),
  route(/^\/admin\/sections(\/.*)?$/, ['sections.manage']),
  route(/^\/admin\/groups$/, ['groups.manage']),
  route(/^\/admin\/languages$/, ['language.manage']),
  route(/^\/admin\/appearance(\/preview)?$/, ['appearance.manage']),
  route(/^\/admin\/homepage(\/preview)?$/, ['homepage.manage']),
  route(/^\/admin\/website$/, ['homepage.manage']),
  route(/^\/admin\/website\/menu(-preview)?$/, ['navigation.manage']),
  route(/^\/admin\/website\/colors$/, ['appearance.manage']),
  route(/^\/admin\/header-footer$/, ['chrome.manage']),
  route(/^(\/api)?\/admin\/audit$/, ['activity.view']),
  route(/^(\/api\/admin\/backups(\/.*)?|\/admin\/backups)$/, ['backups.manage']),
  route(/^\/admin\/services(\/email)?$/, ['services.manage']),
  // Newsletter services (issue #276): connecting them and choosing what editions are drafted with.
  route(/^\/admin\/newsletter-services(\/constant-contact\/callback)?$/, ['newsletter.connect']),
  route(/^\/admin\/notices$/, ['notices.manage']),
  route(/^\/admin\/security$/, ['security.manage']),
  route(/^\/admin\/organization$/, ['organization.manage']),
  route(/^\/admin\/podcast$/, ['podcast.manage']),
  route(/^\/admin\/style-guide$/, ['guide.manage']),
  // Reading it is for everyone signed in; while it is off the page and the copy answer 404.
  route(/^\/admin\/style-guide\/(read|copy)$/, 'signed-in'),
  route(/^\/admin\/features$/, ['features.manage']),
  route(/^\/admin\/search$/, ['search.manage']),
  route(/^\/admin\/google$/, ['google.manage']),
  route(/^\/admin\/publishing-rules$/, ['publishing.manage']),
  route(/^\/admin\/storage$/, ['storage.view']),
  route(/^\/admin\/audience$/, ['audience.view']),
  route(/^\/admin\/audience\/settings$/, ['audience.manage']),
  route(/^(\/api)?\/admin\/audience\/search$/, ['searchconsole.view']),
  route(/^\/admin\/audience\/search\/(connect|callback)$/, ['searchconsole.connect']),
  route(/^\/admin\/audience\/links(\/\d{1,12}(\/print|\/qr\.svg)?)?$/, ['audience.links']),
  route(/^\/admin\/redirects$/, ['redirects.manage']),
  route(/^\/admin\/corrections\/.+$/, ['correction.remove']),
  route(/^\/admin\/site-check$/, ['sitecheck.view']),
];

/** The addresses whose permission nobody but an administrator can hold, so a refusal may truthfully say so. */
export const isAdminOnlyPath = (path: string): boolean => path === '/admin/services' || path === '/admin/services/email' || /^\/admin\/newsletter-services(\/constant-contact\/callback)?$/.test(path) || /^\/admin\/social\/connect(\/callback)?$/.test(path) || path === '/admin/security' || path === '/admin/notices' || path === '/admin/organization' || path === '/admin/features' || path === '/admin/publishing-rules' || path === '/admin/storage' || path === '/admin/style-guide' || path === '/admin/podcast' || path === '/admin/family-notices/settings' || path === '/admin/audience/settings' || /^\/admin\/audience\/search\/(connect|callback)$/.test(path);

/** Addresses that answer "not found", never "not allowed", to someone without the permission (issue #270). */
export const isHiddenPath = (path: string): boolean => /^(\/api)?\/admin\/(family-notices|magazine\/notices)(\/|$)/.test(path);

export function mayReachPath(actor: Actor | null | undefined, path: string, method = 'GET'): boolean {
  const h = holder(actor);
  if (!h) return false;
  const found = ROUTES.find((r) => r.re.test(path));
  // Nothing is there (the catch-all's 404): only for those who run everything editorial, as before.
  if (!found) return h.admin || (scoped(h, 'stories.edit', 'all') && scoped(h, 'stories.publish', 'all'));
  const need = found.write && !['GET', 'HEAD', 'OPTIONS'].includes(method) ? found.write : found.need;
  if (need === 'signed-in') return true;
  if (need === 'editorial') return editorial(h);
  return (need as string[]).some((key) => h.admin || has(h, key) || (key === 'magazine.view' && editorial(h)));
}

/** The built-in role a person has when none is stored (the same rule as actor-sql.ts). */
export const isBuiltinRole = (id: string | null | undefined): boolean => (BUILTIN_ROLE_IDS as readonly string[]).includes(id ?? '');

/** The stored (role, access) pair for a built-in role, or null for anything else. */
export function storedLevel(level: string): { role: 'admin' | 'editor'; access: 'full' | 'section' | 'contributor' } | null {
  if (level === 'admin') return { role: 'admin', access: 'full' };
  if (level === 'editor') return { role: 'editor', access: 'full' };
  if (level === 'section') return { role: 'editor', access: 'section' };
  if (level === 'contributor') return { role: 'editor', access: 'contributor' };
  return null;
}
