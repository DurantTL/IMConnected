// Editor account management for administrators: list, invite, role, disable and re-enable, reset 2FA.
// Every function here assumes the caller already passed the fresh-factor check (src/lib/auth/fresh.ts). Each one asks
// again whether the acting person may manage people, holds everything the other person holds and would get, and is not
// changing their own rights (issue #244; an administrator may still step down). Audit entries hold ids only, never emails.
import { createHash, randomBytes } from 'node:crypto';
import { getDb } from './db';
import { audit } from './auth/audit';
import { allocateUserId, resetTwoFactor } from './db/db-core.mjs';
import { buildInviteEmail, postEmail } from './email';
import { dressed } from './notice-settings';
import { siteUrl } from './draft-http';
import { can, holdsAll, sectionKeys } from './permissions';
import { activeSql, pausedSql, roleIdSql } from './actor-sql';
import { NOT_THIS_DOMAIN, inviteMs, hasWayIn, invitationAllowed, leavesNoAdminWhoCanSignIn, methodAllowed, securitySettings } from './security-settings';
import { addDays, dayStartMs, validDay } from './calendar-dates';
import { chicagoDay } from './work-sql';
import { getRole, hasGroupExtra, hasSectionExtra, keepsGroups, keepsSections, MOVED, lackingWords, listExtras, rightsMark, mayGiveRole, roleActor, roleOffered, roleUsesGroups, roleUsesSections, storeUserRole, type Extra } from './roles';
import { groupsOn, groupWord, listGroups } from './groups';
import { LEGACY_SECTION_KEYS, canonicalSectionKey } from './site';
import { retirements, sections } from './sections';
import { SECTIONS_SQL, loadActor } from './draft-access';

export type Status = 'invited' | 'active' | 'disabled';

export interface EditorRow {
  id: number;
  name: string;
  email: string;
  /** The role's id: one of the four built-in ones or a custom role (issues #177, #244), and its name. */
  role: string;
  roleName: string;
  /** Does the role reach only the person's sections? */
  usesSections: boolean;
  /** A section editor's sections (issue #178). */
  sections: string[];
  /** Kept assignments for sections a newer version added: they grant nothing here. */
  unknownSections: string[];
  /** Does the role reach the person's conferences or groups (issue #267)? And which they have. */
  usesGroups: boolean;
  groups: string[];
  status: Status;
  totp: boolean;
  passkeys: number;
  password: boolean;
  /** Permissions given or taken away for this person (issue #244), with their end dates. */
  extras: Extra[];
  recoveryCodes: number;
  lastSignIn: number | null;
  inviteExpiresAt: number | null;
  /** When a running pause ends (ms), else null (issue #246). */
  pausedUntil: number | null;
  /** The account was active at some point (it is only 'invited' again after a reset): revoking its invite disables it instead of deleting it. */
  everActive: boolean;
  /** Linked Google / Microsoft accounts (issue #11): provider, date and the address the editor linked; no tokens. */
  links: { provider: 'google' | 'microsoft'; createdAt: number; email: string }[];
}

/** What the People screen can be narrowed by (issue #245). Read by normalizePeopleFilter(): anything else is "all". */
export interface PeopleFilter { q: string; role: string; status: Status | ''; section: string; twoStep: 'on' | 'off' | '' }
export const PEOPLE_QUERY_MAX = 100;

/** Every value is whitelisted; `q` searches names only: an email address is never searched or put into a link (the box refuses one before it is sent). */
export function normalizePeopleFilter(raw: Partial<Record<keyof PeopleFilter, string | null>>): PeopleFilter {
  const q = String(raw.q ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, PEOPLE_QUERY_MAX);
  return {
    q: q.includes('@') ? '' : q,
    role: raw.role && getRole(raw.role) ? raw.role : '',
    status: raw.status === 'active' || raw.status === 'invited' || raw.status === 'disabled' ? raw.status : '',
    section: sections().some((s) => s.key === raw.section) ? raw.section! : '',
    twoStep: raw.twoStep === 'on' || raw.twoStep === 'off' ? raw.twoStep : '',
  };
}

const TWO_STEP_SQL = '(EXISTS (SELECT 1 FROM totp_credentials t2 WHERE t2.user_id = u.id AND t2.confirmed_at IS NOT NULL) OR EXISTS (SELECT 1 FROM passkeys p2 WHERE p2.user_id = u.id))';

