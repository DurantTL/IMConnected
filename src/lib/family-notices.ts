// Family notices (issue #270, migration 082): the one writer of family_notices, family_notice_contacts and
// family_settings, and the reads the public pages, the dashboard and the magazine text use. Rules are in
// family-rules.ts; who may do what is permissions.ts's answer and is checked by the routes and pages that call here.
// Every write asks permissions.ts again inside its transaction.
// Contact details live in their own table and are read by contactsOf() alone. Audit entries carry ids and field names,
// never names, words or contacts. Photos are files named by their SHA-256 in DATA_DIR/uploads/family/<id>/: in the
// nightly backup, never under media/, so only the guarded routes can send them.
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { getDb } from './db';
import { tx, uploadsRoot } from './drafts';
import { audit } from './auth/audit';
import { invalidateStories } from './public-cache';
import { featureOn } from './features';
import { addressFree } from './sections';
import { publishingRules } from './publishing';
import { needsAnotherPerson } from './publishing-rules';
import { loadActor } from './draft-access';
import { can } from './permissions';
import { mustClean } from './photo-clean.mjs';
import { validIssueMonth } from './magazine';
import { chicagoDay } from './work-sql';
import { markScrub, scrubWithRetry } from './db-scrub';
import {
  DEFAULT_SETTINGS, KEEP, KINDS, PER_PAGE, belowMinimum, isKind, readSettings,
  type Clean, type Kind, type Sender, type Settings,
} from './family-rules';

export const FAMILY_SLUG = 'family-notices';
export const familyOn = (): boolean => featureOn('familynotices');
/** Are there public pages at all? A section added earlier with this address keeps it, retired too. */
export const familyPagesOn = (): boolean => familyOn() && addressFree(FAMILY_SLUG);

const DAY_MS = 24 * 60 * 60 * 1000;
export type Status = 'new' | 'approved' | 'rejected' | 'removed';
export const STATUSES: Status[] = ['new', 'approved', 'rejected', 'removed'];
export const STATUS_WORDS: Record<Status, string> = { new: 'Waiting', approved: 'Approved', rejected: 'Not used', removed: 'Taken down' };

export interface Notice {
  id: number; kind: Kind; status: Status; names: string; years: number | null; born: string; date: string; place: string;
  text: string; group: string; church: string; photoFile: string; photoAlt: string; month: string; source: 'form' | 'office';
  authors: number[]; version: number; createdAt: number; updatedAt: number; approvedAt: number | null; decidedAt: number | null;
}
export interface Photo { bytes: Uint8Array; ext: string }

type Row = Record<string, unknown>;
const COLUMNS = 'id, kind, status, names, years, born_on, date_on, place, body, group_key, church, photo_file, photo_alt, month, source, authors, version, created_at, updated_at, approved_at, decided_at';
function toNotice(r: Row): Notice {
  let authors: number[] = [];
  try { authors = (JSON.parse(String(r.authors)) as unknown[]).map(Number).filter((n) => Number.isInteger(n) && n > 0); } catch { /* none */ }
  return {
    id: Number(r.id), kind: isKind(r.kind) ? r.kind : 'member', status: r.status as Status, names: String(r.names),
    years: r.years === null ? null : Number(r.years), born: String(r.born_on), date: String(r.date_on), place: String(r.place),
    text: String(r.body), group: String(r.group_key), church: String(r.church), photoFile: String(r.photo_file), photoAlt: String(r.photo_alt),
    month: String(r.month), source: r.source === 'office' ? 'office' : 'form', authors, version: Number(r.version),
    createdAt: Number(r.created_at), updatedAt: Number(r.updated_at),
    approvedAt: r.approved_at === null ? null : Number(r.approved_at), decidedAt: r.decided_at === null ? null : Number(r.decided_at),
  };
}
/** A kind this release doesn't know (a later one added it) is left out of every read. */
const KNOWN = `kind IN (${KINDS.map((k) => `'${k}'`).join(', ')})`;

export const getNotice = (id: number): Notice | null => {
  const r = getDb().prepare(`SELECT ${COLUMNS} FROM family_notices WHERE id = ? AND ${KNOWN}`).get(id) as Row | undefined;
  return r ? toNotice(r) : null;
};

/** Asked again inside each write: a right taken away, or the feature turned off, since the page was opened. */
const may = (userId: number, action: 'family.manage' | 'family.settings' = 'family.manage') => can(loadActor(userId), action);
const NOT_ALLOWED = { status: 'refused', error: 'You can’t do that any more. Ask an administrator.' } as const;

