// What the organization chose about its emails (issue #249): which kinds send at all, which roles may get each, and the
// opening and closing words. One version-checked row, saved strictly and read leniently: no row, or one that can't be
// read, means everything as it was before. These choices only ever narrow who gets a message; permissions.ts still
// decides who may. Only this module reads or writes notice_settings.
import { getDb } from './db';
import { audit } from './auth/audit';
import { mailDb } from './mail/settings';
import { organization } from './organization';
import { NOTICES, NOTICE_KEYS, isNoticeKind, type NoticeKind } from './notice-kinds';

export interface KindSettings { off: boolean; excluded: string[]; open: string; close: string }
export type NoticeSettings = Record<NoticeKind, KindSettings>;

export const WORDS_MAX = 600;
export const PLACEHOLDERS: Record<string, { about: string; value: () => string }> = {
  '{site}': { about: 'the name of the site', value: () => organization().name },
  '{contact}': { about: 'the site’s contact address', value: () => organization().contactEmail },
};

export type Words = { ok: true; value: string } | { ok: false; error: string };

/** Opening or closing words: plain text, refused (never cut or changed) when too long or when they hold a link. */
export function checkWords(raw: string): Words {
  const value = String(raw).toWellFormed().replace(/\r\n?/g, '\n').trim();
  if ([...value].length > WORDS_MAX) return { ok: false, error: `Keep it to ${WORDS_MAX} characters or fewer. It is ${[...value].length}.` };
  if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value.replace(/[\n\u200C\u200D]/g, ''))) return { ok: false, error: 'Use plain text: it holds an invisible or control character.' };
  // Seen the way an email program might read it: wide letters and other kinds of dot made ordinary, joiners gone.
  let seen = value.normalize('NFKC').replace(/[\u3002\uFF61]/g, '.').replace(/\p{Default_Ignorable_Code_Point}/gu, '');
  // What a placeholder becomes must stand alone: "{site}.org" would make a web address out of the site's name.
  if (/[\p{L}\p{M}\p{N}@._%+/:{}-]\{(?:site|contact)\}|\{(?:site|contact)\}(?:[\p{L}\p{M}\p{N}@_/{}-]|[.:][\p{L}\p{N}/])/u.test(seen)) {
    return { ok: false, error: 'Put a space before and after a placeholder (a comma or a full stop may follow it).' };
  }
  for (const token of Object.keys(PLACEHOLDERS)) seen = seen.replaceAll(token, 'x');
  if (/[{}]/.test(seen)) return { ok: false, error: `The only placeholders are ${Object.keys(PLACEHOLDERS).join(' and ')}.` };
  if (/\b[a-z][a-z0-9+.-]*:(?=\S)|\bwww\.|@|[\p{L}\p{M}\p{N}]\.\p{L}[\p{L}\p{M}]|\d{1,3}(?:\.\d{1,3}){3}/iu.test(seen)) {
    return { ok: false, error: 'Links, web addresses and email addresses can’t be used here. (Check for a missing space after a full stop.)' };
  }
  return { ok: true, value };
}

const object = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const lenientWords = (v: unknown): string => {
  const w = typeof v === 'string' ? checkWords(v) : null;
  return w?.ok ? w.value : '';
};

export function readNoticeSettings(raw: unknown): NoticeSettings {
  const kinds = object(object(raw).kinds);
  return Object.fromEntries(NOTICE_KEYS.map((key) => {
    const k = object(Object.hasOwn(kinds, key) ? kinds[key] : null);
    const info = NOTICES[key];
    return [key, {
      off: info.orgCanStop && k.off === true,
      excluded: info.byRole && Array.isArray(k.excluded) ? k.excluded.filter((r): r is string => typeof r === 'string') : [],
      open: lenientWords(k.open),
      close: lenientWords(k.close),
    }];
  })) as NoticeSettings;
}

interface Row { config: string; version: number; updated_by: number | null; updated_at: number }
const parse = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};
const storedRow = (): Row | undefined => getDb().prepare('SELECT config, version, updated_by, updated_at FROM notice_settings WHERE id = 1').get() as Row | undefined;