export function listEditors(filter?: PeopleFilter): EditorRow[] {
  const where: string[] = [];
  const bound: string[] = [];
  const add = (sql: string, value?: string) => { where.push(sql); if (value !== undefined) bound.push(value); };
  if (filter?.q) add("lower(u.name) LIKE lower(?) ESCAPE '\\'", `%${filter.q.replace(/[\\%_]/g, '\\$&')}%`);
  if (filter?.role) add(`${roleIdSql('u')} = ?`, filter.role);
  if (filter?.status) add('u.status = ?', filter.status);
  if (filter?.section) add('EXISTS (SELECT 1 FROM user_sections s2 WHERE s2.user_id = u.id AND s2.section = ?)', filter.section);
  if (filter?.twoStep) add(filter.twoStep === 'on' ? TWO_STEP_SQL : `NOT ${TWO_STEP_SQL}`);
  const rows = getDb()
    .prepare(
      `SELECT u.id, u.name, u.email, u.status, ${SECTIONS_SQL}, ${roleIdSql('u')} AS role_id_now,
              (SELECT ro.name FROM roles ro WHERE ro.id = ${roleIdSql('u')}) AS role_name,
              EXISTS (SELECT 1 FROM totp_credentials t WHERE t.user_id = u.id AND t.confirmed_at IS NOT NULL) AS totp,
              (SELECT COUNT(*) FROM passkeys p WHERE p.user_id = u.id) AS passkeys,
              (SELECT COUNT(*) FROM recovery_codes r WHERE r.user_id = u.id AND r.used_at IS NULL) AS recovery,
              EXISTS (SELECT 1 FROM password_credentials pc WHERE pc.user_id = u.id) AS password,
              u.last_login_at AS last_sign_in, u.activated_at AS activated_at,
              CASE WHEN ${pausedSql('u')} THEN u.paused_until END AS paused_until,
              (SELECT MAX(i.expires_at) FROM invites i WHERE i.user_id = u.id AND i.used_at IS NULL AND i.expires_at > ?) AS invite_expires
         FROM users u${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY (u.status = 'disabled'), u.role, lower(u.name)`,
    )
    .all(Date.now(), ...bound) as { id: number; name: string; email: string; role_id_now: string; role_name: string | null; sections: string | null; status: Status; totp: number; passkeys: number; recovery: number; last_sign_in: number | null; activated_at: number | null; invite_expires: number | null; password: number; paused_until: number | null }[];
  const links = getDb().prepare('SELECT user_id, provider, email_at_link, created_at FROM oauth_accounts ORDER BY created_at').all() as { user_id: number; provider: 'google' | 'microsoft'; email_at_link: string; created_at: number }[];
  return rows.map((r) => ({
    links: links.filter((l) => l.user_id === r.id).map((l) => ({ provider: l.provider, createdAt: l.created_at, email: l.email_at_link })),
    id: r.id, name: r.name, email: r.email, role: r.role_id_now, roleName: r.role_name ?? 'Unknown role', usesSections: roleUsesSections(r.role_id_now) || hasSectionExtra(r.id), sections: sectionKeys(r.sections), unknownSections: unknownOf(r.sections ? r.sections.split(',') : []), usesGroups: roleUsesGroups(r.role_id_now) || hasGroupExtra(r.id), groups: storedGroups(r.id), status: r.status,
    totp: r.totp === 1, password: r.password === 1, extras: listExtras(r.id), passkeys: Number(r.passkeys), recoveryCodes: Number(r.recovery),
    lastSignIn: r.last_sign_in, inviteExpiresAt: r.invite_expires, everActive: r.activated_at !== null, pausedUntil: r.paused_until,
  }));
}

/** Replace any unused invites of a user with one new invite, for as long as the settings say (7 days unless changed). Returns the raw token (only its hash is stored). */
function replaceInvite(userId: number): string {
  const db = getDb();
  const token = randomBytes(32).toString('base64url');
  db.prepare('DELETE FROM invites WHERE user_id = ? AND used_at IS NULL').run(userId);
  db.prepare('INSERT INTO invites (token_hash, user_id, expires_at) VALUES (?, ?, ?)').run(createHash('sha256').update(token).digest('hex'), userId, Date.now() + inviteMs());
  return token;
}

export const inviteLink = (token: string) => `${siteUrl()}/admin/invite/${token}`;

export type InviteResult =
  | { ok: true; userId: number; link: string; emailed: boolean; emailError?: string; resent: boolean }
  | { ok: false; error: string; field?: InviteField };
/** Which field of the invite form an error belongs to. */
export type InviteField = 'name' | 'email' | 'role' | 'sections' | 'groups';

const EMAIL_RE = /^[^\s@<>"',;:]+@[^\s@<>"',;:]+\.[^\s@<>"',;:]+$/;