// ---------- settings ----------

export function settingsView(): { settings: Settings; version: number } {
  const row = getDb().prepare('SELECT version, config FROM family_settings WHERE id = 1').get() as { version: number; config: string } | undefined;
  return row ? { settings: readSettings(row.config), version: row.version } : { settings: DEFAULT_SETTINGS, version: 0 };
}
export const familySettings = (): Settings => settingsView().settings;

export function saveSettings(next: Settings, expected: number, userId: number, ip: string): 'saved' | 'unchanged' | 'conflict' {
  const out = tx(() => {
    if (!may(userId, 'family.settings')) return 'conflict' as const;
    const { settings, version } = settingsView();
    if (version !== expected) return 'conflict' as const;
    const fields = (['off', 'minAnniversary', 'minBirthday', 'index'] as const).filter((f) => JSON.stringify(settings[f]) !== JSON.stringify(next[f]));
    if (!fields.length) return 'unchanged' as const;
    getDb().prepare('INSERT INTO family_settings (id, version, config, updated_by, updated_at) VALUES (1, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET version = excluded.version, config = excluded.config, updated_by = excluded.updated_by, updated_at = excluded.updated_at')
      .run(version + 1, JSON.stringify(next), userId, Date.now());
    audit('family.settings', { userId, target: 'site:family-notices', detail: { version: version + 1, fields }, ip });
    return 'saved' as const;
  });
  if (out === 'saved') invalidateStories();
  return out;
}

// ---------- photos ----------

const PHOTO_NAME = /^([0-9a-f]{64})\.(jpg|png|webp|avif)$/;
const familyRoot = () => path.join(uploadsRoot(), 'family');
const folderOf = (id: number) => path.join(familyRoot(), String(id));
const isFolder = (dir: string) => { try { return fs.lstatSync(dir).isDirectory(); } catch { return false; } };

/** A photo's file, or null when it is missing or not a plain file reached without links. */
export function photoPath(n: { id: number; photoFile: string }): string | null {
  if (!Number.isSafeInteger(n.id) || n.id < 1 || !PHOTO_NAME.test(n.photoFile)) return null;
  const file = path.join(folderOf(n.id), n.photoFile);
  try {
    return isFolder(familyRoot()) && isFolder(folderOf(n.id)) && fs.lstatSync(file).isFile() ? file : null;
  } catch {
    return null;
  }
}

/** Write the bytes under their hash and return the name. Call inside tx(), so the sweep can't run between. */
function writePhoto(id: number, photo: Photo): string {
  const bytes = mustClean(photo.bytes); // the backstop: nothing is stored with its hidden information
  const name = `${createHash('sha256').update(bytes).digest('hex')}.${photo.ext}`;
  if (!PHOTO_NAME.test(name)) throw new Error('That photo type is not kept.');
  if (photoPath({ id, photoFile: name })) return name;
  fs.mkdirSync(folderOf(id), { recursive: true, mode: 0o700 });
  if (!isFolder(familyRoot()) || !isFolder(folderOf(id))) throw new Error('The family photo folder is not a folder.');
  const file = path.join(folderOf(id), name);
  const temp = `${file}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(temp, bytes, { mode: 0o600, flag: 'wx' });
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
  return name;
}

/** Remove photo files no notice names, at least an hour old; never follows a link. */
export function sweepFamilyPhotos(now = Date.now()): number {
  if (!isFolder(familyRoot())) return 0;
  return tx(() => {
    let removed = 0;
    const used = getDb().prepare('SELECT photo_file FROM family_notices WHERE id = ?');
    for (const dir of fs.readdirSync(familyRoot(), { withFileTypes: true })) {
      if (!dir.isDirectory() || !/^[1-9]\d{0,11}$/.test(dir.name)) continue;
      const folder = folderOf(Number(dir.name));
      const keep = (used.get(Number(dir.name)) as { photo_file: string } | undefined)?.photo_file;
      for (const f of fs.readdirSync(folder, { withFileTypes: true })) {
        if (!f.isFile() || f.name === keep || !/^[0-9a-f]{64}\.(jpg|png|webp|avif)(\.[0-9a-f]+\.tmp)?$/.test(f.name)) continue;
        const file = path.join(folder, f.name);
        if (now - fs.lstatSync(file).mtimeMs < 3_600_000) continue;
        fs.rmSync(file, { force: true });
        removed++;
      }
      try { if (keep === undefined) fs.rmdirSync(folder); } catch { /* not empty yet */ }
    }
    return removed;
  });
}

// ---------- writing ----------

export interface NewContacts extends Sender { guardian: boolean }

export function createNotice(c: Clean, contacts: NewContacts, photo: Photo | null, by: { source: 'form' | 'office'; userId: number | null; ip: string }, now = Date.now()): number {
  const id = tx(() => {
    if (by.source === 'office' && !(by.userId && may(by.userId))) throw new Error('Not allowed to add family notices.');
    const db = getDb();
    const made = Number(db.prepare(
      `INSERT INTO family_notices (kind, names, years, born_on, date_on, place, body, group_key, church, photo_alt, source, authors, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(c.kind, c.names, c.years, c.born, c.date, c.place, c.text, c.group, c.church, photo ? c.photoAlt : '', by.source, JSON.stringify(by.userId ? [by.userId] : []), now, now).lastInsertRowid);
    if (photo) db.prepare('UPDATE family_notices SET photo_file = ? WHERE id = ?').run(writePhoto(made, photo), made);
    db.prepare('INSERT INTO family_notice_contacts (notice_id, name, email, phone, relation, permission, permitted_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(made, contacts.name, contacts.email, contacts.phone, contacts.relation, contacts.guardian ? 'guardian' : 'family', now);
    audit('family.create', { userId: by.userId, target: `family:${made}`, detail: { source: by.source, kind: c.kind, photo: !!photo }, ip: by.ip });
    return made;
  });
  return id;
}

