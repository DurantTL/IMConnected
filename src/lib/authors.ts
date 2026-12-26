// Author profiles (issue #184). A profile is not a login and never holds an email. The typed author on a story stays what
// readers see; the link is a profile id beside it, and a byline links only while the typed name is one of the profile's
// names (byline.ts). Nothing about a profile is public unless it is visible AND has a live story linked that way:
// publicLinks() and publicAuthor() are the only doors, and public pages go through them.
import { getDb } from './db';
import { audit } from './auth/audit';
import { invalidateStories } from './public-cache';
import { hiddenKindSql } from './features';
import { userMay } from './draft-access';
import { can, type Actor } from './permissions';
import { bylineKey, sameByline, validProfileSlug } from './byline';
import { forgetSlug, freshSlug, inTransaction, oneLine, rememberSlug } from './profile-store';
import { releaseProfilePhoto, sweepProfilePhotos, writeProfilePhoto, type PhotoUpload } from './profile-photo';

export type { ProfileKind } from './profile-store';

export const AUTHOR_LIMITS = { name: 120, title: 120, bio: 1000, alt: 300, otherNames: 10 };

export interface Author {
  id: number;
  slug: string;
  name: string;
  otherNames: string[];
  title: string;
  bio: string;
  photoFile: string;
  photoAlt: string;
  visible: boolean;
  updatedAt: number;
}

type Row = Record<string, unknown>;

function toAuthor(r: Row): Author {
  let other: string[] = [];
  try {
    const list = JSON.parse(String(r.other_names));
    if (Array.isArray(list)) other = list.filter((n): n is string => typeof n === 'string');
  } catch { /* none */ }
  return { id: Number(r.id), slug: String(r.slug), name: String(r.name), otherNames: other, title: String(r.title), bio: String(r.bio), photoFile: String(r.photo_file), photoAlt: String(r.photo_alt), visible: Number(r.visible) === 1, updatedAt: Number(r.updated_at) };
}

export const authorNames = (a: Pick<Author, 'name' | 'otherNames'>): string[] => [a.name, ...a.otherNames];

export function getAuthor(id: number): Author | null {
  const r = getDb().prepare('SELECT * FROM authors WHERE id = ?').get(id) as Row | undefined;
  return r ? toAuthor(r) : null;
}

export function listAuthors(): Author[] {
  return (getDb().prepare('SELECT * FROM authors').all() as Row[]).map(toAuthor).sort((a, b) => a.name.localeCompare(b.name, 'en') || a.id - b.id);
}

/** Who may this person newly choose for a draft? Visible profiles; those who manage profiles also the hidden ones. */
export const mayChoose = (actor: Actor | null | undefined, a: Author): boolean => a.visible || can(actor, 'author.manage');
export const choosableAuthors = (actor: Actor | null | undefined): Author[] => listAuthors().filter((a) => mayChoose(actor, a));

/** The visible profiles by id, for marking public bylines. */
export function publicLinks(): Map<number, { slug: string; names: string[] }> {
  return new Map((getDb().prepare('SELECT * FROM authors WHERE visible = 1').all() as Row[]).map(toAuthor).map((a) => [a.id, { slug: a.slug, names: authorNames(a) }]));
}

/** The public address a story's byline links to, or undefined. */
export function bylineSlug(links: ReturnType<typeof publicLinks>, authorId: number | undefined, typed: string): string | undefined {
  const link = authorId ? links.get(authorId) : undefined;
  return link && sameByline(typed, link.names) ? link.slug : undefined;
}

/** A visible profile by address. Whether it has a live story is the caller's question (authorPage() in public-stories.ts). */
export function visibleAuthor(slug: string | undefined): Author | null {
  if (!validProfileSlug(slug)) return null;
  const r = getDb().prepare('SELECT * FROM authors WHERE slug = ? AND visible = 1').get(slug) as Row | undefined;
  return r ? toAuthor(r) : null;
}

/** How many live stories show a link to each profile, and how many are linked but signed differently. */
export function linkedCounts(): Map<number, { shown: number; differs: number }> {
  const names = new Map(listAuthors().map((a) => [a.id, authorNames(a)]));
  const out = new Map<number, { shown: number; differs: number }>();
  for (const r of getDb().prepare(`SELECT author_id, author FROM stories WHERE author_id > 0 AND status = 'live' AND draft = 0${hiddenKindSql()}`).all() as { author_id: number; author: string }[]) {
    const mine = names.get(Number(r.author_id));
    if (!mine) continue;
    const c = out.get(Number(r.author_id)) ?? { shown: 0, differs: 0 };
    c[sameByline(String(r.author), mine) ? 'shown' : 'differs']++;
    out.set(Number(r.author_id), c);
  }
  return out;
}

/**
 * Hidden and never saved since it was made (every save moves updated_at), so it was never visible and its address was never
 * public: removing it may free the address.
 */