async function deliver(actorName: string, to: string, token: string): Promise<{ link: string; emailed: boolean; emailError?: string }> {
  const link = inviteLink(token);
  const res = await postEmail({ to, purpose: 'security', ...dressed('invite', buildInviteEmail(actorName, link, { days: securitySettings().inviteDays, password: methodAllowed('password') })) });
  return res.sent ? { link, emailed: true } : { link, emailed: false, emailError: res.reason };
}

/**
 * The sections posted for a role (issue #178): a role that works in chosen sections needs at least one, and every value must
 * be a section. A person with an extra of their own limited to their sections keeps and may change sections whatever their
 * role (issue #245); then none is allowed too. For anyone else they are not used. Keys only, in the order shown.
 */
export function checkSections(role: string, posted: readonly string[] = [], userId?: number): { ok: true; sections: string[] } | { ok: false; error: string } {
  const required = needsSections(role);
  if (!required && !(userId !== undefined && hasSectionExtra(userId))) return { ok: true, sections: [] };
  if (posted.some((k) => !sections().some((s) => s.key === canonicalSectionKey(k)))) return { ok: false, error: 'Choose sections from the list.' };
  const picked = sectionKeys(posted);
  return picked.length || !required ? { ok: true, sections: picked } : { ok: false, error: `Tick at least one section for a ${getRole(role)?.name ?? 'Section editor'}.` };
}

/** Section editor and any custom role that reaches only the person's sections. */
export const needsSections = (role: string): boolean => role === 'section' || (!!getRole(role) && roleUsesSections(role));

/**
 * The conferences or groups posted for a role (issue #267), the same way as sections. While the feature is off nothing is
 * shown, so what the person has stays.
 */
export function checkGroups(role: string, posted: readonly string[] = [], userId?: number): { ok: true; groups: string[] } | { ok: false; error: string } {
  const required = needsGroups(role);
  if (!required && !(userId !== undefined && hasGroupExtra(userId))) return { ok: true, groups: userId !== undefined && keepsGroups(userId) ? storedGroups(userId) : [] };
  if (!groupsOn()) return { ok: true, groups: userId !== undefined ? storedGroups(userId) : [] };
  // A retired one they already have is offered too, so saving never drops it unseen; it gives nothing, so it can't be the only one.
  const kept = userId === undefined ? [] : storedGroups(userId);
  const all = listGroups(), current = all.filter((g) => !g.retired || kept.includes(g.key)).map((g) => g.key);
  if (posted.some((k) => !current.includes(k))) return { ok: false, error: `Choose from the ${groupWord().toLowerCase()} list.` };
  const picked = current.filter((k) => posted.includes(k));
  return picked.some((k) => all.some((g) => g.key === k && !g.retired)) || !required ? { ok: true, groups: picked } : { ok: false, error: `Tick at least one ${groupWord().toLowerCase()} for a ${getRole(role)!.name}.` };
}

/** Any role that reaches only the person's conferences or groups. */
export const needsGroups = (role: string): boolean => !!getRole(role) && roleUsesGroups(role);

export const storedGroups = (userId: number): string[] => (getDb().prepare('SELECT group_key FROM user_groups WHERE user_id = ? ORDER BY group_key').all(userId) as { group_key: string }[]).map((r) => r.group_key);

/** Replace a user's groups. Call inside the transaction that sets the role. */
function writeGroups(userId: number, groups: readonly string[]): void {
  const db = getDb();
  db.prepare('DELETE FROM user_groups WHERE user_id = ?').run(userId);
  const ins = db.prepare('INSERT INTO user_groups (user_id, group_key) VALUES (?, ?)');
  for (const k of groups) ins.run(userId, k);
}

const roleIdOf = (userId: number): string => (getDb().prepare(`SELECT ${roleIdSql('u')} AS id FROM users u WHERE u.id = ?`).get(userId) as { id: string }).id;

const NOT_ALLOWED = 'You don’t have permission to do that.';
const NOT_HELD = 'You can only manage people, and give roles, that hold nothing you don’t hold yourself.';
const notHeld = (actorId: number, ...targets: (Parameters<typeof lackingWords>[1])[]) => NOT_HELD + lackingWords(loadActor(actorId), ...targets);
const roleAsActor = (role: string, picked: readonly string[] = [], groups: readonly string[] = []) => roleActor(role, getRole(role)?.grants ?? [], picked, groups);

