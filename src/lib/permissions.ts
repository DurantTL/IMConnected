// The only place that decides what a signed-in person may do (issue #177). Pure functions over (actor, action, item):
// no database, no imports, and everything that is not recognised is refused. Loading the actor or an item for a check is
// src/lib/draft-access.ts. The AI agent, Studio, the public form and the scheduler's own housekeeping are not people and
// never come here.
//
// Section editors (issue #178) fit in without changing callers: give Actor a list of sections, add a level in
// `effectiveLevel`, and compare it with `item.section` in `canDraft` / `canStory` and `draftScope`.

export type Level = 'admin' | 'editor' | 'contributor';

export interface Actor {
  id: number;
  /** users.role: 'admin' or 'editor'. */
  role: string;
  /** users.access: 'full' makes a non-administrator an Editor; anything else is a Contributor. */
  access?: string | null;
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
}

/** What a decision about a live story needs. */
export interface StoryItem {
  section: string;
}

/** Actions that need no item. */
export const GLOBAL_ACTIONS = ['admin.manage', 'editors.view', 'account.manage', 'draft.create', 'bulk.use', 'story.list', 'submission.notify'] as const;
/** Actions on one draft. */
export const DRAFT_ACTIONS = ['draft.view', 'draft.edit', 'draft.publish', 'draft.schedule', 'draft.unschedule', 'draft.reject', 'draft.restore', 'draft.feature', 'draft.set_issue', 'draft.private'] as const;
/** Actions on one live story. */
export const STORY_ACTIONS = ['story.edit', 'story.unpublish'] as const;
export const ACTIONS = [...GLOBAL_ACTIONS, ...DRAFT_ACTIONS, ...STORY_ACTIONS] as const;
export type Action = (typeof ACTIONS)[number];

/** null = not a person we recognise: refused everything. */
export function effectiveLevel(actor: Actor | null | undefined): Level | null {
  if (!actor || !Number.isInteger(actor.id) || actor.id <= 0) return null;
  if (actor.status !== undefined && actor.status !== 'active') return null;
  if (actor.role === 'admin') return 'admin';
  if (actor.role !== 'editor') return null;
  return actor.access === 'full' ? 'editor' : 'contributor';
}

export const LEVEL_LABEL: Record<Level, string> = { admin: 'Administrator', editor: 'Editor', contributor: 'Contributor' };
export const levelLabel = (actor: Actor | null | undefined): string => LEVEL_LABEL[effectiveLevel(actor) ?? 'contributor'];

/** The stored (role, access) pair for a role an administrator picked, or null for anything else. */
export function storedLevel(level: string): { role: 'admin' | 'editor'; access: 'full' | 'contributor' } | null {
  if (level === 'admin') return { role: 'admin', access: 'full' };
  if (level === 'editor') return { role: 'editor', access: 'full' };
  if (level === 'contributor') return { role: 'editor', access: 'contributor' };
  return null;
}

/** A Contributor's own draft: they made it in the dashboard and it has never been live. */
const isOwn = (actor: Actor, item: DraftItem) => item.createdBy === actor.id && item.source === 'editor' && item.everLive === false;

function canDraft(actor: Actor, level: Level, action: (typeof DRAFT_ACTIONS)[number], item: DraftItem): boolean {
  if (level !== 'contributor') return true;
  if (!isOwn(actor, item)) return false;
  if (action === 'draft.view') return true;
  // Once someone has scheduled it, a change would go live without anyone reading it: read only until the schedule is gone.
  if (action === 'draft.edit') return (item.status === 'new' || item.status === 'in_review') && item.scheduled === false;
  return false;
}

export function can(actor: Actor | null | undefined, action: string, item?: DraftItem | StoryItem | null): boolean {
  const level = effectiveLevel(actor);
  if (!level || !actor) return false;
  if ((GLOBAL_ACTIONS as readonly string[]).includes(action)) {
    if (level === 'admin') return true;
    if (action === 'admin.manage') return false;
    if (level === 'editor') return true;
    return action === 'account.manage' || action === 'draft.create';
  }
  if (!item) return false;
  if ((DRAFT_ACTIONS as readonly string[]).includes(action)) return canDraft(actor, level, action as (typeof DRAFT_ACTIONS)[number], item as DraftItem);
  if ((STORY_ACTIONS as readonly string[]).includes(action)) return level !== 'contributor';
  return false;
}

/** For a route: 'hidden' answers 404 (the draft's existence is private), 'forbidden' answers 403. */
export function decideDraft(actor: Actor | null | undefined, action: string, item: DraftItem | null): 'ok' | 'forbidden' | 'hidden' {
  if (!item || !can(actor, 'draft.view', item)) return 'hidden';
  return can(actor, action, item) ? 'ok' : 'forbidden';
}

/** Which drafts a person's lists, counts and badges cover. */
export type DraftScope = 'all' | 'none' | { own: number };
export function draftScope(actor: Actor | null | undefined): DraftScope {
  const level = effectiveLevel(actor);
  if (!level || !actor) return 'none';
  return level === 'contributor' ? { own: actor.id } : 'all';
}

// The first layer for Contributors (src/middleware.ts): only these admin addresses; a new route is refused until listed here.
const CONTRIBUTOR_PATHS: RegExp[] = [
  /^\/admin(\/announcements|\/events|\/drafts|\/drafts\/\d{1,12}|\/account|\/login|\/2fa|\/2fa\/setup)?$/,
  /^\/admin\/invite\/[^/]+$/,
  /^\/admin\/oauth\/(google|microsoft)(\/callback)?$/,
  /^\/api\/admin\/(logout|layouts|drafts\/new)$/,
  /^\/api\/admin\/passkeys\/(options|login\/options|register\/options)$/,
  /^\/api\/admin\/drafts\/\d{1,12}\/[a-z]+$/,
  /^\/api\/admin\/photos\/\d{1,12}$/,
];
export function mayReachPath(actor: Actor | null | undefined, path: string): boolean {
  const level = effectiveLevel(actor);
  if (level === 'contributor') return CONTRIBUTOR_PATHS.some((re) => re.test(path));
  return level !== null;
}
