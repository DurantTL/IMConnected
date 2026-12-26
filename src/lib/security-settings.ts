// The sign-in and security settings (issue #246): the only reader and writer of `security_settings`. One version-checked
// row; no row, or one that can't be read, means what the site did before: every method, 7 days, 12 hours idle, a fresh
// second step for 10 minutes, invitations for 7 days to any domain. Two-step sign-in is not a setting: it is always on.
// The rules are in security-rules.ts. Read on every dashboard request, so it stays one small query.
import { createHash } from 'node:crypto';
import { getDb } from './db';
import { audit } from './auth/audit';
import { pausedSql, activeSql } from './actor-sql';
import { passkeysEnabled } from './auth/passkeys';
import { providerConfig } from './auth/oauth';
import { loadActor } from './draft-access';
import { can, holdsAll } from './permissions';
import {
  CHOICES, CHOICE_KEYS, METHODS, acceptedMethods, domainAllows, hasFirstFactor, hasSecondFactor, parseDomains, readSecurity, usableMethods,
  type Factors, type Method, type Methods, type SecuritySettings,
} from './security-rules';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

interface Row { config: string; version: number; updated_by: number | null; updated_at: number }
const parse = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};
const storedRow = (): Row | undefined => getDb().prepare('SELECT config, version, updated_by, updated_at FROM security_settings WHERE id = 1').get() as Row | undefined;

export function securitySettings(): SecuritySettings {
  try {
    const row = storedRow();
    return readSecurity(row ? parse(row.config) : null);
  } catch {
    return readSecurity(null);
  }
}

export const lifetimeMs = (): number => securitySettings().lifetimeDays * DAY;
export const idleMs = (): number => securitySettings().idleHours * HOUR;
export const freshWindowMs = (): number => securitySettings().freshMinutes * 60 * 1000;
export const inviteMs = (): number => securitySettings().inviteDays * DAY;
export const invitationAllowed = (email: string): boolean => domainAllows(securitySettings().domains, email);
export const NOT_THIS_DOMAIN = 'Invitations can’t go to that email domain. An administrator sets the allowed domains under Sign-in and security.';

/** Which methods this server is set up for, whatever the settings say. */
export const configuredMethods = (): Methods => ({ password: true, passkey: passkeysEnabled(), google: !!providerConfig('google'), microsoft: !!providerConfig('microsoft') });
const restricted = (methods: Methods): boolean => METHODS.some((m) => !methods[m]);
/** What is accepted now: the settings, with the password as the way back in when no active administrator could sign in. */
function acceptedNow(methods: Methods, list?: Person[]): Methods {
  return restricted(methods) ? acceptedMethods(methods, configuredMethods(), adminsWhoCanSignIn(list ?? people(), methods) > 0) : methods;
}
/** May this method be used to sign in (or be added) now? */
export const methodAllowed = (method: Method): boolean => acceptedNow(securitySettings().methods)[method];
/** Turned on and set up. */
export const methodWorks = (method: Method): boolean => methodAllowed(method) && configuredMethods()[method];
/** Is this method turned on in the settings, whatever is accepted for the moment? For judging what someone keeps. */
export const methodTurnedOn = (method: Method): boolean => securitySettings().methods[method];

interface Person extends Factors { id: number; name: string; admin: boolean; status: string; paused: boolean }
function people(): Person[] {
  const db = getDb();
  const rows = db.prepare(
    `SELECT u.id, u.name, u.role, u.status, ${pausedSql('u')} AS paused,
            EXISTS (SELECT 1 FROM password_credentials p WHERE p.user_id = u.id) AS password,
            (SELECT COUNT(*) FROM passkeys k WHERE k.user_id = u.id) AS passkeys,
            EXISTS (SELECT 1 FROM totp_credentials t WHERE t.user_id = u.id AND t.confirmed_at IS NOT NULL) AS totp,
            (SELECT group_concat(o.provider) FROM oauth_accounts o WHERE o.user_id = u.id) AS links
       FROM users u ORDER BY lower(u.name), u.id`,
  ).all() as { id: number; name: string; role: string; status: string; paused: number; password: number; passkeys: number; totp: number; links: string | null }[];
  return rows.map((r) => ({ id: r.id, name: r.name, admin: r.role === 'admin', status: r.status, paused: r.paused === 1, password: r.password === 1, passkeys: Number(r.passkeys), totp: r.totp === 1, links: r.links ? r.links.split(',') : [] }));
}

/** Active, unpaused administrators with a working first factor and a second one under these methods. */
function adminsWhoCanSignIn(list: Person[], methods: Methods): number {
  const configured = configuredMethods();
  const usable = usableMethods(methods, configured);
  return list.filter((p) => p.admin && p.status === 'active' && !p.paused && hasFirstFactor(p, usable) && hasSecondFactor(p, configured.passkey)).length;
}

