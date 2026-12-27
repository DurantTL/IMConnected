// Posting a social post to Facebook and Instagram (issue #284). A person confirms what will go out; this carries out
// that one decision, at once or at the set time, and never sends the same thing twice by itself:
//  - confirming uses up the pictures made for it, and only one open posting per post and network can exist;
//  - a posting is claimed with one update, so two processes never carry out the same one;
//  - `publishing` is written just before the one request that puts it online. A stop, a timeout or an unclear answer
//    after that is "It may have been posted", and only a person decides what happens next.
// Nothing here logs or audits words, tokens or picture addresses.
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getDb } from './db';
import { dataDir } from './db/db-core.mjs';
import { audit } from './auth/audit';
import { can, maySocialPost, type Actor } from './permissions';
import { loadActor } from './draft-access';
import { tx } from './drafts';
import { featureOn } from './features';
import { intakeImage } from './photo-identity';
import { imageSizeOfBytes } from './image-size';
import { rememberSecret, redactSecrets } from './service-secrets';
import { siteUrl } from './draft-http';
import { getPost, photoFile, sourceOf, type Post } from './social-store';
import { postLink } from './social-rules';
import { writeData } from './social-sets';
import { PICTURES_MAX, PICTURE_MAX_BYTES, POST_NETS, POST_NET_LABEL, POST_PIXELS, TROUBLE_CODES_OFF, UPLOAD_MAX_BYTES, isPostSize, postProblem, SEND_WORDS, type PostNet, type PostSize } from './social-send-rules';
import { MetaProblem, call, idOf, testAddress } from './meta/api';
import { connection, markEnded, pageAccess } from './meta/connect';

const env = (name: string, real: number): number => {
  const n = Number(process.env[name]);
  return (process.env.NODE_ENV !== 'production' || process.env.META_TEST_ENDPOINTS === '1') && n > 0 ? n : real;
};
/** A confirmed "post now" that could not start in this long is given up, a set time after this many hours. */
const NOW_LATE_MS = 15 * 60_000;
export const LATE_MS = 6 * 3600_000;
/** A posting whose server has been silent this long is looked at again. It beats before every request. */
const staleMs = () => env('SOCIAL_CLAIM_MS', 5 * 60_000);
/** Everything before the publishing request, in all. Shorter than the life of a picture's address. */
const prepMs = () => env('SOCIAL_PREP_MS', 10 * 60_000);
/** Pictures can be confirmed for this long, and are then deleted. */
const BATCH_MS = 3600_000;
/** Sets of pictures waiting to be confirmed: a person's oldest makes room for a new one; the whole site has a limit. */
const STAGED_EACH = 5;
const stagedAll = () => env('SOCIAL_STAGED_MAX', 40);
/** Postings under way at once for one network, so a slow one never holds the rest back. */
const AT_ONCE = 2;
const ADDRESS_MS = 15 * 60_000;
const ATTEMPTS = 3;

export const outDir = () => path.join(dataDir(), 'social-out');
const batchDir = (id: string) => path.join(outDir(), id);
const pictureFile = (batch: string, i: number) => path.join(batchDir(batch), `${i}.jpg`);
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

export type SendState = 'waiting' | 'sending' | 'posted' | 'failed' | 'unknown' | 'cancelled';
export interface Send {
  id: number; postId: number; batch: string; network: PostNet; state: SendState; at: number; timed: boolean; confirmedBy: number; confirmedAt: number;
  accountName: string; accountId: string; words: string; pictures: number; fingerprint: string; publishing: boolean; attempts: number; doneAt: number | null; link: string; code: string; detail: string;
}
type Row = Record<string, unknown>;
const send = (r: Row): Send => ({
  id: Number(r.id), postId: Number(r.post_id), batch: String(r.batch_id), network: r.network === 'ig' ? 'ig' : 'fb', state: String(r.state) as SendState, at: Number(r.at), timed: r.timed === 1,
  confirmedBy: Number(r.confirmed_by), confirmedAt: Number(r.confirmed_at), accountName: String(r.account_name), accountId: String(r.account_id), words: String(r.words),
  pictures: Number(r.pictures), fingerprint: String(r.fingerprint), publishing: r.publishing === 1, attempts: Number(r.attempts),
  doneAt: r.done_at == null ? null : Number(r.done_at), link: String(r.link), code: String(r.code), detail: String(r.detail),
});
const sendById = (id: number): Send | null => { const r = getDb().prepare('SELECT * FROM social_sends WHERE id = ?').get(id) as Row | undefined; return r ? send(r) : null; };
/** The latest posting of each network for a post. Callers have checked that the person may see the post. */
export function sendsOf(postId: number): Send[] {
  return (getDb().prepare('SELECT * FROM social_sends WHERE id IN (SELECT MAX(id) FROM social_sends WHERE post_id = ? GROUP BY network) ORDER BY network').all(postId) as Row[]).map(send);
}