/** Why this person may not manage that account, in words for the screen, or '' when they may (or it is their own). */
export function whyNotManage(actorId: number, targetId: number): string {
  if (actorId === targetId) return '';
  const actor = loadActor(actorId), target = loadActor(targetId);
  return !target || holdsAll(actor, target) ? '' : lackingWords(actor, target).trim();
}
/** Why this person may not manage that account, or null. `actorId` may be the target only for an administrator. */
function refusal(actorId: number, targetId: number | null): string | null {
  const actor = loadActor(actorId);
  if (!actor || !can(actor, 'people.manage')) return NOT_ALLOWED;
  if (targetId === null) return null;
  if (targetId === actorId) return actor.role === 'admin' ? null : 'You can’t change your own rights.';
  const target = loadActor(targetId);
  return !target || holdsAll(actor, target) ? null : notHeld(actorId, target);
}

/**
 * Asked after a change, inside its transaction: does the actor still hold everything that person now holds, with the role,
 * extras and sections they really have? (Administrators do, and only they change their own account here.)
 */
function holdsAfter(actorId: number, targetId: number): boolean {
  const target = loadActor(targetId);
  return actorId === targetId || !target || holdsAll(loadActor(actorId), target);
}

/**
 * Replace a user's sections. Call inside the transaction that sets the role. While the person stays a section editor, rows
 * for sections this version does not know are left alone (nobody can see or untick them here, and they grant nothing). A
 * change of role removes every row: taking someone's section rights away takes all of them.
 */
function writeSections(userId: number, sections: readonly string[], stays: boolean): void {
  const db = getDb();
  const mine = knownKeys();
  if (stays) db.prepare(`DELETE FROM user_sections WHERE user_id = ? AND section IN (${mine.map(() => '?').join(', ')})`).run(userId, ...mine);
  else db.prepare('DELETE FROM user_sections WHERE user_id = ?').run(userId);
  const ins = db.prepare('INSERT INTO user_sections (user_id, section) VALUES (?, ?)');
  for (const k of sections) ins.run(userId, k);
}

const roleIdOfOr = (userId: number): string | null => (userExists(userId) ? roleIdOf(userId) : null);
export const storedSections = (userId: number): string[] => sectionKeys((getDb().prepare('SELECT section FROM user_sections WHERE user_id = ?').all(userId) as { section: string }[]).map((r) => r.section));
/** Of stored or joined assignment keys, those this version has no section for. */
const knownKeys = (): string[] => [...sections().map((s) => s.key), ...retirements().keys(), ...Object.keys(LEGACY_SECTION_KEYS)];
const unknownOf = (keys: readonly string[]) => { const known = knownKeys(); return keys.filter((k) => !known.includes(k)).sort(); };
const storedUnknown = (userId: number): string[] => unknownOf((getDb().prepare('SELECT section FROM user_sections WHERE user_id = ?').all(userId) as { section: string }[]).map((r) => r.section));

/** Check invite fields without touching anything (the page calls this before asking for a fresh factor). */
export function checkInviteInput(input: { email: string; name: string; role: string; sections?: string[]; groups?: string[] }): { ok: true; email: string; name: string; role: string; sections: string[]; groups: string[] } | { ok: false; error: string; field: InviteField } {
  const email = input.email.trim().toLowerCase();
  const name = input.name.replace(/\s+/g, ' ').trim().slice(0, 200);
  if (!EMAIL_RE.test(email) || email.length > 254) return { ok: false, error: 'Enter a valid email address.', field: 'email' };
  if (!invitationAllowed(email)) return { ok: false, error: NOT_THIS_DOMAIN, field: 'email' };
  if (!name) return { ok: false, error: 'Enter the person’s name.', field: 'name' };
  if (!roleOffered(input.role)) return { ok: false, error: 'Choose a role.', field: 'role' };
  const picked = checkSections(input.role, input.sections);
  if (!picked.ok) return { ...picked, field: 'sections' };
  const groups = checkGroups(input.role, input.groups);
  if (!groups.ok) return { ...groups, field: 'groups' };
  return { ok: true, email, name, role: input.role, sections: picked.sections, groups: groups.groups };
}

export const userExists = (id: number): boolean => Number.isInteger(id) && id > 0 && getDb().prepare('SELECT 1 FROM users WHERE id = ?').get(id) !== undefined;

