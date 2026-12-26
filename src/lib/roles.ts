// Roles and per-person extras as data (issue #244): the only writer of `roles`, `role_permissions`, `user_permissions` and
// of users.role / access / role_id. Decisions stay in permissions.ts. Every change is made by a signed-in person who is
// loaded again inside the transaction, and these rules hold whatever a screen offers:
//   - the Administrator role can't be changed or removed, and only custom roles are renamed or deleted;
//   - nobody gives, takes away or touches what they don't hold themselves (checked with each person's real sections, before
//     and after the change; what they hold only until a date they can't pass on), or changes their own rights;
//   - writing your own drafts belongs to every role;
//   - users.role and users.access only ever say what an OLDER image may safely read (docs/STORAGE.md "Rolling back").
// Audit entries hold ids, permission keys and field names only.
import { createHash, randomBytes } from 'node:crypto';
import { getDb } from './db';
import { audit } from './auth/audit';
import { loadActor } from './draft-access';
import { groupsOn } from './groups';
import { roleIdSql } from './actor-sql';
import { BUILTIN_ROLES, FLOOR, PERMISSIONS, grantable, olderAccessFor, permission, validScope, type Grant } from './permission-catalogue';
import { can, holdsAll, isBuiltinRole, lacking, rightsOf, sectionKeys, type Actor } from './permissions';

export interface Role { id: string; name: string; builtin: boolean; version: number; grants: Grant[]; people: number }
export type RoleResult = { ok: true; id: string; sectionsCleared?: number; groupsCleared?: number } | { ok: false; error: string; status: number };

const fail = (error: string, status = 400) => ({ ok: false as const, error, status });
const NOT_HELD = 'You can only give or take away permissions you hold yourself.';
const CHANGED = 'Someone else changed this role. Reload and try again.';

const grantsOf = (roleId: string): Grant[] => (getDb().prepare('SELECT permission, scope FROM role_permissions WHERE role_id = ? ORDER BY permission').all(roleId) as { permission: string; scope: string }[]).map((r) => [r.permission, r.scope] as const);

export function getRole(id: string): Role | null {
  const r = getDb().prepare(`SELECT ro.id, ro.name, ro.builtin, ro.version, (SELECT COUNT(*) FROM users u WHERE ${roleIdSql('u')} = ro.id) AS people FROM roles ro WHERE ro.id = ?`).get(id) as { id: string; name: string; builtin: number; version: number; people: number } | undefined;
  return r ? { id: r.id, name: r.name, builtin: r.builtin === 1, version: r.version, people: Number(r.people), grants: grantsOf(r.id) } : null;
}

/** The built-in roles in their usual order, then the custom ones by name. While groups are off (issue #267), the built-in
 * role that works only in them is not listed unless someone has it. */
export function listRoles(): Role[] {
  const order = Object.keys(BUILTIN_ROLES);
  const ids = (getDb().prepare('SELECT id FROM roles ORDER BY lower(name)').all() as { id: string }[]).map((r) => r.id);
  const at = (id: string) => (order.includes(id) ? order.indexOf(id) : order.length);
  return ids.sort((a, b) => at(a) - at(b)).map((id) => getRole(id)!).filter((r) => r.id !== 'communicator' || r.people > 0 || groupsOn());
}

/** Do this role's rights depend on the person's sections? */
export const roleUsesSections = (id: string): boolean => grantsOf(id).some(([, scope]) => scope === 'sections');

/** Do this role's rights depend on the person's conferences or groups (issue #267)? */
export const roleUsesGroups = (id: string): boolean => grantsOf(id).some(([, scope]) => scope === 'group');

/** May this role be given now? One that reaches only groups needs the feature on. */
export const roleOffered = (id: string): boolean => !!getRole(id) && (groupsOn() || !roleUsesGroups(id));

/** The names of permissions as a person reads them, in the catalogue's order. */
export const permissionNames = (keys: Iterable<string>): string[] => {
  const wanted = new Set(keys);
  return PERMISSIONS.filter((p) => wanted.has(p.key)).map((p) => p.label);
};

/**
 * What the actor lacks of what any of these hold, in words; '' when nothing is missing. Only permission names: what a role
 * allows is no one's private detail.
 */
