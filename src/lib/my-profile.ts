// My profile (issue #219): a login connected to one author profile, and the one change per person that waits for someone who
// manages profiles. The live authors row changes only when such a person saves or approves; readers see nothing else.
// Who is connected to what is never public. Audit entries and logs hold ids and field names, never text or names.
//
// Every write acts only on exactly what its page showed: a person's page posts seenBy(), a reviewer's the change's token and
// the profile's version. Both are checked inside the write transaction.
import { createHash, randomBytes } from 'node:crypto';
import { getDb } from './db';
import { audit } from './auth/audit';
import { invalidateStories } from './public-cache';
import { userMay } from './draft-access';
import { bylineKey, hasUnseenCharacters, lookalikeKey, mixesAlphabets, sameByline } from './byline';
import { takeSlot } from './rate-window';
import { forgetSlug, freshSlug, inTransaction, rememberSlug } from './profile-store';
import { hasProfilePhoto, profilePhotoName, readProfilePhoto, releaseProfilePhoto, writeProfilePhoto, type PhotoUpload, type ProfilePhotoFolder } from './profile-photo';
import { AUTHOR_LIMITS, authorInUse, authorNames, checkAuthorText, getAuthor, listAuthors, neverShown, paragraphs, sweepAuthorPhotos, writeAuthorRow, type Author } from './authors';

export const NOTE_MAX = 500;
/** How long a sent-back change keeps the photo that came with it. */
export const RETURNED_PHOTO_MS = 30 * 24 * 60 * 60 * 1000;

// Sends per person in the last hour, in memory (one server process). PROFILE_SENDS_PER_HOUR is test/ops tuning.
const sends = new Map<number, number[]>();
function takeSend(userId: number): boolean {
  const max = Number(process.env.PROFILE_SENDS_PER_HOUR) || 20;
  let hits = sends.get(userId);
  if (!hits) sends.set(userId, (hits = []));
  return takeSlot(hits, Date.now(), max, 60 * 60 * 1000);
}

export interface ProfileValues { name: string; title: string; bio: string; photoFile: string; photoAlt: string }
export type PhotoAction = 'keep' | 'new' | 'remove';

export interface ProfileChange {
  userId: number;
  authorId: number | null;
  newProfile: boolean;
  name: string;
  title: string;
  bio: string;
  photoAction: PhotoAction;
  photoFile: string;
  photoAlt: string;
  droppedAlt: string;
  photoDropped: '' | 'editor' | 'expired';
  base: ProfileValues;
  /** The profile's updated_at they started from (0: no profile). */
  baseVersion: number;
  state: 'waiting' | 'returned';
  note: string;
  token: string;
  updatedAt: number;
}

export type ProfileResult =
  | { ok: true; done: 'sent' | 'saved' | 'nothing' | 'matched' | 'withdrawn' | 'approved' | 'returned' | 'connected' | 'disconnected'; authorId?: number }
  | { ok: false; reason: 'invalid' | 'conflict' | 'gone' | 'forbidden' | 'in_use' | 'limited' | 'storage'; message: string };

type Fail = Extract<ProfileResult, { ok: false }>;
const fail = (reason: Fail['reason'], message: string): Fail => ({ ok: false, reason, message });
const FORBIDDEN = fail('forbidden', 'You don’t have permission to do that.');
const STALE_OWN = fail('conflict', 'Your profile or your waiting change was altered since you opened this page (in another tab, or by an editor), so nothing was saved.');
const STALE_REVIEW = fail('conflict', 'This changed since you opened the page (the person sent something newer, the profile was edited, or someone else answered it), so nothing was done.');

const EMPTY: ProfileValues = { name: '', title: '', bio: '', photoFile: '', photoAlt: '' };
const valuesOf = (a: Author | null): ProfileValues => (a ? { name: a.name, title: a.title, bio: a.bio, photoFile: a.photoFile, photoAlt: a.photoAlt } : { ...EMPTY });
const newToken = () => randomBytes(16).toString('hex');