export type Write = { status: 'saved' | 'unchanged' | 'conflict' | 'missing' } | { status: 'refused'; error: string; field?: string };
const belowRules = (kind: Kind, s: Settings): string =>
  `The rules start ${kind === 'birthday' ? 'birthdays at age' : 'anniversaries at'} ${kind === 'birthday' ? s.minBirthday : s.minAnniversary}. An administrator can change that under Family notice settings.`;
const FIELD_COLUMNS = { names: 'names', years: 'years', born: 'born_on', date: 'date_on', place: 'place', text: 'body', group: 'group_key', church: 'church' } as const;

/**
 * Version-checked. The kind never changes. `photo`: a new one, 'remove', or null to keep. While a second person is
 * required (publishing rules), changing what readers see takes an approved notice off the site until someone else
 * approves it again. An approved notice's years can't be changed to a number that could not be approved; its other words
 * can still be put right after the minimum was raised.
 */
export function updateNotice(id: number, version: number, c: Clean, photo: Photo | 'remove' | null, userId: number, ip: string, now = Date.now()): Write & { waiting?: boolean } {
  const out = tx((): Write & { waiting?: boolean } => {
    if (!may(userId)) return NOT_ALLOWED;
    const n = getNotice(id);
    if (!n) return { status: 'missing' };
    if (n.version !== version) return { status: 'conflict' };
    if (n.status === 'approved' && c.years !== n.years && belowMinimum(n.kind, c.years, familySettings())) return { status: 'refused', error: belowRules(n.kind, familySettings()), field: 'years' };
    const changed: string[] = Object.entries(FIELD_COLUMNS).filter(([f]) => (c[f as keyof Clean] ?? null) !== (n[f as keyof Notice] ?? null)).map(([f]) => f);
    let file = n.photoFile;
    if (photo === 'remove') file = '';
    else if (photo) file = writePhoto(id, photo);
    if (file !== n.photoFile) changed.push('photo');
    const alt = file ? c.photoAlt : '';
    if (alt !== n.photoAlt) changed.push('photoAlt');
    if (!changed.length) return { status: 'unchanged' };
    const waiting = n.status === 'approved' && publishingRules().secondPerson;
    const authors = [...new Set([...n.authors, userId])];
    getDb().prepare(
      `UPDATE family_notices SET names = ?, years = ?, born_on = ?, date_on = ?, place = ?, body = ?, group_key = ?, church = ?, photo_file = ?, photo_alt = ?,
         authors = ?, version = version + 1, updated_at = ?${waiting ? ", status = 'new', approved_at = NULL, decided_at = NULL, decided_by = NULL" : ''} WHERE id = ?`,
    ).run(c.names, c.years, c.born, c.date, c.place, c.text, c.group, c.church, file, alt, JSON.stringify(authors), now, id);
    audit('family.update', { userId, target: `family:${id}`, detail: { fields: changed, ...(waiting ? { waiting: true } : {}) }, ip });
    return { status: 'saved', waiting };
  });
  if (out.status === 'saved') invalidateStories();
  return out;
}