/** What a change takes from one account. */
export type Loss = { passkey: 1 } | { link: 'google' | 'microsoft' } | 'everything';
const without = (p: Person, loss: Loss): Person[] =>
  loss === 'everything' ? [] : 'passkey' in loss ? [{ ...p, passkeys: Math.max(0, p.passkeys - 1) }] : [{ ...p, links: p.links.filter((l) => l !== loss.link) }];

/**
 * With a method turned off: would this change to `userId` (by default losing the account as an administrator) take away the
 * last administrator who can sign in? Call inside the transaction, before the change.
 */
export function leavesNoAdminWhoCanSignIn(userId: number, loss: Loss = 'everything'): boolean {
  const { methods } = securitySettings();
  if (!restricted(methods)) return false;
  const list = people();
  const accepted = acceptedNow(methods, list);
  return adminsWhoCanSignIn(list, accepted) > 0 && adminsWhoCanSignIn(list.flatMap((p) => (p.id === userId ? without(p, loss) : [p])), accepted) === 0;
}

/**
 * With a method turned off: does this take away the account's last way of signing in that works? Judged by the settings
 * themselves: a password accepted only while no administrator can sign in is not a way in that lasts.
 */
export function losesLastWayIn(userId: number, loss: Loss): boolean {
  const { methods } = securitySettings();
  if (!restricted(methods)) return false;
  const usable = usableMethods(methods, configuredMethods());
  const p = people().find((x) => x.id === userId);
  return !!p && hasFirstFactor(p, usable) && !without(p, loss).some((x) => hasFirstFactor(x, usable));
}

/** With a method turned off: has this account a way of signing in that works? null when every method is on (nothing to judge). */
export function hasWayIn(userId: number): boolean | null {
  const { methods } = securitySettings();
  if (!restricted(methods)) return null;
  const list = people();
  const p = list.find((x) => x.id === userId);
  return !!p && hasFirstFactor(p, usableMethods(acceptedNow(methods, list), configuredMethods()));
}

/** Accounts that have a first factor today and would have none with these methods (not disabled ones). */
function lockedOut(list: Person[], before: Methods, after: Methods): Person[] {
  const configured = configuredMethods();
  const was = usableMethods(acceptedNow(before, list), configured);
  const will = usableMethods(after, configured);
  return list.filter((p) => p.status === 'active' && hasFirstFactor(p, was) && !hasFirstFactor(p, will));
}

export interface LockoutList { names: string[]; others: number; mark: string }
/** Who a change would leave with no way in: names only of those the actor may manage, the rest counted. */
function lockoutList(actorId: number, list: Person[]): LockoutList {
  const actor = loadActor(actorId);
  const manages = !!actor && can(actor, 'people.manage');
  const names: string[] = [];
  for (const p of list) {
    const target = loadActor(p.id);
    if (manages && target && (p.id === actorId || holdsAll(actor, target))) names.push(p.name);
  }
  return { names, others: list.length - names.length, mark: createHash('sha256').update(list.map((p) => p.id).join()).digest('base64url').slice(0, 22) };
}

export function settingsView() {
  const row = storedRow();
  const who = row?.updated_by ? (getDb().prepare('SELECT name FROM users WHERE id = ?').get(row.updated_by) as { name: string } | undefined)?.name : undefined;
  return { settings: readSecurity(row ? parse(row.config) : null), version: row?.version ?? 0, changedBy: who ?? null, changedAt: row?.updated_at ?? null };
}

/** The posted form as settings, strictly: anything that is not one of the choices is refused, never replaced. */
export function parseSecurityForm(form: FormData): { ok: true; settings: SecuritySettings } | { ok: false; error: string } {
  const text = (name: string) => { const v = form.get(name); return typeof v === 'string' ? v : ''; };
  const methods = Object.fromEntries(METHODS.map((m) => [m, text(`method_${m}`) === '1'])) as Methods;
  if (!METHODS.some((m) => methods[m])) return { ok: false, error: 'Leave at least one way of signing in turned on. Nothing was saved.' };
  const numbers = {} as Record<(typeof CHOICE_KEYS)[number], number>;
  for (const k of CHOICE_KEYS) {
    const n = Number(text(k));
    if (!(CHOICES[k].options as readonly number[]).includes(n)) return { ok: false, error: 'Choose each time from the list. Nothing was saved.' };
    numbers[k] = n;
  }
  const domains = parseDomains(text('domains'));
  if (!domains.ok) return domains;
  return { ok: true, settings: { methods, ...numbers, domains: domains.domains } };
}

export type SaveResult =
  | { ok: true; changed: boolean }
  | { ok: false; status: number; error: string; lockout?: LockoutList };

const MOVED_SETTINGS = 'Someone else changed these settings since you opened the page. Nothing was saved. Check them below, then try again.';