type Row = Record<string, unknown>;
function toChange(r: Row): ProfileChange {
  let base = { ...EMPTY };
  try { base = { ...base, ...(JSON.parse(String(r.base)) as Partial<ProfileValues>) }; } catch { /* as if from nothing */ }
  return {
    userId: Number(r.user_id), authorId: r.author_id === null ? null : Number(r.author_id), newProfile: Number(r.new_profile) === 1,
    name: String(r.name), title: String(r.title), bio: String(r.bio), photoAction: String(r.photo_action) as PhotoAction, photoFile: String(r.photo_file),
    photoAlt: String(r.photo_alt), droppedAlt: String(r.dropped_alt), photoDropped: r.photo_dropped === 'editor' || r.photo_dropped === 'expired' ? r.photo_dropped : '', base, baseVersion: Number(r.base_version), state: r.state === 'returned' ? 'returned' : 'waiting', note: String(r.note),
    token: String(r.token), updatedAt: Number(r.updated_at),
  };
}

export function getChange(userId: number): ProfileChange | null {
  const r = getDb().prepare('SELECT * FROM profile_changes WHERE user_id = ?').get(userId) as Row | undefined;
  return r ? toChange(r) : null;
}
export function changeForAuthor(authorId: number): ProfileChange | null {
  const r = getDb().prepare('SELECT * FROM profile_changes WHERE author_id = ?').get(authorId) as Row | undefined;
  return r ? toChange(r) : null;
}
/** Waiting for an answer, oldest first. */
export const waitingChanges = (): ProfileChange[] => (getDb().prepare("SELECT * FROM profile_changes WHERE state = 'waiting' ORDER BY updated_at, user_id").all() as Row[]).map(toChange);
export const waitingCount = (): number => Number((getDb().prepare("SELECT COUNT(*) n FROM profile_changes WHERE state = 'waiting'").get() as { n: number }).n);

/** The profile connected to this login, if any. */
export function profileOfUser(userId: number): Author | null {
  const r = getDb().prepare('SELECT id FROM authors WHERE user_id = ?').get(userId) as { id: number } | undefined;
  return r ? getAuthor(Number(r.id)) : null;
}
/** The login connected to a profile. */
export function loginOfAuthor(authorId: number): number | null {
  const r = getDb().prepare('SELECT user_id FROM authors WHERE id = ?').get(authorId) as { user_id: number | null } | undefined;
  return r?.user_id ?? null;
}

/**
 * The profile as approving this change over `live` would leave it. Only what the person changed from what they started with
 * is applied, so an editor's later change to another field stays.
 */
export function proposed(change: ProfileChange, live: Author | null): ProfileValues & { folder: ProfilePhotoFolder } {
  const now = valuesOf(live), base = change.base;
  const pick = (k: 'name' | 'title' | 'bio') => (change[k] !== base[k] ? change[k] : now[k]);
  const text = { name: pick('name'), title: pick('title'), bio: pick('bio') };
  if (change.photoAction === 'new') return { ...text, folder: 'authors/waiting', photoFile: change.photoFile, photoAlt: change.photoAlt };
  if (change.photoAction === 'remove') return { ...text, folder: 'authors', photoFile: '', photoAlt: '' };
  // A new description belongs to the photo it was written for.
  const alt = change.photoAlt !== base.photoAlt && now.photoFile === base.photoFile ? change.photoAlt : now.photoAlt;
  return { ...text, folder: 'authors', photoFile: now.photoFile, photoAlt: now.photoFile ? alt : '' };
}

/** What a person's page showed, as one opaque value (it must not tell whether a name matched an existing profile). */
export function seenBy(change: ProfileChange | null, live: Author | null): string {
  return createHash('sha256').update(`${change?.token ?? ''}|${live?.id ?? 0}|${live?.updatedAt ?? 0}`).digest('hex').slice(0, 32);
}

/** How many live stories linked to this profile would stop, or start, showing the link under other names. */
export function linkImpact(authorId: number, before: string[], after: string[]): { stop: number; start: number } {
  const out = { stop: 0, start: 0 };
  for (const r of getDb().prepare("SELECT author FROM stories WHERE author_id = ? AND status = 'live' AND draft = 0").all(authorId) as { author: string }[]) {
    const was = sameByline(String(r.author), before), will = sameByline(String(r.author), after);
    if (was && !will) out.stop++;
    else if (!was && will) out.start++;
  }
  return out;
}