/** Create an invited user (or re-invite one still waiting) and send or hand back the link. */
export async function inviteEditor(actor: { id: number; name: string }, input: { email: string; name: string; role: string; sections?: string[]; groups?: string[] }, ip: string): Promise<InviteResult> {
  const checked = checkInviteInput(input);
  if (!checked.ok) return checked;
  const { email, name, role, sections, groups } = checked;
  const db = getDb();
  const now = Date.now();
  let userId = 0;
  let resent = false;
  let token = '';
  db.exec('BEGIN IMMEDIATE');
  try {
    const existing = db.prepare('SELECT id, status FROM users WHERE email = ?').get(email) as { id: number; status: Status } | undefined;
    const stop = (error: string, field: InviteField): InviteResult => {
      db.exec('ROLLBACK');
      return { ok: false, error, field };
    };
    const may = refusal(actor.id, null);
    if (may) return stop(may, 'role');
    if (existing && existing.status !== 'invited') return stop('That email already has an account.', 'email');
    if (!invitationAllowed(email)) return stop(NOT_THIS_DOMAIN, 'email');
    const refused = (existing ? refusal(actor.id, existing.id) : null) ?? (mayGiveRole(loadActor(actor.id), role, sections, groups) ? null : notHeld(actor.id, roleAsActor(role, sections, groups)));
    if (refused) return stop(refused, 'role');
    if (existing) {
      userId = existing.id;
      resent = true;
      db.prepare('UPDATE users SET name = ?, updated_at = ? WHERE id = ?').run(name, now, userId);
    } else {
      userId = allocateUserId(db); // ids are never reused, even after a revoked invite
      db.prepare("INSERT INTO users (id, email, name, role, access, status, created_at, updated_at) VALUES (?, ?, ?, 'editor', 'contributor', 'invited', ?, ?)").run(userId, email, name, now, now);
    }
    storeUserRole(userId, role);
    writeSections(userId, sections, false);
    writeGroups(userId, groups);
    if (!holdsAfter(actor.id, userId)) return stop(notHeld(actor.id, loadActor(userId)), 'role');
    token = replaceInvite(userId);
    db.exec('COMMIT');
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* already closed */ }
    throw err;
  }
  const sent = await deliver(actor.name, email, token);
  audit(resent ? 'admin.invite_resent' : 'admin.invite', { userId: actor.id, target: `user:${userId}`, ip, detail: { role, ...(sections.length ? { sections } : {}), ...(groups.length ? { groups } : {}), emailed: sent.emailed } });
  return { ok: true, userId, resent, ...sent };
}

/** New 7-day invite for a user who has not accepted yet; the old link stops working. */
export async function resendInvite(actor: { id: number; name: string }, targetId: number, ip: string): Promise<InviteResult> {
  const db = getDb();
  const u = db.prepare("SELECT email FROM users WHERE id = ? AND status = 'invited'").get(targetId) as { email: string } | undefined;
  if (!u) return { ok: false, error: 'That person has already accepted, or does not exist.' };
  const refused = refusal(actor.id, targetId);
  if (refused) return { ok: false, error: refused };
  if (!invitationAllowed(u.email)) return { ok: false, error: NOT_THIS_DOMAIN };
  const token = replaceInvite(targetId);
  const sent = await deliver(actor.name, u.email, token);
  audit('admin.invite_resent', { userId: actor.id, target: `user:${targetId}`, ip, detail: { role: roleIdOf(targetId), emailed: sent.emailed } });
  return { ok: true, userId: targetId, resent: true, ...sent };
}

export type ChangeResult = { ok: true; reinvite?: boolean; disabled?: boolean } | { ok: false; error: string; status: number };

/** Active, unpaused administrators other than this one. */
const otherActiveAdmins = (userId: number): number =>
  Number((getDb().prepare(`SELECT COUNT(*) AS n FROM users u WHERE u.role = 'admin' AND ${activeSql('u')} AND u.id <> ?`).get(userId) as { n: number }).n);

/**
 * Change a role, or disable/enable, in ONE transaction that also protects the last active admin:
 * the only active admin can be neither demoted nor disabled, whoever asks.
 */
