import { TYPE_SQL } from './content-types';
// Loads what src/lib/permissions.ts needs to decide (issue #177). Separate from the rules, so they stay pure.
import { getDb } from './db';
import { MAX_FAILURES, DRAFT_GROUP_SQL } from './work-sql';
import { ACTOR_SQL, SECTIONS_SQL, activeSql, actorFields, statusSql, type ActorRow } from './actor-sql';
import { can, type Actor, type DraftItem, type StoryItem } from './permissions';
import { readReviewState } from './review-state';
import { viewingNow } from './view-context';
import { kindOn, offKinds, offTypes } from './features';

// Failed attempts after which a scheduled publish stops until an editor reschedules (re-exported by scheduled-publish.ts).
export { MAX_FAILURES };

export { SECTIONS_SQL };

type Row = ActorRow & { id: number; status: string };
const toActor = (r: Row): Actor => ({ id: r.id, status: r.status, sections: r.sections, ...actorFields(r) });

/** The person with their role, permissions, extras and sections, in one query. */
export function loadActor(userId: number): Actor | null {
  // While someone sees the dashboard as a role (issue #245), a page that reads them again gets the same reduced person.
  const viewing = viewingNow();
  if (viewing && viewing.id === userId) return viewing;
  const r = getDb().prepare(`SELECT u.id, ${statusSql('u')} AS status, ${ACTOR_SQL} FROM users u WHERE u.id = ?`).get(userId) as Row | undefined;
  return r ? toActor(r) : null;
}

/** "Active and not paused", for loadActors(). */
export const ACTIVE_USERS = activeSql('u');

/** Every account (or only the active, unpaused ones), each as loadActor() gives it, plus the columns asked for. */
export function loadActors<T extends Record<string, unknown> = Record<never, never>>(where = ACTIVE_USERS, columns = '', order = 'u.id'): (Actor & T)[] {
  const rows = getDb().prepare(`SELECT u.id, ${statusSql('u')} AS status, ${ACTOR_SQL}${columns ? `, ${columns}` : ''} FROM users u WHERE ${where} ORDER BY ${order}`).all() as (Row & T)[];
  return rows.map((r) => ({ ...r, ...toActor(r) }) as unknown as Actor & T);
}

/** Who started a live story in the dashboard (what an "own" scope means for it). */
export function storyCreator(slug: string | null | undefined): number | null {
  if (!slug) return null;
  const r = getDb().prepare("SELECT created_by FROM drafts WHERE slug = ? AND source = 'editor'").get(slug) as { created_by: number | null } | undefined;
  return r?.created_by ?? null;
}

/** What a decision about the live story at this address needs. */
export const storyItem = (slug: string | null | undefined, section: string): StoryItem => ({ section, group: storyGroup(slug), createdBy: storyCreator(slug), ...(storyKindOff(slug) ? { off: true } : {}) });

/** The conference or group of the story at this address (issue #267); '' = none. */
export function storyGroup(slug: string | null | undefined): string {
  if (!slug) return '';
  const r = getDb().prepare('SELECT group_key FROM stories WHERE slug = ?').get(slug) as { group_key: string } | undefined;
  return r?.group_key ?? '';
}

// The announcement's kind, else the content type of issue #259 (the order of KIND_SQL).
const KIND = `COALESCE(NULLIF(${TYPE_SQL()}, ''), CASE WHEN json_valid(announcement) THEN json_extract(announcement, '$.kind') END) AS kind`;
const anyOff = () => offKinds().length > 0 || offTypes().length > 0;
/** Is the live (or unpublished) story, or the draft, of a type that is turned off? */
export function storyKindOff(slug: string | null | undefined): boolean {
  if (!slug || !anyOff()) return false;
  const r = getDb().prepare(`SELECT ${KIND} FROM stories WHERE slug = ?`).get(slug) as { kind: string | null } | undefined;
  return !kindOn(r?.kind);
}
export function draftKindOff(draftId: number): string | null {
  if (!anyOff()) return null;
  const r = getDb().prepare(`SELECT ${KIND} FROM drafts WHERE id = ?`).get(draftId) as { kind: string | null } | undefined;
  return kindOn(r?.kind) ? null : r!.kind;
}

export function loadDraftItem(draftId: number): DraftItem | null {
  const r = getDb()
    .prepare(`SELECT created_by, source, status, slug, published_commit, published_at, unpublished_at, submitter_notified_at, publish_at, publish_fail_count, section, review_state, review_version, updated_at, ${DRAFT_GROUP_SQL} AS group_in FROM drafts d WHERE id = ?`)
    .get(draftId) as Record<string, unknown> | undefined;
  if (!r) return null;
  return {
    createdBy: r.created_by == null ? null : Number(r.created_by),
    source: String(r.source),
    status: String(r.status),
    everLive: [r.slug, r.published_commit, r.published_at, r.unpublished_at, r.submitter_notified_at].some((v) => v != null),
    scheduled: r.publish_at != null && Number(r.publish_fail_count) < MAX_FAILURES,
    section: String(r.section),
    group: String(r.group_in),
    reviewState: readReviewState(r.review_state, r.review_version, r.updated_at),
    ...(draftKindOff(draftId) ? { off: true } : {}),
  };
}

/** For the shared mutation functions: may this user (read fresh from the database) do this to this draft? */
export const userMayDraft = (userId: number, action: string, draftId: number): boolean => can(loadActor(userId), action, loadDraftItem(draftId));
export const userMay = (userId: number, action: string, item?: StoryItem): boolean => can(loadActor(userId), action, item);