/** What a confirmation is about: changing the words, pictures or story afterwards makes it another post. */
export const fingerprint = (post: Post): string => sha(JSON.stringify([post.sourceKind, post.sourceRef, writeData(post.data)]));

/** The words that go out for a network: what the Words tab holds. */
export const wordsFor = (post: Post, net: PostNet): string => (post.data.words[net] ?? '').trim();

/** The story is live and every photo the pictures show may still be shown. */
function sourceStands(actor: Actor | null, post: Post): boolean {
  const source = sourceOf(actor, post.sourceKind, post.sourceRef);
  return !!source && post.data.photos.every((p) => !!photoFile(actor, source, p));
}

/** The address pictures are offered at, or null when it plainly can't be reached from outside. */
export function publicBase(): string | null {
  const test = testAddress('META_TEST_PUBLIC_ADDRESS', '');
  if (test) return test;
  try {
    const u = new URL(siteUrl());
    const h = u.hostname.toLowerCase();
    const local = !h.includes('.') || h.startsWith('[') || /\.(local|localhost|internal|lan|home|test|invalid|example)$/.test(h)
      || /^(127\.|10\.|192\.168\.|169\.254\.|0\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(h);
    return u.protocol === 'https:' && !local ? siteUrl() : null;
  } catch {
    return null;
  }
}

// ---------- the pictures made in the browser ----------
export type Said<T> = { ok: true; value: T } | { ok: false; status: number; message: string };
const no = <T>(message: string, status = 400): Said<T> => ({ ok: false, status, message });

/** May this person post this post? The answer every page and action uses. */
export function mayPostIt(actor: Actor | null, post: Post | null): post is Post {
  return !!post && can(actor, 'social.edit') && maySocialPost(actor, post.group);
}

/** Keep the pictures a browser made, for this one posting. Every byte is checked and cleaned of hidden information. */
export function stagePictures(userId: number, postId: number, version: number, size: string, files: Buffer[]): Said<string> {
  const actor = loadActor(userId), post = getPost(actor, postId);
  if (!post) return no('That post was not found.', 404);
  if (!mayPostIt(actor, post)) return no('You don’t have permission to post this.', 403);
  if (post.newer || post.version !== version) return no('The post changed while its pictures were being made. Start again.', 409);
  if (!isPostSize(size)) return no('Choose the Post or Square size.');
  if (files.length !== post.data.slides.length || files.length < 1 || files.length > PICTURES_MAX) return no(`A posting takes 1 to ${PICTURES_MAX} pictures, one for each in the post.`);
  if (files.reduce((n, f) => n + f.length, 0) > UPLOAD_MAX_BYTES) return no('The pictures are too large together.', 413);
  const want = POST_PIXELS[size as PostSize];
  const clean: Uint8Array[] = [];
  for (const bytes of files) {
    if (bytes.length > PICTURE_MAX_BYTES) return no('A picture is over 8 MB.', 413);
    const read = intakeImage(bytes);
    if (!read.ok || read.ext !== 'jpg') return no('A picture is not a JPEG that can be used.');
    const got = imageSizeOfBytes(Buffer.from(read.bytes));
    if (!got || got.width !== want.w || got.height !== want.h) return no('A picture is not the expected size.');
    clean.push(read.bytes);
  }
  const id = randomBytes(18).toString('base64url');
  let dropped: string[] = [];
  const FULL = 'full';
  fs.mkdirSync(batchDir(id), { recursive: true, mode: 0o700 });
  try {
    clean.forEach((bytes, i) => fs.writeFileSync(pictureFile(id, i), bytes, { flag: 'wx', mode: 0o600 }));
    tx(() => {
      const db = getDb();
      // Earlier pictures of this person's for this post that were never confirmed are done with, and so are their oldest.
      dropped = (db.prepare(`UPDATE social_batches SET created_at = 0 WHERE used_at IS NULL AND created_at > 0 AND user_id = ?1 AND (post_id = ?2 OR id NOT IN
        (SELECT id FROM social_batches WHERE used_at IS NULL AND user_id = ?1 AND post_id <> ?2 ORDER BY created_at DESC, rowid DESC LIMIT ?3)) RETURNING id`).all(userId, postId, STAGED_EACH - 1) as { id: string }[]).map((r) => r.id);
      if ((db.prepare('SELECT COUNT(*) AS n FROM social_batches WHERE used_at IS NULL AND created_at > ?').get(Date.now() - BATCH_MS) as { n: number }).n >= stagedAll()) throw new Error(FULL);
      db.prepare('INSERT INTO social_batches (id, post_id, user_id, post_version, fingerprint, size, pictures, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, postId, userId, version, fingerprint(post), size, clean.length, Date.now());
    });
  } catch (err) {
    fs.rmSync(batchDir(id), { recursive: true, force: true });
    if (err instanceof Error && err.message === FULL) return no('Too many pictures are waiting to be confirmed on this site. Try again in an hour.', 429);
    throw err;
  }
  for (const old of dropped) fs.rmSync(batchDir(old), { recursive: true, force: true });
  return { ok: true, value: id };
}

export interface Batch { id: string; pictures: number; size: PostSize }
/** The pictures this person may still confirm, or null. */
export function batchFor(userId: number, post: Post, id: string): Batch | null {
  const r = getDb().prepare('SELECT * FROM social_batches WHERE id = ? AND post_id = ? AND user_id = ? AND used_at IS NULL AND created_at > ?').get(id, post.id, userId, Date.now() - BATCH_MS) as Row | undefined;
  return r && r.fingerprint === fingerprint(post) && isPostSize(r.size) ? { id, pictures: Number(r.pictures), size: r.size } : null;
}
/** A staged picture for the confirmation page. */
export function stagedPicture(userId: number, post: Post, batch: string, index: number): Buffer | null {
  const b = /^[A-Za-z0-9_-]{24}$/.test(batch) ? batchFor(userId, post, batch) : null;
  if (!b || !(index >= 0 && index < b.pictures)) return null;
  try { return fs.readFileSync(pictureFile(b.id, index)); } catch { return null; }
}

// ---------- confirming, cancelling, deciding ----------
export interface Account { net: PostNet; id: string; name: string }
export function accounts(): Account[] {
  const c = connection();
  if (!c.connected || c.ended) return []; // the same rule as pageAccess()
  return [{ net: 'fb' as const, id: c.pageId, name: c.pageName }, ...(c.igId ? [{ net: 'ig' as const, id: c.igId, name: c.igName }] : [])];
}

/** The second press. `at` null = now. `shown`: the account ids the person saw; another one now is never posted to. */
export function confirm(userId: number, postId: number, batchId: string, nets: PostNet[], shown: Partial<Record<PostNet, string>>, at: number | null, ip?: string): Said<number[]> {
  return tx((): Said<number[]> => {
    const actor = loadActor(userId), post = getPost(actor, postId);
    if (!post) return no('That post was not found.', 404);
    if (!mayPostIt(actor, post)) return no('You don’t have permission to post this.', 403);
    if (post.newer) return no('This post was made by a newer version of the site.', 409);
    const batch = batchFor(userId, post, batchId);
    if (!batch) return no('This was already confirmed, or the post changed or too much time passed since the pictures were made. Nothing new was posted. Look at the Post tab.', 409);
    if (!sourceStands(actor, post)) return no('The story it is made from is not live, or a photo in it is no longer available.', 409);
    if (!nets.length) return no('Choose where to post.');
    const where = accounts();
    if (nets.some((net) => (where.find((a) => a.net === net)?.id ?? '') !== (shown[net] ?? ''))) return no('The connected account changed. Look again.', 409);
    const now = Date.now();
    const ids: number[] = [];
    for (const net of nets) {
      const account = where.find((a) => a.net === net);
      const label = POST_NET_LABEL[net];
      if (!account) return no(`${label} is not connected.`, 409);
      if (net === 'ig' && !publicBase()) return no('Instagram fetches the pictures from your site, and the site’s address can’t be reached from outside.', 409);
      const words = wordsFor(post, net);
      const problem = postProblem(net, words, batch.pictures);
      if (problem) return no(problem);
      if (post.marks.some((m) => m.network === net)) return no(`This post is already marked as posted on ${label}. To post it again, remove that mark first.`, 409);
      if (getDb().prepare("SELECT 1 FROM social_sends WHERE post_id = ? AND network = ? AND state IN ('waiting', 'sending', 'unknown')").get(postId, net))
        return no(`This post is already on its way to ${label}, or waiting for you to say what happened.`, 409);
      ids.push(Number(getDb().prepare('INSERT INTO social_sends (post_id, batch_id, network, state, at, timed, confirmed_by, confirmed_at, fingerprint, account_id, account_name, words, pictures) VALUES (?, ?, ?, \'waiting\', ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(postId, batch.id, net, at ?? now, at === null ? 0 : 1, userId, now, fingerprint(post), account.id, account.name, words, batch.pictures).lastInsertRowid));
    }
    getDb().prepare('UPDATE social_batches SET used_at = ? WHERE id = ?').run(now, batch.id);
    audit('social.confirm', { userId, target: String(postId), detail: { networks: nets, timed: at !== null }, ip });
    return { ok: true, value: ids };
  });
}

/** The person's own right to act on a posting, judged now. */
function theirs(userId: number, sendId: number): Send | null {
  const s = sendById(sendId);
  return s && mayPostIt(loadActor(userId), getPost(loadActor(userId), s.postId)) ? s : null;
}
export function cancelSend(userId: number, sendId: number, ip?: string): Said<null> {
  let batch = '';
  const out = tx((): Said<null> => {
    const s = theirs(userId, sendId);
    if (!s) return no('That was not found.', 404);
    batch = s.batch;
    if (!getDb().prepare("UPDATE social_sends SET state = 'cancelled', code = 'cancelled', done_at = ? WHERE id = ? AND state = 'waiting'").run(Date.now(), sendId).changes)
      return no('It could not be cancelled: it is already going out or done.', 409);
    audit('social.cancel', { userId, target: String(s.postId), detail: { network: s.network }, ip });
    return { ok: true, value: null };
  });
  if (out.ok) removePictures(batch);
  return out;
}

function mark(postId: number, network: string, userId: number, link: string): void {
  getDb().prepare('INSERT INTO social_marks (post_id, network, posted_by, posted_at, link) VALUES (?, ?, ?, ?, ?) ON CONFLICT (post_id, network) DO NOTHING').run(postId, network, userId, Date.now(), link);
}

/** After "It may have been posted": the person looked. */
export function decide(userId: number, sendId: number, posted: boolean, link: unknown, ip?: string): Said<null> {
  return tx((): Said<null> => {
    const s = theirs(userId, sendId);
    if (!s) return no('That was not found.', 404);
    const clean = posted ? postLink(link) : '';
    if (clean === null) return no('The link must be a web address that starts with https://, or left empty.');
    const changes = posted
      ? getDb().prepare("UPDATE social_sends SET state = 'posted', link = ?, code = '', detail = '', done_at = ? WHERE id = ? AND state = 'unknown'").run(clean, Date.now(), sendId).changes
      : getDb().prepare("UPDATE social_sends SET state = 'failed', code = 'retry', detail = '', done_at = ? WHERE id = ? AND state = 'unknown'").run(Date.now(), sendId).changes;
    if (!changes) return no('That was already decided.', 409);
    if (posted) mark(s.postId, s.network, userId, clean);
    audit(posted ? 'social.posted' : 'social.retry', { userId, target: String(s.postId), detail: { network: s.network }, ip });
    return { ok: true, value: null };
  });
}

// ---------- the addresses Instagram fetches from ----------
function offer(s: Send, i: number): string {
  const token = randomBytes(32).toString('base64url');
  getDb().prepare('INSERT INTO social_addresses (hash, send_id, picture, expires_at) VALUES (?, ?, ?, ?)').run(sha(token), s.id, i, Date.now() + ADDRESS_MS);
  const url = `${publicBase()}/social-pictures/${token}.jpg`;
  rememberSecret(url);
  rememberSecret(token);
  return url;
}
/** The picture at a one-use address, only while its posting is under way. */
export function offeredPicture(token: string): Buffer | null {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const r = getDb().prepare("SELECT s.batch_id, a.picture FROM social_addresses a JOIN social_sends s ON s.id = a.send_id WHERE a.hash = ? AND a.expires_at > ? AND s.state = 'sending'").get(sha(token), Date.now()) as Row | undefined;
  if (!r) return null;
  try { return fs.readFileSync(pictureFile(String(r.batch_id), Number(r.picture))); } catch { return null; }
}

// ---------- sending ----------
class Stop extends Error {
  constructor(readonly code: string, readonly detail = '') { super(code); }
}
/**
 * Waiting postings whose account is no longer the connected one are cancelled at once, not found out at their time.
 * Called after anything that may take the connection away. Returns how many.
 */
export function dropLost(code: 'disconnected' | 'ended' | 'newapp' | 'newpage', userId: number | null = null, ip?: string): number {
  if (!getDb().prepare("SELECT 1 FROM social_sends WHERE state = 'waiting' LIMIT 1").get()) return 0;
  return tx(() => {
    const now = accounts();
    let n = 0;
    for (const s of (getDb().prepare("SELECT * FROM social_sends WHERE state = 'waiting'").all() as Row[]).map(send)) {
      if (now.some((a) => a.net === s.network && a.id === s.accountId)) continue;
      getDb().prepare("UPDATE social_sends SET state = 'cancelled', code = ?, done_at = ? WHERE id = ?").run(code, Date.now(), s.id);
      audit('social.cancel', { userId: userId ?? s.confirmedBy, target: String(s.postId), detail: { network: s.network, why: code }, ip });
      n++;
    }
    return n;
  });
}

/** Still ours? Says so to the database, so nobody else takes it over. */
function beat(id: number, claim: string, publishing = false): void {
  if (!getDb().prepare(`UPDATE social_sends SET claimed_at = ?${publishing ? ', publishing = 1' : ''} WHERE id = ? AND claim = ? AND state = 'sending'`).run(Date.now(), id, claim).changes) throw new Stop('lost');
}

/** Everything that must still be true, judged again just before anything leaves. */
function ready(s: Send): { token: string; secret: string } {
  if (!featureOn('social')) throw new Stop('off');
  const actor = loadActor(s.confirmedBy), post = getPost(actor, s.postId);
  if (!post || !mayPostIt(actor, post)) throw new Stop('person');
  // Marked by hand meanwhile (also by the release before, which knows nothing of postings): it is out already.
  if (post.marks.some((m) => m.network === s.network)) throw new Stop('marked');
  if (post.newer || fingerprint(post) !== s.fingerprint) throw new Stop('changed');
  if (!sourceStands(actor, post)) throw new Stop('source');
  const access = pageAccess();
  if (!access) throw new Stop('connection');
  if (accounts().find((a) => a.net === s.network)?.id !== s.accountId) throw new Stop('account');
  if (s.network === 'ig' && !publicBase()) throw new Stop('address');
  for (let i = 0; i < s.pictures; i++) if (!fs.existsSync(pictureFile(s.batch, i))) throw new Stop('pictures');
  return access;
}

/** One posting under way: its claim, what it posts with, and when getting it ready must be over. */
interface Job { s: Send; claim: string; access: { token: string; secret: string }; until: number }
/** A request that gets things ready: nothing anyone can see. Never past the job's own limit. */
async function prepare(job: Job, c: Parameters<typeof call>[0], ms: number): Promise<Record<string, any>> {
  beat(job.s.id, job.claim);
  const left = job.until - Date.now();
  if (left <= 0) throw new Stop('slow');
  try {
    return await call({ ...c, ...job.access, ms: Math.min(ms, left) });
  } catch (err) {
    throw Date.now() >= job.until ? new Stop('slow') : err;
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Instagram says when a container is ready. Meta asks for no more than about five minutes of asking. */
async function containerReady(id: string, job: Job): Promise<void> {
  const unit = env('SOCIAL_POLL_MS', 1000);
  const started = Date.now();
  for (const wait of [2, 3, 5, 10, 20, 30, 60, 60, 60, 60]) {
    const got = await prepare(job, { method: 'GET', path: id, params: { fields: 'status_code' } }, 30_000);
    if (got.status_code === 'FINISHED') return;
    if (got.status_code === 'ERROR' || got.status_code === 'EXPIRED' || got.status_code === 'PUBLISHED') throw new Stop('container');
    if (Date.now() - started > 300 * unit) break;
    await sleep(Math.min(wait * unit, Math.max(0, job.until - Date.now())));
  }
  throw new Stop('container', 'It was still not ready after five minutes.');
}

/**
 * The one request that puts it online. Everything is judged once more in the same step that writes `publishing`: minutes
 * may have gone by. Anything unclear after it is "unknown".
 */
async function publish(job: Job, request: Parameters<typeof call>[0]): Promise<string> {
  const { s, claim, access } = job;
  if (Date.now() >= job.until) throw new Stop('slow');
  tx(() => {
    if (ready(s).token !== access.token) throw new Stop('reconnected');
    beat(s.id, claim, true);
  });
  const answer = await call({ ...request, ...access, ms: 60_000 });
  const id = idOf(answer.id);
  if (!id) throw new MetaProblem('unknown', 'Meta did not say what was made.');
  return id;
}

async function postFacebook(job: Job): Promise<string> {
  const { s } = job;
  const media: Record<string, string> = {};
  for (let i = 0; i < s.pictures; i++) {
    // Uploaded unpublished: nothing shows on the Page until the post itself.
    const got = await prepare(job, { method: 'POST', path: `${idOf(s.accountId)}/photos`, params: { published: 'false' }, file: { name: `picture-${i + 1}.jpg`, bytes: fs.readFileSync(pictureFile(s.batch, i)), type: 'image/jpeg' } }, 60_000);
    const id = idOf(got.id);
    if (!id) throw new Stop('refused', 'A picture was not taken.');
    media[`attached_media[${i}]`] = JSON.stringify({ media_fbid: id });
  }
  return publish(job, { method: 'POST', path: `${idOf(s.accountId)}/feed`, params: { message: s.words, ...media } });
}

/** '' = it is out, but Meta did not say which post it is. */
async function postInstagram(job: Job): Promise<string> {
  const { s, access } = job;
  const account = idOf(s.accountId);
  const urls = Array.from({ length: s.pictures }, (_, i) => offer(s, i));
  const make = async (params: Record<string, string>): Promise<string> => {
    const id = idOf((await prepare(job, { method: 'POST', path: `${account}/media`, params, hide: urls }, 60_000)).id);
    if (!id) throw new Stop('container');
    return id;
  };
  let container: string;
  if (urls.length === 1) container = await make({ image_url: urls[0], caption: s.words });
  else {
    const children: string[] = [];
    for (const url of urls) children.push(await make({ image_url: url, is_carousel_item: 'true' }));
    for (const child of children) await containerReady(child, job);
    container = await make({ media_type: 'CAROUSEL', children: children.join(','), caption: s.words });
  }
  await containerReady(container, job);
  try {
    return await publish(job, { method: 'POST', path: `${account}/media_publish`, params: { creation_id: container } });
  } catch (err) {
    // Whatever the error says, the container can say that it is out. Read once; anything but PUBLISHED proves nothing.
    if (!(err instanceof MetaProblem)) throw err;
    const got = await call({ method: 'GET', path: container, params: { fields: 'status_code' }, ...access, ms: 15_000 }).catch(() => null);
    if (got?.status_code === 'PUBLISHED') return '';
    throw err;
  }
}

/** Where the new post is, when Meta will say. Never a reason to call the posting failed. */
async function addressOf(s: Send, id: string, access: { token: string; secret: string }): Promise<string> {
  try {
    const field = s.network === 'ig' ? 'permalink' : 'permalink_url';
    const got = await call({ method: 'GET', path: id, params: { fields: field }, ...access, ms: 15_000 });
    return postLink(got[field]) || '';
  } catch {
    return '';
  }
}

function finish(s: Send, claim: string, state: 'posted' | 'failed' | 'unknown', code: string, detail: string): void {
  tx(() => {
    // A success is recorded even when it was given up, or the person chose Try again, meanwhile: it happened. The mark then
    // stops a posting confirmed again since.
    const from = state === 'posted' ? "('sending', 'unknown', 'failed')" : "('sending')";
    if (!getDb().prepare(`UPDATE social_sends SET state = ?, code = ?, detail = ?, done_at = ?, claim = NULL WHERE id = ? AND claim = ? AND state IN ${from}`)
      .run(state, code, redactSecrets(detail).slice(0, 300), Date.now(), s.id, claim).changes) return;
    getDb().prepare('DELETE FROM social_addresses WHERE send_id = ?').run(s.id);
    if (state === 'posted') {
      mark(s.postId, s.network, s.confirmedBy, '');
      // Another attempt went out after this one was confirmed (a late success, then Try again): both are said to be there.
      const other = getDb().prepare("SELECT id FROM social_sends WHERE post_id = ? AND network = ? AND id <> ? AND state = 'posted' AND done_at > ?").get(s.postId, s.network, s.id, s.confirmedAt) as { id: number } | undefined;
      if (other) getDb().prepare("UPDATE social_sends SET code = 'twice' WHERE id IN (?, ?)").run(s.id, other.id);
    }
    audit(state === 'posted' ? 'social.posted' : state === 'failed' ? 'social.send_failed' : 'social.send_unknown', { userId: s.confirmedBy, target: String(s.postId), detail: { network: s.network, ...(code ? { code } : {}) } });
  });
  removePictures(s.batch);
}

/** It is out. That is written first, and again if the database is busy; the address of the post comes after. */
async function succeeded(job: Job, made: string): Promise<void> {
  const { s, claim, access } = job;
  for (let left = 5; ; left--) {
    try { finish(s, claim, 'posted', '', ''); break; } catch (err) { if (!left) throw err; await sleep(2000); }
  }
  const link = made ? await addressOf(s, made, access) : '';
  if (link) tx(() => {
    getDb().prepare("UPDATE social_sends SET link = ? WHERE id = ? AND state = 'posted' AND link = ''").run(link, s.id);
    getDb().prepare("UPDATE social_marks SET link = ? WHERE post_id = ? AND network = ? AND link = '' AND EXISTS (SELECT 1 FROM social_sends WHERE id = ? AND state = 'posted')").run(link, s.postId, s.network, s.id);
  });
}

async function carryOut(id: number, claim: string): Promise<void> {
  const s = sendById(id);
  if (!s) return;
  let access: { token: string; secret: string } | null = null;
  let job: Job, made: string;
  try {
    if (Date.now() - s.at > (s.timed ? LATE_MS : NOW_LATE_MS)) throw new Stop('late');
    access = ready(s);
    job = { s, claim, access, until: Date.now() + prepMs() };
    made = s.network === 'fb' ? await postFacebook(job) : await postInstagram(job);
  } catch (err) {
    if (err instanceof Stop) { if (err.code !== 'lost') finish(s, claim, 'failed', err.code, err.detail); return; }
    const publishing = sendById(id)?.publishing ?? false;
    const problem = err instanceof MetaProblem ? err : null;
    // Before the publishing request nothing is visible, so an unclear answer there is a plain failure.
    if (publishing && !problem?.certain) finish(s, claim, 'unknown', 'unknown', !problem ? '' : problem.kind === 'unknown' ? problem.message : `Meta’s answer does not say for certain.${problem.said ? ` Meta says: ${problem.said}` : ''}`);
    else finish(s, claim, 'failed', problem ? (problem.kind === 'unknown' ? 'refused' : problem.kind) : 'interrupted', problem?.message ?? '');
    if (problem?.kind === 'auth' && access) { markEnded(access.token); dropLost('ended'); }
    if (!problem) console.error(`[social] posting ${s.id} stopped: ${(err as Error)?.name ?? 'error'}`);
    return;
  }
  await succeeded(job, made);
}

/** A posting whose server went silent: after the publishing request it may be out, before it nothing is. */
function recover(): void {
  const old = Date.now() - staleMs();
  for (const r of getDb().prepare("SELECT * FROM social_sends WHERE state = 'sending' AND claimed_at < ?").all(old) as Row[]) {
    const s = send(r);
    const [state, code] = s.publishing ? ['unknown', 'unknown'] : s.attempts < ATTEMPTS ? ['waiting', ''] : ['failed', 'interrupted'];
    // The claim stays with an unknown one: if its request was only slow, its success is still taken (finish()).
    if (getDb().prepare(`UPDATE social_sends SET state = ?, code = ?${s.publishing ? '' : ', claim = NULL'}, done_at = ? WHERE id = ? AND state = 'sending' AND claimed_at < ?`)
      .run(state, code, state === 'waiting' ? null : Date.now(), s.id, old).changes) {
      getDb().prepare('DELETE FROM social_addresses WHERE send_id = ?').run(s.id);
      if (state !== 'waiting') { audit(state === 'unknown' ? 'social.send_unknown' : 'social.send_failed', { userId: s.confirmedBy, target: String(s.postId), detail: { network: s.network, code } }); removePictures(s.batch); }
    }
  }
  // Marked by hand in the release before, which knows nothing of postings (docs/STORAGE.md "Rolling back").
  for (const r of getDb().prepare(`UPDATE social_sends SET state = 'cancelled', code = 'marked', done_at = ? WHERE state = 'waiting'
    AND EXISTS (SELECT 1 FROM social_marks m WHERE m.post_id = social_sends.post_id AND m.network = social_sends.network) RETURNING post_id, network, confirmed_by`).all(Date.now()) as Row[]) {
    audit('social.cancel', { userId: Number(r.confirmed_by), target: String(r.post_id), detail: { network: String(r.network), why: 'marked' } });
  }
  // Its end date passed, or a stop came between the end and the cancelling.
  const c = connection();
  if (c.ended || c.otherApp) dropLost(c.ended ? 'ended' : 'newapp');
}

/** The next posting due for a network, taken by one update, so only one process has it. */
function take(net: PostNet): { id: number; claim: string } | null {
  for (;;) {
    const due = getDb().prepare("SELECT id FROM social_sends WHERE state = 'waiting' AND network = ? AND at <= ? ORDER BY at, id LIMIT 1").get(net, Date.now()) as { id: number } | undefined;
    if (!due) return null;
    const claim = randomBytes(18).toString('base64url');
    if (getDb().prepare("UPDATE social_sends SET state = 'sending', claim = ?, claimed_at = ?, attempts = attempts + 1, publishing = 0 WHERE id = ? AND state = 'waiting'").run(claim, Date.now(), due.id).changes) return { id: due.id, claim };
  }
}

function removePictures(batch: string): void {
  if (!getDb().prepare("SELECT 1 FROM social_sends WHERE batch_id = ? AND state IN ('waiting', 'sending')").get(batch)) fs.rmSync(batchDir(batch), { recursive: true, force: true });
}

/** Pictures that nothing needs any more, and old addresses. */
export function sweep(): void {
  const db = getDb();
  db.prepare('DELETE FROM social_addresses WHERE expires_at < ?').run(Date.now());
  for (const old of db.prepare('DELETE FROM social_batches WHERE used_at IS NULL AND created_at < ? RETURNING id').all(Date.now() - BATCH_MS) as { id: string }[]) {
    fs.rmSync(batchDir(old.id), { recursive: true, force: true });
  }
  let names: string[] = [];
  try { names = fs.readdirSync(outDir()); } catch { return; }
  for (const name of names) {
    const batch = db.prepare('SELECT used_at, created_at FROM social_batches WHERE id = ?').get(name) as Row | undefined;
    // Unconfirmed pictures wait up to an hour; a folder without a row (or replaced, or done with) goes.
    const wanted = batch && (batch.used_at == null ? Number(batch.created_at) > 0 : !!db.prepare("SELECT 1 FROM social_sends WHERE batch_id = ? AND state IN ('waiting', 'sending')").get(name));
    if (wanted) continue;
    try {
      // A folder just made may not have its row yet.
      if (batch || Date.now() - fs.statSync(batchDir(name)).mtimeMs > 600_000) fs.rmSync(batchDir(name), { recursive: true, force: true });
    } catch { /* gone */ }
  }
}

// ---------- what people have to see ----------
const SEEN_MS = 14 * 24 * 3600_000;
/** The latest posting of each post and network that did not go out, or may have. A failure is old news after two weeks. */
const TROUBLE = `s.id IN (SELECT MAX(id) FROM social_sends GROUP BY post_id, network)
  AND (s.state = 'unknown' OR (s.state IN ('failed', 'cancelled') AND s.code NOT IN (${TROUBLE_CODES_OFF.map((c) => `'${c}'`).join(', ')}) AND s.done_at > ?
    AND NOT EXISTS (SELECT 1 FROM social_marks m WHERE m.post_id = s.post_id AND m.network = s.network)))`;
/** For Home: this person's own confirmed postings that went wrong, newest first, while they may still act on them. */
export function troubleOf(userId: number): { postId: number; title: string; network: PostNet; words: string }[] {
  if (!featureOn('social')) return [];
  const actor = loadActor(userId);
  return (getDb().prepare(`SELECT s.* FROM social_sends s WHERE s.confirmed_by = ? AND ${TROUBLE} ORDER BY s.id DESC LIMIT 20`).all(userId, Date.now() - SEEN_MS) as Row[]).map(send).flatMap((s) => {
    const post = getPost(actor, s.postId);
    return mayPostIt(actor, post) ? [{ postId: s.postId, title: post.title, network: s.network, words: SEND_WORDS[s.code] && SEND_WORDS[s.code] !== 'Not posted.' ? SEND_WORDS[s.code] : 'Not posted. Open it to see why.' }] : [];
  });
}
/** For the Social list: what to say beside each post. The caller has checked that the person may see the posts. */
export function flagsOf(postIds: number[]): Map<number, { network: PostNet; kind: 'unknown' | 'failed' | 'waiting'; at: number }[]> {
  const out = new Map<number, { network: PostNet; kind: 'unknown' | 'failed' | 'waiting'; at: number }[]>();
  if (!postIds.length) return out;
  const rows = getDb().prepare(`SELECT s.* FROM social_sends s WHERE s.post_id IN (${postIds.map(() => '?').join(',')}) AND ((s.state = 'waiting' AND s.timed = 1) OR (${TROUBLE})) ORDER BY s.network`).all(...postIds, Date.now() - SEEN_MS) as Row[];
  for (const s of rows.map(send)) out.set(s.postId, [...(out.get(s.postId) ?? []), { network: s.network, kind: s.state === 'waiting' || s.state === 'unknown' ? s.state : 'failed', at: s.at }]);
  return out;
}

// ---------- the timer ----------
const working = new Map<number, PostNet>();
/** Start what is due, a few at a time for each network; each one that ends starts the next. */
export function kick(): void {
  try {
    recover();
    for (const net of POST_NETS) {
      while ([...working.values()].filter((n) => n === net).length < AT_ONCE) {
        const job = take(net);
        if (!job) break;
        working.set(job.id, net);
        void carryOut(job.id, job.claim).catch((err) => console.error(`[social] ${(err as Error)?.name ?? 'error'}`)).finally(() => { working.delete(job.id); kick(); });
      }
    }
  } catch (err) {
    console.error(`[social] ${(err as Error)?.name ?? 'error'}`);
  }
}
/** Wait until these are done (the address of the post included), for at most `ms`. */
export async function settled(ids: number[], ms: number): Promise<void> {
  const until = Date.now() + ms;
  while (Date.now() < until && ids.some((id) => working.has(id) || ['waiting', 'sending'].includes(sendById(id)?.state ?? ''))) await sleep(150);
}
let timer: ReturnType<typeof setInterval> | undefined;
export function ensureSocialSender(): void {
  if (timer) return;
  const turn = () => { kick(); try { sweep(); } catch (err) { console.error(`[social] ${(err as Error)?.name ?? 'error'}`); } };
  timer = setInterval(turn, env('SOCIAL_CHECK_MS', 60_000));
  timer.unref?.();
  turn();
}