function change(actor: { id: number }, targetId: number, ip: string, apply: (t: { role: string; roleId: string; status: Status }) => { roleId?: string; status?: Status; sections?: string[]; groups?: string[]; action: string; detail?: Record<string, unknown> } | { error: string; status?: number }): ChangeResult {
  const db = getDb();
  db.exec('BEGIN IMMEDIATE');
  try {
    const t = db.prepare(`SELECT u.role, u.status, ${roleIdSql('u')} AS roleId FROM users u WHERE u.id = ?`).get(targetId) as { role: string; roleId: string; status: Status } | undefined;
    const refused = refusal(actor.id, t ? targetId : null);
    if (refused) {
      db.exec('ROLLBACK');
      return { ok: false, error: refused, status: 403 };
    }
    if (!t) {
      db.exec('ROLLBACK');
      return { ok: false, error: 'That person was not found.', status: 404 };
    }
    const next = apply(t);
    if ('error' in next) {
      db.exec('ROLLBACK');
      return { ok: false, error: next.error, status: next.status ?? 400 };
    }
    const role = next.roleId ? (next.roleId === 'admin' ? 'admin' : 'editor') : t.role;
    const status = next.status ?? t.status;
    const losesAdmin = t.role === 'admin' && t.status === 'active' && !(role === 'admin' && status === 'active');
    if (losesAdmin) {
      if (otherActiveAdmins(targetId) === 0 || leavesNoAdminWhoCanSignIn(targetId)) {
        audit('admin.last_admin_refused', { userId: actor.id, target: `user:${targetId}`, ip, detail: { attempted: next.action } });
        db.exec('COMMIT'); // keep the audit entry
        return { ok: false, error: otherActiveAdmins(targetId) > 0 ? LAST_WAY_IN : 'You can’t do that: this is the last active administrator. Make someone else an administrator first.', status: 409 };
      }
    }
    // activated_at is never cleared and is set whenever an account becomes active, so Revoke invite can never delete someone who worked here.
    const now = Date.now();
    db.prepare("UPDATE users SET status = ?, updated_at = ?, activated_at = CASE WHEN ? = 'active' THEN COALESCE(activated_at, ?) ELSE activated_at END WHERE id = ?").run(status, now, status, now, targetId);
    const extra = keepsSections(targetId);
    const stays = (needsSections(t.roleId) || extra) && (needsSections(next.roleId ?? t.roleId) || extra);
    if (next.roleId) storeUserRole(targetId, next.roleId);
    if (next.sections) writeSections(targetId, next.sections, stays);
    if (next.groups) writeGroups(targetId, next.groups);
    if (!holdsAfter(actor.id, targetId)) {
      const error = notHeld(actor.id, loadActor(targetId));
      db.exec('ROLLBACK');
      return { ok: false, error, status: 403 };
    }
    if (status === 'disabled') db.prepare('DELETE FROM sessions WHERE user_id = ?').run(targetId); // signed out at once
    audit(next.action, { userId: actor.id, target: `user:${targetId}`, ip, detail: next.detail });
    db.exec('COMMIT');
    return { ok: true };
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* already closed */ }
    throw err;
  }
}

export function changeRole(actor: { id: number }, targetId: number, level: string, ip: string, posted: string[] = [], seen?: string, postedGroups: string[] = []): ChangeResult {
  if (!getRole(level) || (!roleOffered(level) && roleIdOfOr(targetId) !== level)) return { ok: false, error: 'Choose a role.', status: 400 };
  const picked = checkSections(level, posted, targetId);
  if (!picked.ok) return { ok: false, error: picked.error, status: 400 };
  const inGroups = checkGroups(level, postedGroups, targetId);
  if (!inGroups.ok) return { ok: false, error: inGroups.error, status: 400 };
  const groups = inGroups.groups;
  // Sections only an extra of a later release needs stay as they are.
  const sections = !needsSections(level) && !hasSectionExtra(targetId) && keepsSections(targetId) ? storedSections(targetId) : picked.sections;
  return change(actor, targetId, ip, (t) => {
    if (seen !== undefined && seen !== rightsMark(targetId)) return { error: MOVED, status: 409 };
    const from = t.roleId;
    const held = storedUnknown(targetId);
    if (from === level) {
      // Same role: for a section editor this changes their sections.
      const previous = storedSections(targetId), before = storedGroups(targetId);
      const sameSections = !(needsSections(level) || hasSectionExtra(targetId)) || previous.join() === sections.join();
      const sameGroups = before.join() === [...groups].sort().join();
      if (sameSections && sameGroups) return { error: 'That person already has that role.' };
      if (sameSections) return { groups, action: 'admin.groups_changed', detail: { groups, previous: before } };
      return { sections, groups, action: 'admin.sections_changed', detail: { sections, previous, ...(sameGroups ? {} : { groups }), ...(held.length ? { unknownKept: held } : {}) } };
    }
    return { roleId: level, sections, groups, action: 'admin.role_changed', detail: { from, to: level, ...(sections.length ? { sections } : {}), ...(groups.length ? { groups } : {}), ...(held.length ? { unknownRemoved: held } : {}) } };
  });
}

export function disableUser(actor: { id: number }, targetId: number, ip: string): ChangeResult {
  return change(actor, targetId, ip, (t) =>
    t.status !== 'active' ? { error: 'Only an active account can be disabled.' } : { status: 'disabled', action: 'admin.disabled' },
  );
}