export function neverShown(id: number): boolean {
  return !!getDb().prepare('SELECT 1 FROM authors WHERE id = ? AND visible = 0 AND updated_at = created_at').get(id);
}

/** Any story (live or not) or draft that points at the profile: it can be hidden, not deleted. */
export function authorInUse(id: number): boolean {
  const db = getDb();
  return !!(db.prepare('SELECT 1 FROM stories WHERE author_id = ?').get(id) || db.prepare('SELECT 1 FROM drafts WHERE author_id = ?').get(id));
}

// ---- changes (Editors and administrators) ----

export interface AuthorInput {
  name: string;
  title: string;
  bio: string;
  otherNames: string;
  photoAlt: string;
  visible: boolean;
  photo?: PhotoUpload;
  removePhoto?: boolean;
  /** On a rename: also keep linking stories signed with the old name. */
  keepOldName?: boolean;
  /** Make a new address from the current name; the old one stops working. */
  newAddress?: boolean;
}

export type AuthorResult =
  | { ok: true; id: number; renamedFrom?: string; newSlug?: string }
  | { ok: false; reason: 'invalid' | 'conflict' | 'gone' | 'in_use' | 'forbidden'; message: string };

const invalid = (message: string): AuthorResult => ({ ok: false, reason: 'invalid', message });
const FORBIDDEN: AuthorResult = { ok: false, reason: 'forbidden', message: 'You don’t have permission to do that.' };
const CONFLICT: AuthorResult = { ok: false, reason: 'conflict', message: 'Someone else changed this profile, so nothing was saved. Check what is shown now, then try again.' };
const GONE: AuthorResult = { ok: false, reason: 'gone', message: 'That profile no longer exists.' };

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g;
export const paragraphs = (v: string) => v.replace(/\r\n?/g, '\n').replace(CONTROL, '').replace(/\t/g, ' ').replace(/\n{3,}/g, '\n\n').normalize('NFC').trim();

/** Text checked, never cut. */
export function checkAuthorText(input: AuthorInput, hasPhoto: boolean): { name: string; title: string; bio: string; alt: string; other: string[] } | string {
  const name = oneLine(input.name), title = oneLine(input.title), bio = paragraphs(input.bio), alt = oneLine(input.photoAlt);
  const other = [...new Set(input.otherNames.split('\n').map(oneLine).filter((n) => n && bylineKey(n) !== bylineKey(name)))];
  if (!name) return 'Enter the name. It is the only thing a profile needs.';
  if (name.length > AUTHOR_LIMITS.name) return `The name can be up to ${AUTHOR_LIMITS.name} characters.`;
  if (title.length > AUTHOR_LIMITS.title) return `The title can be up to ${AUTHOR_LIMITS.title} characters.`;
  if (bio.length > AUTHOR_LIMITS.bio) return `The short bio can be up to ${AUTHOR_LIMITS.bio} characters.`;
  if (other.length > AUTHOR_LIMITS.otherNames || other.some((n) => n.length > AUTHOR_LIMITS.name)) return `List up to ${AUTHOR_LIMITS.otherNames} other names of up to ${AUTHOR_LIMITS.name} characters, one per line.`;
  if (alt.length > AUTHOR_LIMITS.alt) return `The photo description can be up to ${AUTHOR_LIMITS.alt} characters.`;
  if (hasPhoto && !alt) return 'Describe the photo for people who can’t see it.';
  return { name, title, bio, alt: hasPhoto ? alt : '', other };
}

function usedPhotos(): Set<string> {
  return new Set((getDb().prepare("SELECT photo_file FROM authors WHERE photo_file <> ''").all() as { photo_file: string }[]).map((r) => r.photo_file));
}
const waitingPhotos = (): Set<string> =>
  new Set((getDb().prepare("SELECT photo_file FROM profile_changes WHERE photo_file <> ''").all() as { photo_file: string }[]).map((r) => r.photo_file));
/** Published and waiting (issue #219) profile photos that nothing uses any more. */
export const sweepAuthorPhotos = (now?: number): number =>
  sweepProfilePhotos('authors', usedPhotos, now) + sweepProfilePhotos('authors/waiting', waitingPhotos, now);

export type AuthorValues = Pick<Author, 'slug' | 'name' | 'otherNames' | 'title' | 'bio' | 'photoFile' | 'photoAlt' | 'visible'>;

/** Store a profile's new values, inside the caller's transaction. Returns the names of the columns that changed. */
export function writeAuthorRow(cur: Author, to: AuthorValues): { changed: string[] } {
  const columns = (a: AuthorValues) => ({ slug: a.slug, name: a.name, other_names: JSON.stringify(a.otherNames), title: a.title, bio: a.bio, photo_file: a.photoFile, photo_alt: a.photoAlt, visible: a.visible ? 1 : 0 });
  const next = columns(to);
  const was: Record<string, unknown> = columns(cur);
  const changed = Object.entries(next).filter(([k, value]) => was[k] !== value).map(([k]) => k);
  if (!changed.length) return { changed };
  getDb().prepare('UPDATE authors SET slug = ?, name = ?, other_names = ?, title = ?, bio = ?, photo_file = ?, photo_alt = ?, visible = ?, updated_at = ? WHERE id = ?')
    .run(...Object.values(next), Math.max(Date.now(), cur.updatedAt + 1), cur.id);
  if (to.slug !== cur.slug) rememberSlug('author', to.slug, cur.id);
  return { changed };
}