const loose = (name: string) => bylineKey(name).toLowerCase();
/** Profiles that already use this name, by their own or other names. */
export const profilesNamed = (name: string, except?: number | null): Author[] =>
  listAuthors().filter((a) => a.id !== except && authorNames(a).some((n) => loose(n) === loose(name)));

/** Names that could be taken for one another, for the reviewer only; nothing the person sees depends on it. */
export function lookalikes(name: string, except?: number | null): { profiles: Author[]; unseen: boolean; mixed: boolean } {
  const key = lookalikeKey(name), exact = new Set(profilesNamed(name, except).map((a) => a.id));
  return {
    profiles: listAuthors().filter((a) => a.id !== except && !exact.has(a.id) && authorNames(a).some((n) => lookalikeKey(n) === key)),
    unseen: hasUnseenCharacters(name),
    mixed: mixesAlphabets(name),
  };
}

/** A hidden profile for a new request, or for a manager's own. Inside the caller's transaction. */
function insertProfile(name: string, createdBy: number, loginId: number): Author {
  const now = Date.now();
  const slug = freshSlug('author', name);
  const id = Number(getDb().prepare('INSERT INTO authors (slug, name, created_by, created_at, updated_at, user_id) VALUES (?, ?, ?, ?, ?, ?)').run(slug, name, createdBy, now, now, loginId).lastInsertRowid);
  rememberSlug('author', slug, id);
  return getAuthor(id)!;
}

/** A profile made for a request and never touched since: nothing to keep once the request is gone. */
function removeIfUnused(authorId: number): void {
  const gone = getAuthor(authorId);
  if (!gone || !neverShown(authorId) || authorInUse(authorId)) return;
  forgetSlug('author', gone.slug, authorId);
  getDb().prepare("DELETE FROM profile_link_batches WHERE kind = 'author' AND profile_id = ?").run(authorId);
  getDb().prepare('DELETE FROM authors WHERE id = ?').run(authorId);
}

export interface OwnInput {
  name: string;
  title: string;
  bio: string;
  photoAlt: string;
  photo?: PhotoUpload;
  removePhoto?: boolean;
  /** Drop a waiting photo (or removal) and keep the published photo. */
  keepPublished?: boolean;
  /** Managers starting their own profile only. */
  visible?: boolean;
  seen: string;
}

class PhotoNotStored extends Error {}
/** Storing a photo is inside the transaction: a failure (a full disk) undoes it all and is answered in words. */
function storing<T>(write: () => T): T {
  try {
    return write();
  } catch (err) {
    console.error('[profiles] could not store a photo:', (err as NodeJS.ErrnoException)?.code ?? 'error');
    throw new PhotoNotStored();
  }
}
const NOT_SENT = 'The photo could not be stored, so nothing was sent. Your text is still here. Try again, or send without the photo.';
function savingTransaction(run: () => ProfileResult, notStored = NOT_SENT): ProfileResult {
  try {
    return inTransaction(run);
  } catch (err) {
    if (err instanceof PhotoNotStored) return fail('storage', notStored);
    throw err;
  }
}

const MISSING_PHOTO = fail('invalid', 'The photo waiting with this change is no longer on the server. Choose it again, or remove the photo.');
const audited = (authorId: number | null, userId: number) => (authorId ? `author:${authorId}` : `user:${userId}`);
const changedFields = (v: ProfileValues, from: ProfileValues) => (['name', 'title', 'bio', 'photoFile', 'photoAlt'] as const).filter((k) => v[k] !== from[k]);