export function enableUser(actor: { id: number }, targetId: number, ip: string): ChangeResult {
  return change(actor, targetId, ip, (t) => {
    if (t.status !== 'disabled') return { error: 'That account is not disabled.' };
    // A disabled editor with no first factor at all (no password, no linked Google/Microsoft account, no passkey) could never sign in, so
    // they come back as Invited and an administrator sends a new invite; everyone else is simply active again.
    const db = getDb();
    const hasFirstFactor = [
      'SELECT 1 FROM password_credentials WHERE user_id = ?',
      'SELECT 1 FROM oauth_accounts WHERE user_id = ?',
      'SELECT 1 FROM passkeys WHERE user_id = ?',
    ].some((sql) => !!db.prepare(sql).get(targetId));
    // With a sign-in method turned off, only a way in that works counts. A link that doesn't is removed, so the new invite can
    // be accepted with that provider later.
    const works = hasWayIn(targetId);
    const linksRemoved = works === false ? Number(db.prepare('DELETE FROM oauth_accounts WHERE user_id = ?').run(targetId).changes) : 0;
    return works ?? hasFirstFactor ? { status: 'active', action: 'admin.enabled' } : { status: 'invited', action: 'admin.enabled', detail: { reinvite: true, ...(linksRemoved ? { linksRemoved } : {}) } };
  });
}

const LAST_WAY_IN = 'You can’t do that: with the ways of signing in now turned on, this is the only administrator who can sign in. Turn another way on under Sign-in and security first.';

/** Remove TOTP, passkeys, recovery codes, pending challenges and sessions (same code as scripts/reset-2fa.mjs). */
export function resetUserTwoFactor(actor: { id: number }, targetId: number, ip: string): ChangeResult {
  if (actor.id === targetId) return { ok: false, error: 'Use My account to change your own two-step sign-in.', status: 400 };
  const db = getDb();
  db.exec('BEGIN IMMEDIATE');
  try {
    const t = db.prepare('SELECT id FROM users WHERE id = ?').get(targetId);
    const refused = refusal(actor.id, t ? targetId : null);
    if (refused) {
      db.exec('ROLLBACK');
      return { ok: false, error: refused, status: 403 };
    }
    if (!t) {
      db.exec('ROLLBACK');
      return { ok: false, error: 'That person was not found.', status: 404 };
    }
    if (leavesNoAdminWhoCanSignIn(targetId)) {
      db.exec('ROLLBACK');
      return { ok: false, error: LAST_WAY_IN, status: 409 };
    }
    const n = resetTwoFactor(db, targetId, methodAllowed('password'));
    audit('admin.reset_2fa', { userId: actor.id, target: `user:${targetId}`, ip, detail: n });
    db.exec('COMMIT');
    return { ok: true, reinvite: n.reinvite };
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* already closed */ }
    throw err;
  }
}

/** Remove one linked Google / Microsoft account from an editor and sign them out everywhere, in one transaction (an administrator's action; audited with the actor and the number of sessions, never an address). */
export function unlinkOauth(actor: { id: number }, targetId: number, provider: string, ip: string): ChangeResult {
  if (provider !== 'google' && provider !== 'microsoft') return { ok: false, error: 'Choose a provider.', status: 400 };
  const db = getDb();
  db.exec('BEGIN IMMEDIATE');
  try {
    const refused = refusal(actor.id, targetId);
    if (refused) {
      db.exec('ROLLBACK');
      return { ok: false, error: refused, status: 403 };
    }
    if (leavesNoAdminWhoCanSignIn(targetId, { link: provider })) {
      db.exec('ROLLBACK');
      return { ok: false, error: LAST_WAY_IN, status: 409 };
    }
    const gone = db.prepare('DELETE FROM oauth_accounts WHERE user_id = ? AND provider = ?').run(targetId, provider);
    if (Number(gone.changes) !== 1) {
      db.exec('ROLLBACK');
      return { ok: false, error: 'That linked account was not found.', status: 404 };
    }
    const out = db.prepare('DELETE FROM sessions WHERE user_id = ?').run(targetId);
    audit('auth.oauth_unlinked', { userId: actor.id, target: `user:${targetId}`, ip, detail: { provider, by: 'admin', sessionsRevoked: Number(out.changes) } });
    db.exec('COMMIT');
    return { ok: true };
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* already closed */ }
    throw err;
  }
}

/** How far ahead a pause may run. */
export const PAUSE_MAX_DAYS = 366;

/**
 * Pause an account until the end of `lastDay` (America/Chicago), end a pause (`lastDay` null), or sign the person out
 * everywhere ('signout'), in one transaction. Nothing has to run for a pause to end. Never your own account, and never the
 * last active administrator. `seenPause` is the running pause the page showed ('' = none): someone else's change is not undone.
 */