export function lackingWords(actor: Actor | null, ...targets: (Actor | null)[]): string {
  const keys = new Set<string>();
  for (const target of targets) {
    if (!target) continue;
    const missing = lacking(actor, target);
    if (missing === 'admin') return ' Only an administrator can manage an administrator.';
    for (const k of missing) keys.add(k);
  }
  return keys.size ? ` You don’t hold: ${permissionNames(keys).join(', ')}.` : '';
}

/** What a person holds only for certain sections, by role or by an extra of their own, in words. */
export const sectionBoundRights = (userId: number): string[] => {
  const actor = loadActor(userId);
  return actor && actor.role !== 'admin' ? permissionNames([...rightsOf(actor)].filter(([, scopes]) => scopes.has('sections') && !scopes.has('all')).map(([k]) => k)) : [];
};

/** Does one of the person's own extras reach only their sections (one still running)? */
export const hasSectionExtra = (userId: number): boolean =>
  (getDb().prepare("SELECT permission FROM user_permissions WHERE user_id = ? AND effect = 'grant' AND scope = 'sections' AND (ends_at IS NULL OR ends_at > ?)").all(userId, Date.now()) as { permission: string }[]).some((r) => grantable(r.permission));

/**
 * Must the person's sections be kept for an extra? Also for one a later release gave that this version doesn't know: it
 * grants nothing here, but its sections have to be there when that release runs again.
 */
export const keepsSections = (userId: number): boolean =>
  hasSectionExtra(userId) || (getDb().prepare("SELECT permission FROM user_permissions WHERE user_id = ? AND effect = 'grant' AND scope = 'sections' AND (ends_at IS NULL OR ends_at > ?)").all(userId, Date.now()) as { permission: string }[]).some((r) => !permission(r.permission));

const groupExtras = (userId: number): string[] =>
  (getDb().prepare("SELECT permission FROM user_permissions WHERE user_id = ? AND effect = 'grant' AND scope = 'group' AND (ends_at IS NULL OR ends_at > ?)").all(userId, Date.now()) as { permission: string }[]).map((r) => r.permission);
/** As hasSectionExtra() and keepsSections(), for the person's groups. */
export const hasGroupExtra = (userId: number): boolean => groupExtras(userId).some(grantable);
export const keepsGroups = (userId: number): boolean => groupExtras(userId).some((k) => grantable(k) || !permission(k));
const userGroupRows = (userId: number): string[] => (getDb().prepare('SELECT group_key FROM user_groups WHERE user_id = ? ORDER BY group_key').all(userId) as { group_key: string }[]).map((r) => r.group_key);

/** The role part of an Actor, for asking permissions.ts about a role before anyone has it. */
export const roleActor = (roleId: string, grants: readonly Grant[], sections: readonly string[] = [], groups: readonly string[] = []): Actor =>
  ({ id: Number.MAX_SAFE_INTEGER, role: roleId === 'admin' ? 'admin' : 'editor', roleId, rolePermissions: grants, sections, groups });

/** May this person give someone the role (with these sections and groups)? */
export const mayGiveRole = (actor: Actor | null, roleId: string, sections: readonly string[] = [], groups: readonly string[] = []): boolean =>
  roleOffered(roleId) && holdsAll(actor, roleActor(roleId, grantsOf(roleId), sections, groups));

/** The names and rows of a role from a screen: known permissions and scopes only, each once, the floor always there. */
function cleanGrants(input: readonly Grant[]): Grant[] | null {
  const out = new Map<string, string>(FLOOR.map((k) => [k, 'all']));
  for (const [key, scope] of input) {
    if (!grantable(key) || !validScope(key, scope) || (FLOOR.includes(key) && scope !== 'all')) return null;
    out.set(key, scope);
  }
  return [...out].sort((a, b) => a[0].localeCompare(b[0]));
}

/**
 * Why a role can't be changed, in words, when someone who has it holds more. What one person holds beyond the role is only
 * told to someone who manages people.
 */
export const holdersWords = (actor: Actor, people: readonly number[]): string => (can(actor, 'people.manage') ? lackingWords(actor, ...people.map(loadActor)) : ' Someone who has it holds more than you do.');