export function noticeSettings(): NoticeSettings {
  try {
    const row = mailDb() && storedRow();
    return readNoticeSettings(row ? parse(row.config) : null);
  } catch {
    return readNoticeSettings(null);
  }
}

/** May a person with this role get this kind, as far as the organization's choices go? */
export const orgAllows = (kind: NoticeKind, roleId: string | null | undefined, settings = noticeSettings()): boolean =>
  !settings[kind].off && !settings[kind].excluded.includes(roleId ?? '');

export function noticeView() {
  const row = storedRow();
  const who = row?.updated_by ? (getDb().prepare('SELECT name FROM users WHERE id = ?').get(row.updated_by) as { name: string } | undefined)?.name : undefined;
  return { settings: readNoticeSettings(row ? parse(row.config) : null), version: row?.version ?? 0, changedBy: row ? who || 'Someone who no longer has an account' : null, changedAt: row?.updated_at ?? null };
}

/** For comparing: a list of roles is the same whatever its order. */
const canonical = (v: unknown): string => JSON.stringify(Array.isArray(v) ? [...v].sort() : v);

export interface Change { kind: NoticeKind; set: Partial<KindSettings> }
export type NoticeSave = 'saved' | 'unchanged' | 'conflict';

/** Store the changes, version-checked, with an audit entry naming the fields only. What a newer release saved is kept. */
export function saveNotices(changes: Change[], expected: number, userId: number, ip: string): NoticeSave {
  const db = getDb();
  db.exec('BEGIN IMMEDIATE');
  try {
    const row = storedRow();
    let out: NoticeSave = 'conflict';
    if ((row?.version ?? 0) === expected) {
      const raw = object(row ? parse(row.config) : null);
      const kinds: Record<string, unknown> = { ...object(raw.kinds) };
      const before = readNoticeSettings(raw);
      const fields: string[] = [];
      for (const { kind, set } of changes) {
        if (!isNoticeKind(kind)) continue;
        const next = { ...object(kinds[kind]), ...set };
        for (const f of Object.keys(set) as (keyof KindSettings)[]) if (canonical(before[kind][f]) !== canonical(set[f])) fields.push(`${kind}.${f}`);
        kinds[kind] = next;
      }
      out = fields.length ? 'saved' : 'unchanged';
      if (fields.length) {
        db.prepare(
          `INSERT INTO notice_settings (id, config, version, updated_by, updated_at) VALUES (1, ?, ?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET config = excluded.config, version = excluded.version, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
        ).run(JSON.stringify({ ...raw, kinds }), expected + 1, userId, Date.now());
        audit('notices.update', { userId, target: 'notices', detail: { fields }, ip });
      }
    }
    db.exec('COMMIT');
    return out;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

const esc = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const filled = (v: string) => v.replace(/\{(?:site|contact)\}/g, (t) => PLACEHOLDERS[t].value());

export interface Message { subject: string; text: string; html: string }

/**
 * The message with the organization's opening and closing words around it. The message's own instructions and link are
 * never touched. With no words the very same message comes back.
 */
export function withWords<T extends Message>(mail: T, words: { open: string; close: string }): T {
  const open = filled(words.open), close = filled(words.close);
  if (!open && !close) return mail;
  const paragraph = (v: string) => `<p style="overflow-wrap:anywhere">${esc(v).replace(/\n/g, '<br>')}</p>`;
  let html = mail.html;
  // At the start and the end of the body. Text in the body is escaped, so neither tag can be part of it.
  const start = html.indexOf('>', html.indexOf('<body')) + 1;
  if (open) html = `${html.slice(0, start)}\n${paragraph(open)}${html.slice(start)}`;
  const end = html.lastIndexOf('</body>');
  if (close) html = `${html.slice(0, end)}${paragraph(close)}\n${html.slice(end)}`;
  return { ...mail, text: [...(open ? [open, ''] : []), mail.text, ...(close ? ['', close] : [])].join('\n'), html };
}

/** This kind's message as the organization wants it worded. */
export const dressed = <T extends Message>(kind: NoticeKind, mail: T): T => withWords(mail, noticeSettings()[kind]);