export function createAuthor(userId: number, name: string, ip?: string): AuthorResult {
  if (!userMay(userId, 'author.manage')) return FORBIDDEN;
  const v = checkAuthorText({ name, title: '', bio: '', otherNames: '', photoAlt: '', visible: false }, false);
  if (typeof v === 'string') return invalid(v);
  const id = inTransaction(() => {
    const now = Date.now();
    const slug = freshSlug('author', v.name);
    const made = Number(getDb().prepare('INSERT INTO authors (slug, name, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').run(slug, v.name, userId, now, now).lastInsertRowid);
    rememberSlug('author', slug, made);
    audit('author.create', { userId, target: `author:${made}`, ip });
    return made;
  });
  invalidateStories();
  return { ok: true, id };
}

/** Save a profile under its version. New profiles start hidden; nothing is linked by saving. */
export function updateAuthor(userId: number, id: number, expected: number, input: AuthorInput, ip?: string): AuthorResult {
  if (!userMay(userId, 'author.manage')) return FORBIDDEN;
  const before = getAuthor(id);
  if (!before) return GONE;
  const keepsPhoto = !!input.photo || (!!before.photoFile && !input.removePhoto);
  const v = checkAuthorText(input, keepsPhoto);
  if (typeof v === 'string') return invalid(v);
  const renamed = bylineKey(before.name) !== bylineKey(v.name);
  if (renamed && input.keepOldName && !v.other.some((n) => bylineKey(n) === bylineKey(before.name))) {
    if (v.other.length >= AUTHOR_LIMITS.otherNames) return invalid(`There are already ${AUTHOR_LIMITS.otherNames} other names. Remove one to keep the old name.`);
    v.other.push(before.name);
  }
  // The file is written first; the transaction then points at it. A failed save leaves a file the sweep removes.
  const written = input.photo ? writeProfilePhoto('authors', input.photo) : null;
  const photoFile = written ?? (keepsPhoto ? before.photoFile : '');
  const done = inTransaction((): AuthorResult => {
    const cur = getAuthor(id);
    if (!cur) return GONE;
    if (cur.updatedAt !== expected) return CONFLICT;
    const slug = input.newAddress ? freshSlug('author', v.name) : cur.slug;
    const { changed } = writeAuthorRow(cur, { slug, name: v.name, otherNames: v.other, title: v.title, bio: v.bio, photoFile, photoAlt: v.alt, visible: input.visible });
    if (!changed.length) return { ok: true, id };
    audit('author.update', { userId, target: `author:${id}`, ip, detail: { changed } });
    return { ok: true, id, ...(renamed ? { renamedFrom: cur.name } : {}), ...(slug !== cur.slug ? { newSlug: slug } : {}) };
  });
  if (before.photoFile && (!done.ok || before.photoFile !== photoFile)) releaseProfilePhoto('authors', before.photoFile);
  sweepAuthorPhotos();
  invalidateStories();
  return done;
}

export function deleteAuthor(userId: number, id: number, expected: number, ip?: string): AuthorResult {
  if (!userMay(userId, 'author.manage')) return FORBIDDEN;
  const out = inTransaction((): AuthorResult & { file?: string } => {
    const cur = getAuthor(id);
    if (!cur) return GONE;
    if (cur.updatedAt !== expected) return CONFLICT;
    // Issue #219: a change waiting for review would go with it; it is answered first.
    if (getDb().prepare("SELECT 1 FROM profile_changes WHERE author_id = ? AND state = 'waiting'").get(id)) return { ok: false, reason: 'in_use', message: 'A change to this profile is waiting for approval. Approve it or send it back first.' };
    if (authorInUse(id)) return { ok: false, reason: 'in_use', message: 'Stories or drafts point at this profile, so it can’t be deleted. Untick “Show this profile” to hide it instead.' };
    getDb().prepare("DELETE FROM profile_link_batches WHERE kind = 'author' AND profile_id = ?").run(id);
    if (neverShown(id)) forgetSlug('author', cur.slug, id);
    getDb().prepare('DELETE FROM authors WHERE id = ?').run(id);
    audit('author.delete', { userId, target: `author:${id}`, ip });
    return { ok: true, id, file: cur.photoFile };
  });
  if (out.ok) {
    if (out.file) releaseProfilePhoto('authors', out.file);
    invalidateStories();
  }
  return out;
}