/** Does the actor hold everything each of these people holds? Asked before and after a change that reaches them. */
const holdsAllOf = (actor: Actor, people: readonly number[]): boolean => people.every((id) => { const p = loadActor(id); return !p || holdsAll(actor, p); });

const cleanName = (name: string): string => name.replace(/\s+/g, ' ').trim().slice(0, 60);
const nameTaken = (name: string, but = '') => !!getDb().prepare('SELECT 1 FROM roles WHERE lower(name) = lower(?) AND id <> ?').get(name, but);

/**
 * Write what a role lets an older image see of one person: users.role, access and role_id (NULL when role and access
 * already name a built-in role). Call inside a transaction. Every write of role or access raises role_stamp, or
 * migration 059's trigger takes it for an older image's change.
 */
export function storeUserRole(userId: number, roleId: string): void {
  const db = getDb();
  const role = roleId === 'admin' ? 'admin' : 'editor';
  let access: string = 'full';
  if (role === 'editor') {
    const removed = new Set((db.prepare("SELECT permission FROM user_permissions WHERE user_id = ? AND effect = 'remove' AND (ends_at IS NULL OR ends_at > ?)").all(userId, Date.now()) as { permission: string }[]).map((r) => r.permission));
    access = olderAccessFor(grantsOf(roleId).filter(([k]) => !removed.has(k)));
  }
  const natural = role === 'admin' ? 'admin' : access === 'full' ? 'editor' : access;
  db.prepare('UPDATE users SET role = ?, access = ?, role_id = ?, role_stamp = role_stamp + 1 WHERE id = ?').run(role, access, natural === roleId ? null : roleId, userId);
}

const roleIdOf = (userId: number): string | null => (getDb().prepare(`SELECT ${roleIdSql('u')} AS id FROM users u WHERE u.id = ?`).get(userId) as { id: string } | undefined)?.id ?? null;
const peopleWith = (roleId: string): number[] => (getDb().prepare(`SELECT u.id FROM users u WHERE ${roleIdSql('u')} = ?`).all(roleId) as { id: number }[]).map((r) => r.id);

/** A refusal undoes whatever was written. */
function transaction<T extends { ok: boolean }>(work: () => T): T {
  const db = getDb();
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = work();
    db.exec(out.ok ? 'COMMIT' : 'ROLLBACK');
    return out;
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* already closed */ }
    throw err;
  }
}

/** A new custom role with what a Contributor has unless `grants` says otherwise, or a copy of an existing one (never a copy of Administrator). */
export function createRole(actorId: number, input: { name: string; copyOf?: string; grants?: readonly Grant[] }, ip: string): RoleResult {
  return transaction(() => {
    const actor = loadActor(actorId);
    if (!can(actor, 'roles.manage')) return fail('You don’t have permission to do that.', 403);
    const name = cleanName(input.name);
    if (!name) return fail('Give the role a name.');
    if (nameTaken(name)) return fail('There is already a role with that name.');
    if (input.copyOf !== undefined && (input.copyOf === 'admin' || !getRole(input.copyOf))) return fail('Choose a role to copy.');
    const grants = cleanGrants(input.grants ?? (input.copyOf ? grantsOf(input.copyOf).filter(([k]) => grantable(k)) : BUILTIN_ROLES.contributor.grants));
    if (!grants) return fail('Choose permissions from the list.');
    const id = `r_${randomBytes(8).toString('hex')}`;
    if (!holdsAll(actor, roleActor(id, grants))) return fail(NOT_HELD + lackingWords(actor, roleActor(id, grants)), 403);
    const db = getDb();
    const now = Date.now();
    db.prepare('INSERT INTO roles (id, name, builtin, created_at, updated_at) VALUES (?, ?, 0, ?, ?)').run(id, name, now, now);
    const ins = db.prepare('INSERT INTO role_permissions (role_id, permission, scope) VALUES (?, ?, ?)');
    for (const [key, scope] of grants) ins.run(id, key, scope);
    audit('role.create', { userId: actorId, target: `role:${id}`, ip, detail: { permissions: grants.map(([k]) => k), ...(input.copyOf ? { copyOf: input.copyOf } : {}) } });
    return { ok: true as const, id };
  });
}