export type Decision = 'approve' | 'reject' | 'remove';
const FROM: Record<Decision, Status[]> = { approve: ['new', 'rejected', 'removed'], reject: ['new'], remove: ['approved'] };
const TO: Record<Decision, Status> = { approve: 'approved', reject: 'rejected', remove: 'removed' };

/** A person's press: version-checked, so nothing is approved that its approver has not seen. */
export function decide(id: number, version: number, what: Decision, userId: number, ip: string, now = Date.now()): Write {
  const out = tx((): Write => {
    if (!may(userId)) return NOT_ALLOWED;
    const n = getNotice(id);
    if (!n) return { status: 'missing' };
    if (n.version !== version || !FROM[what].includes(n.status)) return { status: 'conflict' };
    if (what === 'approve') {
      const s = familySettings();
      if (belowMinimum(n.kind, n.years, s)) return { status: 'refused', error: belowRules(n.kind, s) };
      if (publishingRules().secondPerson && needsAnotherPerson(userId, n.authors, [], false)) return { status: 'refused', error: 'Another person has to approve this one, because only you have added or changed it. That is your publishing rule.' };
    }
    getDb().prepare(
      `UPDATE family_notices SET status = ?, version = version + 1, updated_at = ?, decided_at = ?, decided_by = ?, first_decided_at = COALESCE(first_decided_at, ?3),
         approved_at = ${what === 'approve' ? '?3' : 'approved_at'}, authors = ${what === 'approve' ? "'[]'" : 'authors'} WHERE id = ?`,
    ).run(TO[what], now, now, userId, id);
    audit(`family.${what}`, { userId, target: `family:${id}`, ip });
    return { status: 'saved' };
  });
  if (out.status === 'saved') invalidateStories();
  return out;
}

/** Which magazine issue it goes in ('' = the website only), if it is still where `was` says. */
export function setMonth(id: number, was: string, month: string, userId: number, ip: string): Write {
  if (month !== '' && !validIssueMonth(month)) return { status: 'refused', error: 'Choose an issue from the list.' };
  return tx((): Write => {
    if (!may(userId)) return NOT_ALLOWED;
    const n = getNotice(id);
    if (!n) return { status: 'missing' };
    if (n.month !== was) return { status: 'conflict' };
    if (month === was) return { status: 'unchanged' };
    getDb().prepare('UPDATE family_notices SET month = ? WHERE id = ?').run(month, id);
    audit('family.month', { userId, target: `family:${id}`, detail: { fields: ['month'] }, ip });
    return { status: 'saved' };
  });
}

// ---------- reading ----------

export interface Contacts { name: string; email: string; phone: string; relation: string; permission: 'family' | 'guardian'; permittedAt: number }
/** Only for the notice's own screen, to someone permissions.ts says may see it. null once they have been removed. */
export function contactsOf(id: number): Contacts | null {
  const r = getDb().prepare('SELECT name, email, phone, relation, permission, permitted_at FROM family_notice_contacts WHERE notice_id = ?').get(id) as Row | undefined;
  return r ? { name: String(r.name), email: String(r.email), phone: String(r.phone), relation: String(r.relation), permission: r.permission === 'guardian' ? 'guardian' : 'family', permittedAt: Number(r.permitted_at) } : null;
}

export function counts(): Record<Status, number> {
  const out: Record<Status, number> = { new: 0, approved: 0, rejected: 0, removed: 0 };
  for (const r of getDb().prepare(`SELECT status AS s, COUNT(*) AS n FROM family_notices WHERE ${KNOWN} GROUP BY status`).all() as { s: Status; n: number }[]) out[r.s] = Number(r.n);
  return out;
}

export const LIST_PER_PAGE = 25;
export function listNotices(filter: { status: Status | ''; kind: Kind | ''; page: number }): { items: Notice[]; total: number; page: number; pages: number } {
  const where = [KNOWN], args: string[] = [];
  if (filter.status) { where.push('status = ?'); args.push(filter.status); }
  if (filter.kind) { where.push('kind = ?'); args.push(filter.kind); }
  const db = getDb(), cond = where.join(' AND ');
  const total = Number((db.prepare(`SELECT COUNT(*) AS n FROM family_notices WHERE ${cond}`).get(...args) as { n: number }).n);
  const pages = Math.max(1, Math.ceil(total / LIST_PER_PAGE)), page = Math.min(Math.max(1, filter.page), pages);
  // Waiting ones oldest first (they are a queue); everything else newest first.
  const order = filter.status === 'new' ? 'id ASC' : 'id DESC';
  const items = (db.prepare(`SELECT ${COLUMNS} FROM family_notices WHERE ${cond} ORDER BY ${order} LIMIT ? OFFSET ?`).all(...args, LIST_PER_PAGE, (page - 1) * LIST_PER_PAGE) as Row[]).map(toNotice);
  return { items, total, page, pages };
}

