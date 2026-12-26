// The email settings (issue #248): which service, a backup, who the message is from per purpose, and an hourly limit.
// One version-checked row. No row, or one that can't be read, means the defaults: Resend with the sender from Connections,
// which is what the site did before. The server's EMAIL_FROM and EMAIL_REPLY_TO always win.
import fs from 'node:fs';
import path from 'node:path';
import { getDb } from '../db';
import { dataDir } from '../db/db-core.mjs';
import { audit } from '../auth/audit';
import { organization } from '../organization';
import { SENDER_ADDRESS, SENDER_NAME, serviceValue } from '../service-secrets';
import { adapter, adapters } from './adapters';
import type { Env, Purpose } from './types';

export const SENDER_GROUPS = ['general', 'security', 'editorial', 'people'] as const;
export type SenderGroup = (typeof SENDER_GROUPS)[number];
export interface SenderFields { name: string; address: string; replyTo: string }
export interface EmailSettings {
  service: string;
  /** '' for none. */
  backup: string;
  /** Messages an hour; null for no limit. */
  hourlyLimit: number | null;
  senders: Record<SenderGroup, SenderFields>;
}
export const LIMIT_MAX = 10_000;

// Built when used: the sender pattern comes from a module that may still be loading (see adapters.ts).
const whole = (pattern: string, v: string) => new RegExp(`^${pattern}$`, 'u').test(v);
const INVISIBLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const fieldOk: Record<keyof SenderFields, (v: string) => boolean> = {
  name: (v) => v.length <= 100 && !INVISIBLE.test(v) && whole(SENDER_NAME, v),
  address: (v) => v.length <= 200 && !INVISIBLE.test(v) && whole(SENDER_ADDRESS, v),
  replyTo: (v) => v.length <= 200 && !INVISIBLE.test(v) && whole(SENDER_ADDRESS, v),
};

const object = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** Read leniently: each bad part falls back on its own. */
export function readSettings(raw: unknown): EmailSettings {
  const c = object(raw);
  const service = typeof c.service === 'string' && adapter(c.service) ? c.service : adapters()[0].id;
  const backup = typeof c.backup === 'string' && adapter(c.backup) && c.backup !== service ? c.backup : '';
  const limit = c.hourlyLimit;
  const senders = {} as EmailSettings['senders'];
  for (const g of SENDER_GROUPS) {
    const s = object(object(c.senders)[g]);
    const get = (f: keyof SenderFields) => (typeof s[f] === 'string' && fieldOk[f](s[f] as string) ? (s[f] as string) : '');
    senders[g] = { name: get('name'), address: get('address'), replyTo: get('replyTo') };
  }
  return { service, backup, hourlyLimit: Number.isInteger(limit) && (limit as number) >= 1 && (limit as number) <= LIMIT_MAX ? (limit as number) : null, senders };
}

/** The database, only if there is one: looking for settings never creates it. */
export function mailDb(): ReturnType<typeof getDb> | null {
  return fs.existsSync(path.join(dataDir(), 'imconnected.db')) ? getDb() : null;
}

interface Row { config: string; version: number; updated_by: number | null; updated_at: number }
const parse = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};
const storedRow = (): Row | undefined => getDb().prepare('SELECT config, version, updated_by, updated_at FROM email_settings WHERE id = 1').get() as Row | undefined;

export function loadSettings(): EmailSettings {
  try {
    const row = mailDb() && storedRow();
    return readSettings(row ? parse(row.config) : null);
  } catch {
    return readSettings(null);
  }
}

export function settingsView() {
  const row = storedRow();
  const who = row?.updated_by ? (getDb().prepare('SELECT name FROM users WHERE id = ?').get(row.updated_by) as { name: string } | undefined)?.name : undefined;
  return { settings: readSettings(row ? parse(row.config) : null), version: row?.version ?? 0, changedBy: row ? who || 'Someone who no longer has an account' : null, changedAt: row?.updated_at ?? null };
}

/** "Name <address>" taken apart. */
function split(from: string | undefined): { name: string; address: string } {
  const m = /^(.*?)\s*<([^<>]+)>$/.exec(from ?? '');
  return m ? { name: m[1], address: m[2] } : { name: '', address: from ?? '' };
}

/**
 * Who a message is from. The server's EMAIL_FROM and EMAIL_REPLY_TO win. Otherwise each field is the purpose's, else the
 * general sender's, else the sender saved for Resend in Connections, else (address only) the mailbox of the service that
 * sends. null when there is no address.
 */