/** The checks every change of an existing role shares. */
function changeable(actorId: number, roleId: string, version: number): { actor: Actor; role: Role } | { ok: false; error: string; status: number } {
  const actor = loadActor(actorId);
  if (!actor || !can(actor, 'roles.manage')) return fail('You don’t have permission to do that.', 403);
  const role = getRole(roleId);
  if (!role) return fail('That role was not found.', 404);
  if (role.id === 'admin') return fail('The Administrator role can’t be changed.', 403);
  if (actor.role !== 'admin' && roleIdOf(actorId) === role.id) return fail('You can’t change your own rights.', 403);
  if (role.version !== version) return fail(CHANGED, 409);
  if (!holdsAll(actor, roleActor(role.id, role.grants))) return fail(NOT_HELD + lackingWords(actor, roleActor(role.id, role.grants)), 403);
  if (!holdsAllOf(actor, peopleWith(role.id))) return fail(NOT_HELD + holdersWords(actor, peopleWith(role.id)), 403);
  return { actor, role };
}

const bump = (roleId: string) => getDb().prepare('UPDATE roles SET version = version + 1, updated_at = ? WHERE id = ?').run(Date.now(), roleId);

export function renameRole(actorId: number, roleId: string, version: number, nameIn: string, ip: string): RoleResult {
  return transaction(() => {
    const found = changeable(actorId, roleId, version);
    if ('ok' in found) return found;
    if (found.role.builtin) return fail('Only roles you made can be renamed.', 403);
    const name = cleanName(nameIn);
    if (!name) return fail('Give the role a name.');
    if (nameTaken(name, roleId)) return fail('There is already a role with that name.');
    getDb().prepare('UPDATE roles SET name = ? WHERE id = ?').run(name, roleId);
    bump(roleId);
    audit('role.rename', { userId: actorId, target: `role:${roleId}`, ip, detail: { changed: ['name'] } });
    return { ok: true as const, id: roleId };
  });
}

/**
 * Replace what a role allows. What the person could not see stays: a permission this version doesn't know, and, when the
 * form says which permissions it `shown`, any known one it left out (a tab opened before an update).
 */
export function setRolePermissions(actorId: number, roleId: string, version: number, input: readonly Grant[], ip: string, shown?: readonly string[]): RoleResult {
  return transaction(() => {
    const found = changeable(actorId, roleId, version);
    if ('ok' in found) return found;
    const unseen = found.role.grants.filter(([k]) => grantable(k) && shown && !shown.includes(k) && !input.some(([i]) => i === k));
    const known = cleanGrants([...input, ...unseen]);
    const grants = known && [...known, ...found.role.grants.filter(([k]) => !permission(k))];
    if (!grants) return fail('Choose permissions from the list.');
    if (!holdsAll(found.actor, roleActor(roleId, grants))) return fail(NOT_HELD + lackingWords(found.actor, roleActor(roleId, grants)), 403);
    const db = getDb();
    // Name the role on everyone who has it before what it allows changes what their stored level may say.
    const people = peopleWith(roleId);
    const usedSections = roleUsesSections(roleId), usedGroups = roleUsesGroups(roleId);
    for (const id of people) db.prepare('UPDATE users SET role_id = ? WHERE id = ?').run(roleId, id);
    db.prepare('DELETE FROM role_permissions WHERE role_id = ?').run(roleId);
    const ins = db.prepare('INSERT INTO role_permissions (role_id, permission, scope) VALUES (?, ?, ?)');
    for (const [key, scope] of grants) ins.run(roleId, key, scope);
    for (const id of people) storeUserRole(id, roleId);
    // The role reaches sections only from now on: ones left over from something earlier must not come back to life.
    const cleared = usedSections || !roleUsesSections(roleId) ? [] : people.filter((id) => !keepsSections(id));
    for (const id of cleared) db.prepare('DELETE FROM user_sections WHERE user_id = ?').run(id);
    const unused = usedGroups || !roleUsesGroups(roleId) ? [] : people.filter((id) => !keepsGroups(id));
    for (const id of unused) db.prepare('DELETE FROM user_groups WHERE user_id = ?').run(id);
    if (!holdsAllOf(found.actor, people)) return fail(NOT_HELD + holdersWords(found.actor, people), 403);
    bump(roleId);
    const before = new Set(found.role.grants.map(([k, s]) => `${k} ${s}`));
    const after = new Set(grants.map(([k, s]) => `${k} ${s}`));
    const changed = [...new Set([...before, ...after].filter((v) => !before.has(v) || !after.has(v)).map((v) => v.split(' ')[0]))].sort();
    audit('role.update', { userId: actorId, target: `role:${roleId}`, ip, detail: { changed, ...(cleared.length ? { needSections: cleared } : {}), ...(unused.length ? { needGroups: unused } : {}) } });
    return { ok: true as const, id: roleId, sectionsCleared: cleared.length, groupsCleared: unused.length };
  });
}

