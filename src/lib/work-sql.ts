// The pieces of issue #180 that the drafts lists and the assignment code both need: the organization's day and the SQL
// for "Needs a new owner". No database here, so drafts.ts can use it without a cycle. Every string is constant SQL over
// the drafts table aliased `d`; nothing from a request is ever put into it.
import { activeSql, roleIdSql } from './actor-sql.ts';
import { SECTION_KEYS } from './site.ts';
import { zoneDay } from './organization.ts';

/** As permissions.ts: an assignment to a section this version does not know gives no right to publish there. */
const KNOWN_SECTION_SQL = `(d.section IN (${SECTION_KEYS.map((k) => `'${k}'`).join(', ')}) OR d.section IN (SELECT added.key FROM added_sections added WHERE added.retired_at IS NULL))`;

/** Today's date in the organization's time zone (issue #255) as YYYY-MM-DD. `now` is injectable for tests. */
export function chicagoDay(now: number = Date.now()): string {
  return zoneDay(now);
}

/** Only open work can be overdue: the due day is over once the day after it starts. */
export const isOverdue = (dueDate: string | null, status: string, now: number = Date.now()): boolean =>
  !!dueDate && (status === 'new' || status === 'in_review') && dueDate < chicagoDay(now);

export const OPEN_SQL = "d.status IN ('new', 'in_review')";

/** The conference or group a draft is in (issue #267): its own choice, else its story's. '' = none. */
export const DRAFT_GROUP_SQL = "COALESCE(d.group_key, (SELECT sg.group_key FROM stories sg WHERE sg.slug = d.slug), '')";
/** As features.ts: the feature starts off, so it is on only when the saved row lists it as turned on (and not off). */
const GROUPS_ON_SQL = `EXISTS (SELECT 1 FROM feature_settings fs WHERE fs.id = 1 AND CASE WHEN json_valid(fs.config) THEN
  EXISTS (SELECT 1 FROM json_each(fs.config, '$.on') WHERE value = 'groups') AND NOT EXISTS (SELECT 1 FROM json_each(fs.config, '$.off') WHERE value = 'groups') ELSE 0 END)`;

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
const IN_GROUP_SQL = `${GROUPS_ON_SQL} AND EXISTS (SELECT 1 FROM user_groups ug JOIN site_groups g ON g.key = ug.group_key AND g.retired_at IS NULL AND g.removed_at IS NULL
  WHERE ug.user_id = au.id AND ug.group_key = ${DRAFT_GROUP_SQL})`;
const MINE_SQL = "(d.created_by = au.id AND d.source = 'editor')";
const coversSql = (permission: string): string => `(${holdsSql(permission, 'all')} OR (${holdsSql(permission, 'sections')} AND ${IN_SECTION_SQL}) OR (${holdsSql(permission, 'group')} AND ${IN_GROUP_SQL}) OR (${holdsSql(permission, 'own')} AND ${MINE_SQL}))`;

/** A writer's own draft that nothing is going to publish: never live and not scheduled. Every role has stories.write. */
const FREE_OWN_SQL = `(${MINE_SQL} AND d.slug IS NULL AND d.published_commit IS NULL AND d.published_at IS NULL
        AND d.unpublished_at IS NULL AND d.submitter_notified_at IS NULL AND ${NOT_SCHEDULED_SQL})`;

/** permissions.canBeAssigned() for the current assignee, in SQL (test-my-work.mjs and test-roles.mjs check they agree). */
const ASSIGNEE_FITS_SQL = `EXISTS (SELECT 1 FROM users au WHERE au.id = d.assignee_id AND ${activeSql('au')} AND (
    au.role = 'admin'
    OR (au.role = 'editor' AND ${roleIdSql('au')} <> 'admin' AND EXISTS (SELECT 1 FROM roles ro WHERE ro.id = ${roleIdSql('au')})
      AND ((${coversSql('stories.edit')} AND (${coversSql('stories.publish')} OR ${NOT_SCHEDULED_SQL})) OR ${FREE_OWN_SQL}))))`;

export const NEEDS_OWNER_SQL = `(${OPEN_SQL} AND d.assignee_id IS NOT NULL AND NOT ${ASSIGNEE_FITS_SQL})`;
