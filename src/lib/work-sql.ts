// The pieces of issue #180 that the drafts lists and the assignment code both need: the America/Chicago day and the SQL
// for "Needs a new owner". No database here, so drafts.ts can use it without a cycle. Every string is constant SQL over
// the drafts table aliased `d`; nothing from a request is ever put into it.
import { activeSql, roleIdSql } from './actor-sql.ts';
import { SECTION_KEYS } from './site.ts';

/** As permissions.ts: an assignment to a section this version does not know gives no right to publish there. */
const KNOWN_SECTION_SQL = `(d.section IN (${SECTION_KEYS.map((k) => `'${k}'`).join(', ')}) OR d.section IN (SELECT added.key FROM added_sections added WHERE added.retired_at IS NULL))`;

/** Today's date in America/Chicago as YYYY-MM-DD. `now` is injectable for tests. */
export function chicagoDay(now: number = Date.now()): string {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(now));
  return ['year', 'month', 'day'].map((type) => parts.find((p) => p.type === type)!.value).join('-');
}

/** Only open work can be overdue: the due day is over once the Chicago day after it starts. */
export const isOverdue = (dueDate: string | null, status: string, now: number = Date.now()): boolean =>
  !!dueDate && (status === 'new' || status === 'in_review') && dueDate < chicagoDay(now);

export const OPEN_SQL = "d.status IN ('new', 'in_review')";

/** Failed attempts after which a scheduled publish stops until an editor reschedules. */
export const MAX_FAILURES = 3;
/** No publish is going to run: never scheduled, or stopped after MAX_FAILURES (draft-access's `scheduled`, negated). */
export const NOT_SCHEDULED_SQL = `(d.publish_at IS NULL OR d.publish_fail_count >= ${MAX_FAILURES})`;

/**
 * Does the user `au` hold `permission` with `scope`? From the role's rows or a running grant, unless a running removal takes
 * it away (permissions.rightsOf() in SQL). `permission` and `scope` are constants of this file.
 */
const NOW_SQL = '(unixepoch() * 1000)';
const holdsSql = (permission: string, scope: string): string => `(NOT EXISTS (SELECT 1 FROM user_permissions ux WHERE ux.user_id = au.id AND ux.permission = '${permission}' AND ux.effect = 'remove' AND (ux.ends_at IS NULL OR ux.ends_at > ${NOW_SQL}))
    AND (EXISTS (SELECT 1 FROM role_permissions rp WHERE rp.role_id = ${roleIdSql('au')} AND rp.permission = '${permission}' AND rp.scope = '${scope}')
      OR EXISTS (SELECT 1 FROM user_permissions ug WHERE ug.user_id = au.id AND ug.permission = '${permission}' AND ug.effect = 'grant' AND ug.scope = '${scope}' AND (ug.ends_at IS NULL OR ug.ends_at > ${NOW_SQL}))))`;

const IN_SECTION_SQL = `${KNOWN_SECTION_SQL} AND EXISTS (SELECT 1 FROM user_sections us WHERE us.user_id = au.id AND (us.section = d.section OR (us.section = 'columns' AND d.section = 'features')))`;
const MINE_SQL = "(d.created_by = au.id AND d.source = 'editor')";
const coversSql = (permission: string): string => `(${holdsSql(permission, 'all')} OR (${holdsSql(permission, 'sections')} AND ${IN_SECTION_SQL}) OR (${holdsSql(permission, 'own')} AND ${MINE_SQL}))`;

/** A writer's own draft that nothing is going to publish: never live and not scheduled. Every role has stories.write. */
const FREE_OWN_SQL = `(${MINE_SQL} AND d.slug IS NULL AND d.published_commit IS NULL AND d.published_at IS NULL
        AND d.unpublished_at IS NULL AND d.submitter_notified_at IS NULL AND ${NOT_SCHEDULED_SQL})`;

/** permissions.canBeAssigned() for the current assignee, in SQL (test-my-work.mjs and test-roles.mjs check they agree). */
const ASSIGNEE_FITS_SQL = `EXISTS (SELECT 1 FROM users au WHERE au.id = d.assignee_id AND ${activeSql('au')} AND (
    au.role = 'admin'
    OR (au.role = 'editor' AND ${roleIdSql('au')} <> 'admin' AND EXISTS (SELECT 1 FROM roles ro WHERE ro.id = ${roleIdSql('au')})
      AND ((${coversSql('stories.edit')} AND (${coversSql('stories.publish')} OR ${NOT_SCHEDULED_SQL})) OR ${FREE_OWN_SQL}))))`;

export const NEEDS_OWNER_SQL = `(${OPEN_SQL} AND d.assignee_id IS NOT NULL AND NOT ${ASSIGNEE_FITS_SQL})`;