export function accountControl(actor: { id: number }, targetId: number, what: { pause: string | null } | 'signout', ip: string, seen?: string, seenPause?: string): ChangeResult {
  if (actor.id === targetId) return { ok: false, error: what === 'signout' ? 'Use My account to sign out your own devices.' : 'You can’t pause your own account.', status: 400 };
  const db = getDb();
  db.exec('BEGIN IMMEDIATE');
  try {
    const stop = (error: string, status: number): ChangeResult => {
      db.exec('ROLLBACK');
      return { ok: false, error, status };
    };
    const t = db.prepare(`SELECT u.role, u.status, ${pausedSql('u')} AS paused, u.paused_until AS until FROM users u WHERE u.id = ?`).get(targetId) as { role: string; status: Status; paused: number; until: number | null } | undefined;
    const refused = refusal(actor.id, t ? targetId : null);
    if (refused) return stop(refused, 403);
    if (!t) return stop('That person was not found.', 404);
    if (seen !== undefined && seen !== rightsMark(targetId)) return stop(MOVED, 409);
    if (what !== 'signout' && seenPause !== undefined && seenPause !== (t.paused ? String(t.until) : '')) return stop('Someone else changed this pause since you opened the page, or it has ended. Nothing was changed. Check it below, then try again.', 409);
    const out = () => Number(db.prepare('DELETE FROM sessions WHERE user_id = ?').run(targetId).changes);
    if (what === 'signout') {
      audit('admin.signed_out', { userId: actor.id, target: `user:${targetId}`, ip, detail: { sessions: out() } });
    } else if (what.pause === null) {
      if (!t.paused) return stop('That account is not paused.', 409);
      db.prepare('UPDATE users SET paused_until = NULL, updated_at = ? WHERE id = ?').run(Date.now(), targetId);
      audit('admin.pause_ended', { userId: actor.id, target: `user:${targetId}`, ip });
    } else {
      const day = what.pause;
      const today = chicagoDay(Date.now());
      if (!validDay(day) || day < today || day > addDays(today, PAUSE_MAX_DAYS)) return stop('Choose the last day of the pause: today or later, and within a year.', 400);
      if (t.status !== 'active') return stop('Only an active account can be paused.', 409);
      if (t.role === 'admin' && !t.paused && (otherActiveAdmins(targetId) === 0 || leavesNoAdminWhoCanSignIn(targetId))) return stop(otherActiveAdmins(targetId) > 0 ? LAST_WAY_IN : 'You can’t pause the last active administrator.', 409);
      db.prepare('UPDATE users SET paused_until = ?, updated_at = ? WHERE id = ?').run(dayStartMs(addDays(day, 1)), Date.now(), targetId);
      audit('admin.paused', { userId: actor.id, target: `user:${targetId}`, ip, detail: { lastDay: day, sessions: out() } });
    }
    db.exec('COMMIT');
    return { ok: true };
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* already closed */ }
    throw err;
  }
}

/**
 * Cancel an invite, in one transaction. A NEVER-activated account (`activated_at IS NULL`: an invite nobody accepted) has its invites and
 * user row deleted, so the address can be invited again, e.g. after a typo. An account that WAS active (it is `invited` again only because
 * "Reset two-step sign-in" put a password-less editor back to Invited) is never deleted: deleting it would null `updated_by`, `created_by`,
 * `published_by`, the draft revisions' and audit entries' user, and drop their layouts (and `updated_by IS NULL` lets the agent overwrite a
 * draft a person already touched). It has its invites removed and is set to `disabled` instead (audited with `disabled: true`).
 */
export function revokeInvite(actor: { id: number }, targetId: number, ip: string): ChangeResult {
  const db = getDb();
  db.exec('BEGIN IMMEDIATE');
  try {
    const t = db.prepare("SELECT activated_at FROM users WHERE id = ? AND status = 'invited'").get(targetId) as { activated_at: number | null } | undefined;
    const refused = refusal(actor.id, t ? targetId : null);
    if (refused) {
      db.exec('ROLLBACK');
      return { ok: false, error: refused, status: 403 };
    }
    if (!t) {
      db.exec('ROLLBACK');
      return { ok: false, error: 'That person has already accepted, or does not exist.', status: 400 };
    }
    const level = roleIdOf(targetId);
    db.prepare('DELETE FROM invites WHERE user_id = ?').run(targetId);
    const disable = t.activated_at !== null;
    if (disable) {
      db.prepare("UPDATE users SET status = 'disabled', updated_at = ? WHERE id = ? AND status = 'invited'").run(Date.now(), targetId);
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(targetId);
    } else {
      db.prepare("DELETE FROM users WHERE id = ? AND status = 'invited' AND activated_at IS NULL").run(targetId);
    }
    audit('admin.invite_revoked', { userId: actor.id, target: `user:${targetId}`, ip, detail: disable ? { role: level, disabled: true } : { role: level } });
    db.exec('COMMIT');
    return { ok: true, disabled: disable };
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* already closed */ }
    throw err;
  }
}