/** A person who may not manage profiles sends their change to wait for approval. */
export function submitProfile(userId: number, input: OwnInput, ip?: string): ProfileResult {
  if (!userMay(userId, 'profile.edit')) return FORBIDDEN;
  // Named but not stored: a refused send keeps nothing.
  const written = input.photo ? profilePhotoName(input.photo) : '';
  let release = '';
  const out = savingTransaction((): ProfileResult => {
    if (!userMay(userId, 'profile.edit') || userMay(userId, 'author.manage')) return FORBIDDEN;
    const change = getChange(userId);
    let live = profileOfUser(userId);
    if (seenBy(change, live) !== input.seen) return STALE_OWN;
    const now = valuesOf(live);
    const action: PhotoAction = written ? (written === now.photoFile ? 'keep' : 'new')
      : input.keepPublished ? 'keep'
        : input.removePhoto ? (now.photoFile ? 'remove' : 'keep')
          : change?.photoAction === 'new' ? 'new'
            : change?.photoAction === 'remove' && now.photoFile ? 'remove' : 'keep';
    const file = action === 'new' ? written || change!.photoFile : '';
    if (action === 'new' && !written && !hasProfilePhoto('authors/waiting', file)) return MISSING_PHOTO;
    const hasPhoto = action === 'new' || (action === 'keep' && !!now.photoFile);
    const v = checkAuthorText({ ...input, otherNames: '', visible: false }, hasPhoto);
    if (typeof v === 'string') return fail('invalid', v);
    const newProfile = change ? change.newProfile : !live;
    if (live && !newProfile && action === 'keep' && v.name === now.name && v.title === now.title && v.bio === now.bio && v.alt === now.photoAlt) {
      if (!change) return { ok: true, done: 'nothing' };
      release = change.photoFile;
      getDb().prepare('DELETE FROM profile_changes WHERE user_id = ?').run(userId);
      audit('author.change_withdraw', { userId, target: audited(live.id, userId), ip });
      return { ok: true, done: 'matched' };
    }
    if (!takeSend(userId)) return fail('limited', 'You have sent many changes in the last hour, so this one was not saved. Try again later.');
    if (action === 'new' && input.photo) storing(() => writeProfilePhoto('authors/waiting', input.photo!));
    // A name already in use is left for an editor to connect; nothing about that profile is said or shown.
    if (!live && !profilesNamed(v.name).length) live = insertProfile(v.name, userId, userId);
    const base = valuesOf(live);
    getDb().prepare(
      `INSERT OR REPLACE INTO profile_changes (user_id, author_id, new_profile, name, title, bio, photo_action, photo_file, photo_alt, base, base_version, state, token, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'waiting', ?, ?, ?)`,
    ).run(userId, live?.id ?? null, newProfile ? 1 : 0, v.name, v.title, v.bio, action, file, v.alt, JSON.stringify(base), live?.updatedAt ?? 0, newToken(), Date.now(), Date.now());
    if (change?.photoFile && change.photoFile !== file) release = change.photoFile;
    audit('author.change_submit', { userId, target: audited(live?.id ?? null, userId), ip, detail: { changed: changedFields({ ...v, photoAlt: v.alt, photoFile: action === 'keep' ? base.photoFile : file }, base) } });
    return { ok: true, done: 'sent' };
  });
  if (release) releaseProfilePhoto('authors/waiting', release);
  sweepAuthorPhotos();
  return out;
}

export function withdrawChange(userId: number, seen: string, ip?: string): ProfileResult {
  if (!userMay(userId, 'profile.edit')) return FORBIDDEN;
  let release = '';
  const out = inTransaction((): ProfileResult => {
    if (!userMay(userId, 'profile.edit')) return FORBIDDEN;
    const change = getChange(userId);
    const live = profileOfUser(userId);
    if (!change || seenBy(change, live) !== seen) return STALE_OWN;
    release = change.photoFile;
    getDb().prepare('DELETE FROM profile_changes WHERE user_id = ?').run(userId);
    if (change.newProfile && change.authorId) removeIfUnused(change.authorId);
    audit('author.change_withdraw', { userId, target: audited(change.authorId, userId), ip });
    return { ok: true, done: 'withdrawn' };
  });
  if (release) releaseProfilePhoto('authors/waiting', release);
  sweepAuthorPhotos();
  invalidateStories();
  return out;
}