export function senderFor(purpose: Purpose, env: Env, settings: EmailSettings, mailbox?: string): { from: string; replyTo: string } | null {
  const own = purpose === 'test' ? settings.senders.general : settings.senders[purpose];
  const general = settings.senders.general;
  const saved = serviceValue('resend', 'from', env);
  let from = saved;
  // With nothing set here the saved text is used exactly as it is.
  if (!env.EMAIL_FROM && (own.name || own.address || general.name || general.address)) {
    const base = split(saved);
    const name = own.name || general.name || base.name;
    const address = own.address || general.address || base.address || mailbox;
    from = address ? (name ? `${name} <${address}>` : address) : undefined;
  }
  from ||= mailbox;
  if (!from) return null;
  const replyTo = env.EMAIL_REPLY_TO || own.replyTo || general.replyTo || serviceValue('resend', 'reply_to', env) || organization().contactEmail;
  return { from, replyTo };
}

const WHO: Record<SenderGroup, string> = { general: 'General sender', security: 'Invitations and security', editorial: 'Editorial notices', people: 'People who sent stories' };
const FIELD: Record<keyof SenderFields, string> = { name: 'name', address: 'address', replyTo: 'reply-to' };
const RULE: Record<keyof SenderFields, string> = {
  name: 'A name can’t contain commas, colons, semicolons, quotes, brackets, @ or backslashes.',
  address: 'Enter one address, name@example.org.',
  replyTo: 'Enter one address, name@example.org.',
};

export type Planned = { ok: true; settings: EmailSettings; changed: string[] } | { ok: false; error: string };

/** What a posted form would change. A field that is absent is left alone; an empty one is cleared. Writes nothing. */
export function planSettings(before: EmailSettings, input: Record<string, string>): Planned {
  const next = structuredClone(before);
  const has = (k: string) => Object.prototype.hasOwnProperty.call(input, k);
  if (has('service')) {
    if (!adapter(input.service)) return { ok: false, error: 'Choose a service from the list.' };
    next.service = input.service;
  }
  if (has('backup')) {
    if (input.backup && !adapter(input.backup)) return { ok: false, error: 'Choose a backup service from the list.' };
    next.backup = input.backup;
  }
  if (next.backup === next.service) return { ok: false, error: 'The backup service has to be a different one.' };
  if (has('hourlyLimit')) {
    const t = input.hourlyLimit.trim();
    if (t && (!/^\d{1,5}$/.test(t) || Number(t) < 1 || Number(t) > LIMIT_MAX)) return { ok: false, error: `The hourly limit is a number from 1 to ${LIMIT_MAX}, or empty for none.` };
    next.hourlyLimit = t ? Number(t) : null;
  }
  for (const g of SENDER_GROUPS) {
    for (const f of ['name', 'address', 'replyTo'] as const) {
      const key = `${g}.${f}`;
      if (!has(key)) continue;
      const v = input[key].trim();
      if (v && !fieldOk[f](v)) return { ok: false, error: `${WHO[g]}, ${FIELD[f]}: ${RULE[f]}` };
      next.senders[g][f] = v;
    }
  }
  const changed: string[] = (['service', 'backup', 'hourlyLimit'] as const).filter((k) => next[k] !== before[k]);
  for (const g of SENDER_GROUPS) for (const f of ['name', 'address', 'replyTo'] as const) if (next.senders[g][f] !== before.senders[g][f]) changed.push(`${g}.${f}`);
  return { ok: true, settings: next, changed };
}

export type SaveResult = { result: 'saved' | 'unchanged' | 'conflict' } | { result: 'invalid'; error: string };

/** Save a posted form, version-checked, with its audit entry (field names only). */
export function saveSettings(input: Record<string, string>, expected: number, userId: number, ip: string): SaveResult {
  const db = getDb();
  db.exec('BEGIN IMMEDIATE');
  try {
    const row = storedRow();
    let out: SaveResult;
    if ((row?.version ?? 0) !== expected) out = { result: 'conflict' };
    else {
      const raw = object(row ? parse(row.config) : null);
      const planned = planSettings(readSettings(raw), input);
      if (!planned.ok) out = { result: 'invalid', error: planned.error };
      else if (!planned.changed.length) out = { result: 'unchanged' };
      else {
        // What a newer release saved is kept.
        const config = { ...raw, ...planned.settings, senders: { ...object(raw.senders), ...planned.settings.senders } };
        db.prepare(
          `INSERT INTO email_settings (id, config, version, updated_by, updated_at) VALUES (1, ?, ?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET config = excluded.config, version = excluded.version, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
        ).run(JSON.stringify(config), expected + 1, userId, Date.now());
        audit('email.update', { userId, target: 'email', detail: { fields: planned.changed }, ip });
        out = { result: 'saved' };
      }
    }
    db.exec('COMMIT');
    return out;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
