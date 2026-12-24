// Loads what src/lib/permissions.ts needs to decide (issue #177). Separate from the rules, so they stay pure.
import { getDb } from './db';
import { MAX_FAILURES } from './work-sql';
import { can, type Actor, type DraftItem } from './permissions';
import { readReviewState } from './review-state';

// Failed attempts after which a scheduled publish stops until an editor reschedules (re-exported by scheduled-publish.ts).
export { MAX_FAILURES };

/** user_sections of the user row `u`, joined, for the same query that reads the role (read fresh on every check). */
export const SECTIONS_SQL = '(SELECT group_concat(us.section) FROM user_sections us WHERE us.user_id = u.id) AS sections';

export function loadActor(userId: number): Actor | null {
  return (getDb().prepare(`SELECT u.id, u.role, u.access, u.status, ${SECTIONS_SQL} FROM users u WHERE u.id = ?`).get(userId) as unknown as Actor | undefined) ?? null;
}

export function loadDraftItem(draftId: number): DraftItem | null {
  const r = getDb()
    .prepare('SELECT created_by, source, status, slug, published_commit, published_at, unpublished_at, submitter_notified_at, publish_at, publish_fail_count, section, review_state, review_version, updated_at FROM drafts WHERE id = ?')
    .get(draftId) as Record<string, unknown> | undefined;
  if (!r) return null;
  return {
    createdBy: r.created_by == null ? null : Number(r.created_by),
    source: String(r.source),
    status: String(r.status),
    everLive: [r.slug, r.published_commit, r.published_at, r.unpublished_at, r.submitter_notified_at].some((v) => v != null),
    scheduled: r.publish_at != null && Number(r.publish_fail_count) < MAX_FAILURES,
    section: String(r.section),
    reviewState: readReviewState(r.review_state, r.review_version, r.updated_at),
  };
}

/** For the shared mutation functions: may this user (read fresh from the database) do this to this draft? */
export const userMayDraft = (userId: number, action: string, draftId: number): boolean => can(loadActor(userId), action, loadDraftItem(draftId));
export const userMay = (userId: number, action: string, item?: { section: string }): boolean => can(loadActor(userId), action, item);