/** Delete a custom role; the people who had it become Contributors. `listed` is who the confirmation named. */
export function deleteRole(actorId: number, roleId: string, version: number, ip: string, listed?: readonly number[]): RoleResult {
  return transaction(() => {
    const found = changeable(actorId, roleId, version);
    if ('ok' in found) return found;
    if (found.role.builtin || isBuiltinRole(roleId)) return fail('Only roles you made can be deleted.', 403);
    const people = peopleWith(roleId);
    if (listed && (listed.length !== people.length || !people.every((id) => listed.includes(id)))) return fail('The people who have this role changed. Check the list, then delete it again.', 409);
    // Their sections go with the role, so nothing given later applies to sections nobody chose. An extra of their own that
    // reaches only their sections still needs them (issue #245).
    const sections = getDb().prepare('DELETE FROM user_sections WHERE user_id = ?');
    const groups = getDb().prepare('DELETE FROM user_groups WHERE user_id = ?');
    for (const id of people) { storeUserRole(id, 'contributor'); if (!keepsSections(id)) sections.run(id); if (!keepsGroups(id)) groups.run(id); }
    if (!holdsAllOf(found.actor, people)) return fail(NOT_HELD + holdersWords(found.actor, people), 403);
    getDb().prepare('DELETE FROM roles WHERE id = ?').run(roleId);
    audit('role.delete', { userId: actorId, target: `role:${roleId}`, ip, detail: { movedToContributor: people } });
    return { ok: true as const, id: roleId };
  });
}

export interface Extra { permission: string; effect: 'grant' | 'remove'; scope: string; endsAt: number | null }

export const listExtras = (userId: number): Extra[] =>
  (getDb().prepare('SELECT permission, effect, scope, ends_at AS endsAt FROM user_permissions WHERE user_id = ? ORDER BY permission').all(userId) as unknown as Extra[]).map((r) => ({ ...r }));

/** What the People screen shows of someone's rights, as one value: a change made from an older view of them is refused. */
export const rightsMark = (userId: number): string => createHash('sha256').update(JSON.stringify([
  roleIdOf(userId),
  (getDb().prepare('SELECT section FROM user_sections WHERE user_id = ? ORDER BY section').all(userId) as { section: string }[]).map((r) => r.section),
  userGroupRows(userId),
  listExtras(userId).map((e) => [e.permission, e.effect, e.scope, e.endsAt]),
])).digest('base64url').slice(0, 22);
export const MOVED = 'Someone else changed this person’s role, sections or extras since you looked. Nothing was changed. Check them below, then try again.';