/**
 * Every rule of a save, on the stored data. `write: false` only asks (before the fresh second step is spent); `write: true`
 * runs inside the transaction. `confirmed` is the mark of the lock-out list the person agreed to.
 */
function check(actorId: number, next: SecuritySettings, expected: number, confirmed: string): { ok: true; fields: string[] } | Extract<SaveResult, { ok: false }> {
  const actor = loadActor(actorId);
  if (!actor || !can(actor, 'security.manage')) return { ok: false, status: 403, error: 'Administrators only.' };
  const row = storedRow();
  if ((row?.version ?? 0) !== expected) return { ok: false, status: 409, error: MOVED_SETTINGS };
  const before = readSecurity(row ? parse(row.config) : null);
  const fields = [
    ...(METHODS.some((m) => before.methods[m] !== next.methods[m]) ? ['methods'] : []),
    ...CHOICE_KEYS.filter((k) => before[k] !== next[k]),
    ...(before.domains.join() !== next.domains.join() ? ['domains'] : []),
  ];
  if (fields.includes('methods')) {
    const list = people();
    if (adminsWhoCanSignIn(list, next.methods) === 0) {
      return { ok: false, status: 409, error: 'Nothing was saved: no active administrator would have both a way to sign in and a second step. Set one of those methods up for an administrator first.' };
    }
    const out = lockedOut(list, before.methods, next.methods);
    if (out.length) {
      const lockout = lockoutList(actorId, out);
      if (lockout.mark !== confirmed) return { ok: false, status: 409, error: 'Check who would have no way to sign in, then tick the box and save again. Nothing was saved.', lockout };
    }
  }
  return { ok: true, fields };
}

export const checkSecuritySave = (actorId: number, next: SecuritySettings, expected: number, confirmed: string): SaveResult => {
  const r = check(actorId, next, expected, confirmed);
  return r.ok ? { ok: true, changed: r.fields.length > 0 } : r;
};

export function saveSecurity(actorId: number, next: SecuritySettings, expected: number, confirmed: string, ip: string): SaveResult {
  const db = getDb();
  db.exec('BEGIN IMMEDIATE');
  try {
    const r = check(actorId, next, expected, confirmed);
    if (!r.ok || !r.fields.length) {
      db.exec('ROLLBACK');
      return r.ok ? { ok: true, changed: false } : r;
    }
    // Fields a later release stored stay.
    const row = storedRow();
    const old = row ? parse(row.config) : null;
    const kept = (old && typeof old === 'object' && !Array.isArray(old) ? old : {}) as Record<string, unknown>;
    const keptMethods = kept.methods && typeof kept.methods === 'object' && !Array.isArray(kept.methods) ? kept.methods : {};
    const config = { ...kept, ...next, methods: { ...keptMethods, ...next.methods } };
    // Sessions that had already ended under the old times go now, so a longer time never brings one back.
    const was = readSecurity(old);
    const now = Date.now();
    db.prepare('DELETE FROM sessions WHERE expires_at <= ? OR created_at + ? <= ? OR last_seen_at + ? <= ?').run(now, was.lifetimeDays * DAY, now, was.idleHours * HOUR, now);
    // A first step begun with a method that may now be off can't be finished: those people start again.
    if (r.fields.includes('methods')) db.prepare('DELETE FROM sessions WHERE mfa_passed = 0').run();
    db.prepare('INSERT INTO security_settings (id, config, version, updated_by, updated_at) VALUES (1, ?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET config = excluded.config, version = excluded.version, updated_by = excluded.updated_by, updated_at = excluded.updated_at')
      .run(JSON.stringify(config), expected + 1, actorId, now);
    audit('security.update', { userId: actorId, ip, detail: { fields: r.fields, version: expected + 1 } });
    db.exec('COMMIT');
    return { ok: true, changed: true };
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* already closed */ }
    throw err;
  }
}

/** Sign everyone out; `keep` is the actor's own session when they stay signed in. */
export function signOutEveryone(actorId: number, keep: string | null, ip: string): { ok: true; sessions: number } | { ok: false; status: number; error: string } {
  const db = getDb();
  db.exec('BEGIN IMMEDIATE');
  try {
    const actor = loadActor(actorId);
    if (!actor || !can(actor, 'security.manage')) {
      db.exec('ROLLBACK');
      return { ok: false, status: 403, error: 'Administrators only.' };
    }
    const n = Number((keep ? db.prepare('DELETE FROM sessions WHERE id <> ?').run(keep) : db.prepare('DELETE FROM sessions').run()).changes);
    audit('admin.signed_out_everyone', { userId: actorId, ip, detail: { sessions: n, keptOwn: !!keep } });
    db.exec('COMMIT');
    return { ok: true, sessions: n };
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* already closed */ }
    throw err;
  }
}