/** What the public may see: approved, newest approved first. */
export function publicCounts(): Map<Kind, number> {
  if (!familyPagesOn()) return new Map();
  return new Map((getDb().prepare(`SELECT kind AS k, COUNT(*) AS n FROM family_notices WHERE status = 'approved' AND ${KNOWN} GROUP BY kind`).all() as { k: Kind; n: number }[]).map((r) => [r.k, Number(r.n)]));
}
export function publicPage(kind: Kind | null, page: number, limit = PER_PAGE): Notice[] {
  if (!familyPagesOn()) return [];
  return (getDb().prepare(`SELECT ${COLUMNS} FROM family_notices WHERE status = 'approved' AND ${kind ? 'kind = ?' : KNOWN} ORDER BY approved_at DESC, id DESC LIMIT ? OFFSET ?`)
    .all(...(kind ? [kind] : []), limit, (page - 1) * limit) as Row[]).map(toNotice);
}

/** The approved notices of one magazine issue, grouped by kind in the order of KINDS. Names and words only are used. */
export function monthNotices(month: string): Notice[] {
  if (!familyOn()) return [];
  const rows = (getDb().prepare(`SELECT ${COLUMNS} FROM family_notices WHERE month = ? AND status = 'approved' AND ${KNOWN} ORDER BY names COLLATE NOCASE, id`).all(month) as Row[]).map(toNotice);
  return KINDS.flatMap((k) => rows.filter((n) => n.kind === k));
}

/** The magazine tab: waiting and approved notices not yet in another issue, and this issue's. */
export function magazineNotices(month: string): Notice[] {
  return (getDb().prepare(`SELECT ${COLUMNS} FROM family_notices WHERE status IN ('new', 'approved') AND month IN ('', ?) AND ${KNOWN} ORDER BY month = '' , status DESC, id DESC LIMIT 200`).all(month) as Row[]).map(toNotice);
}

// ---------- removal ----------

/**
 * The daily cleanup, and the only place a notice or a sender's details are deleted. Details go 180 days after the first
 * decision, also when the notice was sent back to wait since; a declined or taken-down notice 30 days after that; one
 * nobody has decided on 180 days after its last change, details and photo with it (the files by the sweep).
 * Details must not stay readable in the database files. SQLite can leave an old copy of a row in a page's unused part when it
 * rearranges it, so the small contacts table is emptied (`secure_delete` overwrites its pages) and the rest written back,
 * and the write-ahead log is emptied after the commit (db-scrub.ts, which keeps trying).
 */
// A waiting notice planned for this month's magazine or a later one is still wanted ('' sorts before every month).
export function expireFamilyData(now = Date.now()): { contacts: number; notices: number } {
  const out = tx(() => {
    const db = getDb();
    const held = () => Number((db.prepare('SELECT COUNT(*) AS n FROM family_notice_contacts').get() as { n: number }).n);
    const before = held();
    const notices = Number(db.prepare("DELETE FROM family_notices WHERE (status IN ('rejected', 'removed') AND decided_at <= ?) OR (status = 'new' AND updated_at <= ? AND month < ?)")
      .run(now - KEEP.declined * DAY_MS, now - KEEP.undecided * DAY_MS, chicagoDay(now).slice(0, 7)).changes);
    db.prepare('DELETE FROM family_notice_contacts WHERE notice_id IN (SELECT id FROM family_notices WHERE first_decided_at <= ?)').run(now - KEEP.contacts * DAY_MS);
    const contacts = before - held();
    if (contacts) {
      const rest = db.prepare('SELECT * FROM family_notice_contacts').all() as Record<string, string | number | null>[];
      db.exec('DELETE FROM family_notice_contacts');
      for (const row of rest) {
        const cols = Object.keys(row);
        db.prepare(`INSERT INTO family_notice_contacts (${cols.map((c) => `"${c}"`).join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run(...Object.values(row));
      }
    }
    if (contacts || notices) markScrub('family_scrub_pending', now);
    return { contacts, notices };
  });
  if (out.contacts || out.notices) scrubWithRetry();
  return out;
}