/** Someone who manages profiles saves their own: live at once, with the Authors page's checks. */
export function saveOwnProfile(userId: number, input: OwnInput, ip?: string): ProfileResult {
  if (!userMay(userId, 'author.manage')) return FORBIDDEN;
  // Named here, stored inside the transaction once nothing can refuse it.
  const chosen = input.photo ? profilePhotoName(input.photo) : '';
  let oldLive = '', oldWaiting = '';
  const out = savingTransaction((): ProfileResult => {
    if (!userMay(userId, 'author.manage')) return FORBIDDEN;
    const change = getChange(userId);
    let live = profileOfUser(userId);
    if (seenBy(change, live) !== input.seen) return STALE_OWN;
    const pending = !chosen && !input.keepPublished && !input.removePhoto && change?.photoAction === 'new' ? change.photoFile : '';
    if (pending && !hasProfilePhoto('authors/waiting', pending)) return MISSING_PHOTO;
    const now = valuesOf(live);
    let photoFile = chosen || pending || (input.keepPublished ? now.photoFile : input.removePhoto || change?.photoAction === 'remove' ? '' : now.photoFile);
    const v = checkAuthorText({ ...input, otherNames: live?.otherNames.join('\n') ?? '', visible: false }, !!photoFile);
    if (typeof v === 'string') return fail('invalid', v);
    const created = !live;
    // Stored or moved into place here, under the write lock, once nothing can refuse it.
    if (chosen) storing(() => writeProfilePhoto('authors', input.photo!));
    if (pending) photoFile = storing(() => writeProfilePhoto('authors', readProfilePhoto('authors/waiting', pending)!));
    live ??= insertProfile(v.name, userId, userId);
    const visible = created ? !!input.visible : live.visible;
    const { changed } = writeAuthorRow(live, { slug: live.slug, name: v.name, otherNames: v.other, title: v.title, bio: v.bio, photoFile, photoAlt: v.alt, visible });
    if (change) {
      oldWaiting = change.photoFile;
      getDb().prepare('DELETE FROM profile_changes WHERE user_id = ?').run(userId);
    }
    oldLive = now.photoFile !== photoFile ? now.photoFile : '';
    if (created) audit('author.create', { userId, target: `author:${live.id}`, ip });
    if (changed.length) audit('author.update', { userId, target: `author:${live.id}`, ip, detail: { changed } });
    return { ok: true, done: 'saved', authorId: live.id };
  });
  if (oldLive) releaseProfilePhoto('authors', oldLive);
  if (oldWaiting) releaseProfilePhoto('authors/waiting', oldWaiting);
  sweepAuthorPhotos();
  invalidateStories();
  return out;
}

export interface ApproveInput {
  token: string;
  /** The profile's updated_at as shown, or '' when there was no profile. */
  version: string;
  /** For a new profile: show it to readers. */
  show: boolean;
  keepOldName: boolean;
}

export function approveChange(reviewerId: number, personId: number, input: ApproveInput, ip?: string): ProfileResult {
  if (!userMay(reviewerId, 'author.manage')) return FORBIDDEN;
  let oldLive = '', oldWaiting = '';
  const out = savingTransaction((): ProfileResult => {
    if (!userMay(reviewerId, 'author.manage')) return FORBIDDEN;
    const change = getChange(personId);
    if (!change || change.state !== 'waiting' || change.token !== input.token) return STALE_REVIEW;
    let live = change.authorId ? getAuthor(change.authorId) : null;
    if (String(live?.updatedAt ?? '') !== input.version || (!live && profileOfUser(personId))) return STALE_REVIEW;
    if (change.photoAction === 'new' && !hasProfilePhoto('authors/waiting', change.photoFile)) return fail('invalid', 'The waiting photo is no longer on the server, so this can’t be approved. Send it back and ask for the photo again.');
    const next = proposed(change, live);
    const other = live ? [...live.otherNames] : [];
    if (live && input.keepOldName && bylineKey(live.name) !== bylineKey(next.name)) other.push(live.name);
    const v = checkAuthorText({ name: next.name, title: next.title, bio: next.bio, photoAlt: next.photoAlt, otherNames: other.join('\n'), visible: false }, !!next.photoFile);
    if (typeof v === 'string') return fail('invalid', v);
    // Copied into place under the write lock, once nothing can refuse it, so a refusal never leaves a copy.
    const photoFile = change.photoAction === 'new' ? storing(() => writeProfilePhoto('authors', readProfilePhoto('authors/waiting', change.photoFile)!)) : next.photoFile;
    live ??= insertProfile(v.name, reviewerId, personId);
    // A new profile nobody has seen gets its address from the name as approved.
    const fresh = change.newProfile && neverShown(live.id) && loose(live.name) !== loose(v.name) && !authorInUse(live.id);
    if (fresh) forgetSlug('author', live.slug, live.id);
    const slug = fresh ? freshSlug('author', v.name) : live.slug;
    const visible = change.newProfile ? input.show : live.visible;
    const { changed } = writeAuthorRow(live, { slug, name: v.name, otherNames: v.other, title: v.title, bio: v.bio, photoFile, photoAlt: v.alt, visible });
    oldLive = live.photoFile !== photoFile ? live.photoFile : '';
    oldWaiting = change.photoFile;
    getDb().prepare('DELETE FROM profile_changes WHERE user_id = ?').run(personId);
    audit('author.change_approve', { userId: reviewerId, target: `author:${live.id}`, ip, detail: { changed, user: personId } });
    return { ok: true, done: 'approved', authorId: live.id };
  }, 'The photo could not be stored, so nothing was approved. The change is still waiting; try again later.');
  if (oldLive) releaseProfilePhoto('authors', oldLive);
  if (oldWaiting) releaseProfilePhoto('authors/waiting', oldWaiting);
  sweepAuthorPhotos();
  invalidateStories();
  return out;
}

