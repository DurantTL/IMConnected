// What one query reads about a person for src/lib/permissions.ts (issues #177, #178, #244): the role, its permissions,
// the person's extras and sections, all in the row of `users u`. No imports, so work-sql.ts, the scripts and the tests can
// use it. Every string is constant SQL.

/** The id of the role of the `users` row `u`: the stored one, or else the built-in one that role and access name. */
export const roleIdSql = (u: string): string =>
  `COALESCE(${u}.role_id, CASE WHEN ${u}.role = 'admin' THEN 'admin' WHEN ${u}.access = 'full' THEN 'editor' WHEN ${u}.access = 'section' THEN 'section' ELSE 'contributor' END)`;

/** user_sections of the user row `u`, joined, for the same query that reads the role (read fresh on every check). */
export const SECTIONS_SQL = '(SELECT group_concat(us.section) FROM user_sections us WHERE us.user_id = u.id) AS sections';

/** The conferences or groups of the user row `u` that are still in use (issue #267): a retired one gives nothing. */
export const GROUPS_SQL = `(SELECT group_concat(ug.group_key) FROM user_groups ug JOIN site_groups g ON g.key = ug.group_key AND g.retired_at IS NULL AND g.removed_at IS NULL
  WHERE ug.user_id = u.id) AS groups_held`;

/** All of them, a retired one too: it comes back to life when the group is used again, so passing rights on counts it. */
export const GROUPS_STORED_SQL = '(SELECT group_concat(ug.group_key) FROM user_groups ug WHERE ug.user_id = u.id) AS groups_stored';

/** Select this from `users u`; give the row to actorFields(). Includes u.role, u.access and `sections`. */
export const ACTOR_SQL = `u.role, u.access, u.new_dashboard, u.color_scheme, ${SECTIONS_SQL}, ${GROUPS_SQL}, ${GROUPS_STORED_SQL}, ${roleIdSql('u')} AS role_id_now,
  (SELECT ro.name FROM roles ro WHERE ro.id = ${roleIdSql('u')}) AS role_name,
  (SELECT json_group_array(json_array(rp.permission, rp.scope)) FROM role_permissions rp WHERE rp.role_id = ${roleIdSql('u')}) AS role_permissions,
  (SELECT json_group_array(json_array(up.permission, up.effect, up.scope, up.ends_at)) FROM user_permissions up WHERE up.user_id = u.id) AS extras`;

export interface ActorRow { role: string; access: string | null; new_dashboard: number; color_scheme: string; sections: string | null; groups_held: string | null; groups_stored: string | null; role_id_now: string; role_name: string | null; role_permissions: string | null; extras: string | null }

/** The color choices of the new dashboard (issue #298). */
export const SCHEMES = ['device', 'light', 'dark'] as const;
export type Scheme = (typeof SCHEMES)[number];
export const readScheme = (v: unknown): Scheme => (v === 'light' || v === 'dark' ? v : 'device');

/** The role part of an Actor. A role that does not exist has no name and no permissions: it grants nothing. */
export function actorFields(row: ActorRow) {
  return {
    role: row.role,
    access: row.access,
    // Issue #250: which dashboard they see. It decides no permission.
    newDashboard: row.new_dashboard === 1,
    // Issue #298: how it looks. Anything unknown is read as following the device.
    colorScheme: readScheme(row.color_scheme),
    groups: row.groups_held ? row.groups_held.split(',') : [],
    groupsStored: row.groups_stored ? row.groups_stored.split(',') : [],
    roleId: row.role_id_now,
    roleName: row.role_name,
    rolePermissions: row.role_name === null ? null : (JSON.parse(row.role_permissions ?? '[]') as [string, string][]),
    extras: JSON.parse(row.extras ?? '[]') as [string, string, string, number | null][],
  };
}

// ---- paused accounts (issue #246) ----
// A paused account is not active until the stored moment has passed; nothing has to run for it to work again. Every query
// that asks "is this account active?" uses these, never `status = 'active'` alone (scripts/test-account-controls.mjs
// fails on a new one).

/** Is the pause of the `users` row `u` still running? */
export const pausedSql = (u: string): string => `(COALESCE(${u}.paused_until, 0) > CAST(unixepoch('subsec') * 1000 AS INTEGER))`;
/** Active and not paused. */
export const activeSql = (u: string): string => `(${u}.status = 'active' AND NOT ${pausedSql(u)})`;
/** The status for deciding: 'paused' in place of 'active' while a pause runs, so every `=== 'active'` test refuses. */
export const statusSql = (u: string): string => `(CASE WHEN ${u}.status = 'active' AND ${pausedSql(u)} THEN 'paused' ELSE ${u}.status END)`;