/** Give or remove one permission for one person, on top of their role; `change` null takes the extra away again. */
export function setExtra(actorId: number, targetId: number, key: string, change: { effect: 'grant' | 'remove'; scope?: string; endsAt?: number | null } | null, ip: string, seen?: string): { ok: true } | { ok: false; error: string; status: number } {
  return transaction(() => {
    const actor = loadActor(actorId);
    if (!actor || !can(actor, 'people.manage')) return fail('You don’t have permission to do that.', 403);
    if (actorId === targetId) return fail('You can’t change your own rights.', 403);
    const target = loadActor(targetId);
    if (!target) return fail('That person was not found.', 404);
    if (target.role === 'admin') return fail('Administrators can do everything; there is nothing to add or remove.', 403);
    if (seen !== undefined && seen !== rightsMark(targetId)) return fail(MOVED, 409);
    const known = permission(key);
    if (!known) return fail('Choose a permission from the list.');
    if (!grantable(key)) return fail('Only administrators can have that.', 403);
    if (!holdsAll(actor, target)) return fail(NOT_HELD + lackingWords(actor, target), 403);
    const db = getDb();
    const endsAt = change?.endsAt ?? null;
    const scope = change?.effect === 'grant' ? change.scope ?? 'all' : 'all';
    if (change) {
      if (change.effect !== 'grant' && change.effect !== 'remove') return fail('Choose give or remove.');
      if (change.effect === 'remove' && known.floor) return fail('Everyone has that; it can’t be removed.');
      if (!validScope(key, scope) || (scope === 'group' && !groupsOn())) return fail('Choose how far it reaches.');
      if (endsAt !== null && !(Number.isSafeInteger(endsAt) && endsAt > Date.now())) return fail('The end date has to be in the future.');
    }
    // What the person would hold afterwards, and the permission itself (taking it away counts too), must be the actor's.
    const usedSections = roleUsesSections(roleIdOf(targetId)!) || keepsSections(targetId);
    const sections = usedSections ? target.sections : [];
    const usedGroups = roleUsesGroups(roleIdOf(targetId)!) || keepsGroups(targetId);
    const groups = usedGroups ? target.groupsStored ?? target.groups : [];
    const next: Actor = { ...target, sections, groups, groupsStored: groups, extras: [...(target.extras ?? []).filter(([p]) => p !== key), ...(change ? [[key, change.effect, scope, endsAt] as const] : [])] };
    // How far what is touched reaches: what is given; what an extra being cleared gave; else what the role gives them.
    const had = listExtras(targetId).find((e) => e.permission === key);
    const byRole = [...(rightsOf({ ...target, extras: [] }).get(key) ?? [])];
    const reach = change?.effect === 'grant' ? scope : had?.effect === 'grant' && validScope(key, had.scope) ? had.scope : byRole[0] ?? (known.scoped ? known.scopes?.[0] ?? 'sections' : 'all');
    const touched: Actor = roleActor('touched', [[key, reach]], sectionKeys(sections), groups);
    if (!holdsAll(actor, next) || !holdsAll(actor, touched)) return fail(NOT_HELD + lackingWords(actor, next, touched), 403);
    // Sections nothing uses any more (an extra that ran out, a role edited since) must not come back with a new one.
    if (!usedSections) db.prepare('DELETE FROM user_sections WHERE user_id = ?').run(targetId);
    if (!usedGroups) db.prepare('DELETE FROM user_groups WHERE user_id = ?').run(targetId);
    if (change) {
      db.prepare('INSERT INTO user_permissions (user_id, permission, effect, scope, ends_at, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (user_id, permission) DO UPDATE SET effect = excluded.effect, scope = excluded.scope, ends_at = excluded.ends_at, created_at = excluded.created_at, created_by = excluded.created_by')
        .run(targetId, key, change.effect, scope, endsAt, Date.now(), actorId);
    } else if (!Number(db.prepare('DELETE FROM user_permissions WHERE user_id = ? AND permission = ?').run(targetId, key).changes)) {
      return fail('That person has nothing extra for that permission.', 404);
    }
    // The last thing that used their sections is gone: so are the sections, or a later extra would apply to ones nobody chose.
    if (usedSections && !roleUsesSections(roleIdOf(targetId)!) && !keepsSections(targetId)) db.prepare('DELETE FROM user_sections WHERE user_id = ?').run(targetId);
    if (usedGroups && !roleUsesGroups(roleIdOf(targetId)!) && !keepsGroups(targetId)) db.prepare('DELETE FROM user_groups WHERE user_id = ?').run(targetId);
    storeUserRole(targetId, roleIdOf(targetId)!);
    audit('admin.permission_changed', { userId: actorId, target: `user:${targetId}`, ip, detail: { permission: key, change: change ? change.effect : 'cleared', ...(change && known.scoped && change.effect === 'grant' ? { scope } : {}), ...(endsAt ? { endsAt } : {}) } });
    return { ok: true as const };
  });
}