/** Take the waiting photo out of a sent-back change, remembering who did and what it was described as. */
function dropPhoto(change: ProfileChange, why: 'editor' | 'expired'): void {
  getDb().prepare("UPDATE profile_changes SET photo_action = 'keep', photo_file = '', photo_alt = ?, dropped_alt = ?, photo_dropped = ?, token = ? WHERE user_id = ?")
    .run(change.base.photoAlt, change.photoAlt, why, newToken(), change.userId);
}

/** The daily cleanup: a change sent back over 30 days ago loses its photo (the sweep then removes the file). */
export function expireReturnedPhotos(now = Date.now()): number {
  return inTransaction(() => {
    const old = (getDb().prepare("SELECT * FROM profile_changes WHERE state = 'returned' AND photo_action = 'new' AND updated_at < ?").all(now - RETURNED_PHOTO_MS) as Row[]).map(toChange);
    for (const change of old) dropPhoto(change, 'expired');
    return old.length;
  });
}

export function sendBackChange(reviewerId: number, personId: number, token: string, rawNote: string, ip?: string, removePhoto = false): ProfileResult {
  if (!userMay(reviewerId, 'author.manage')) return FORBIDDEN;
  const note = paragraphs(rawNote);
  let release = '';
  const out = inTransaction((): ProfileResult => {
    if (!userMay(reviewerId, 'author.manage')) return FORBIDDEN;
    const change = getChange(personId);
    if (!change || change.state !== 'waiting' || change.token !== token) return STALE_REVIEW;
    if (!note) return fail('invalid', 'Write a short note saying what should change.');
    if (note.length > NOTE_MAX) return fail('invalid', `The note can be up to ${NOTE_MAX} characters.`);
    getDb().prepare("UPDATE profile_changes SET state = 'returned', note = ?, token = ?, updated_at = ? WHERE user_id = ?")
      .run(note, newToken(), Date.now(), personId);
    // Everything they sent stays, the photo too, unless the reviewer says to remove that.
    if (removePhoto && change.photoAction === 'new') {
      release = change.photoFile;
      dropPhoto(change, 'editor');
    }
    audit('author.change_send_back', { userId: reviewerId, target: audited(change.authorId, personId), ip, detail: { user: personId, ...(release ? { removed: ['photoFile'] } : {}) } });
    return { ok: true, done: 'returned' };
  });
  if (release) releaseProfilePhoto('authors/waiting', release);
  sweepAuthorPhotos();
  return out;
}

/**
 * Connect a login to a profile (someone who manages profiles; nobody claims one by themselves). A request the person has
 * waiting moves to that profile, and a profile made only for that request is removed.
 */
export function connectLogin(managerId: number, authorId: number, personId: number, ip?: string, shown?: string): ProfileResult {
  if (!userMay(managerId, 'author.manage')) return FORBIDDEN;
  const out = inTransaction((): ProfileResult => {
    if (!userMay(managerId, 'author.manage')) return FORBIDDEN;
    const target = getAuthor(authorId);
    if (!target) return fail('gone', 'That profile no longer exists.');
    if (!getDb().prepare('SELECT 1 FROM users WHERE id = ?').get(personId)) return fail('gone', 'That account no longer exists.');
    if (loginOfAuthor(authorId) !== null) return fail('conflict', 'This profile is already connected to a login, so nothing was changed.');
    const change = getChange(personId);
    // From the review page: only the request that page showed (never one withdrawn or replaced since).
    if (shown !== undefined && change?.token !== shown) return STALE_REVIEW;
    const mine = profileOfUser(personId);
    if (mine) {
      if (!(change?.newProfile && change.authorId === mine.id)) return fail('conflict', 'That login is already connected to another profile. Disconnect it there first.');
      getDb().prepare('UPDATE authors SET user_id = NULL WHERE id = ?').run(mine.id);
    }
    getDb().prepare('UPDATE authors SET user_id = ? WHERE id = ?').run(personId, authorId);
    // From nothing: what they filled in is proposed, what they left empty keeps the profile's own.
    if (change) getDb().prepare('UPDATE profile_changes SET author_id = ?, new_profile = 0, base = ?, base_version = ?, token = ?, updated_at = ? WHERE user_id = ?')
      .run(authorId, JSON.stringify(EMPTY), target.updatedAt, newToken(), Date.now(), personId);
    if (mine) removeIfUnused(mine.id);
    audit('author.connect', { userId: managerId, target: `author:${authorId}`, ip, detail: { user: personId } });
    return { ok: true, done: 'connected', authorId };
  });
  invalidateStories();
  return out;
}

export function disconnectLogin(managerId: number, authorId: number, personId: number, ip?: string): ProfileResult {
  if (!userMay(managerId, 'author.manage')) return FORBIDDEN;
  return inTransaction((): ProfileResult => {
    if (!userMay(managerId, 'author.manage')) return FORBIDDEN;
    if (loginOfAuthor(authorId) !== personId) return fail('conflict', 'The connection changed since you opened the page, so nothing was done.');
    const change = getChange(personId);
    if (change?.state === 'waiting') return fail('in_use', 'A change from this person is waiting for approval. Approve it or send it back first.');
    getDb().prepare('DELETE FROM profile_changes WHERE user_id = ?').run(personId);
    getDb().prepare('UPDATE authors SET user_id = NULL WHERE id = ?').run(authorId);
    audit('author.disconnect', { userId: managerId, target: `author:${authorId}`, ip, detail: { user: personId } });
    return { ok: true, done: 'disconnected', authorId };
  });
}

export interface LoginChoice { id: number; label: string }
/** Accounts for the "connect a login" menu. Email addresses only for someone who may see them on the Editors page. */
export function loginChoices(withEmail: boolean): LoginChoice[] {
  const rows = getDb().prepare('SELECT u.id, u.name, u.email, u.status, (SELECT a.id FROM authors a WHERE a.user_id = u.id) AS author_id FROM users u ORDER BY u.name COLLATE NOCASE, u.id').all() as { id: number; name: string; email: string; status: string; author_id: number | null }[];
  const requested = new Set((getDb().prepare('SELECT user_id FROM profile_changes WHERE new_profile = 1').all() as { user_id: number }[]).map((r) => Number(r.user_id)));
  return rows.filter((u) => u.author_id === null || requested.has(u.id)).map((u) => ({ id: u.id, label: loginLabel(u, withEmail) }));
}
export function loginLabel(u: { id: number; name: string; email: string; status: string }, withEmail: boolean): string {
  const name = u.name.trim() && !u.name.includes('@') ? u.name.trim() : `Account ${u.id}`;
  return `${name} (${withEmail ? u.email : `account ${u.id}`}${u.status === 'active' ? '' : `, ${u.status}`})`;
}
export function loginName(userId: number, withEmail: boolean): string {
  const u = getDb().prepare('SELECT id, name, email, status FROM users WHERE id = ?').get(userId) as { id: number; name: string; email: string; status: string } | undefined;
  return u ? loginLabel(u, withEmail) : `account ${userId}`;
}

export { AUTHOR_LIMITS };
