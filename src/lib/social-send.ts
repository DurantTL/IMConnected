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
import { PICTURES_MAX, PICTURE_MAX_BYTES, POST_NET_LABEL, POST_PIXELS, UPLOAD_MAX_BYTES, isPostSize, postProblem, type PostNet, type PostSize } from './social-send-rules';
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
const BATCH_MS = 3600_000;
const PICTURE_KEEP_MS = 24 * 3600_000;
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
  fs.mkdirSync(batchDir(id), { recursive: true, mode: 0o700 });
  try {
    clean.forEach((bytes, i) => fs.writeFileSync(pictureFile(id, i), bytes, { flag: 'wx', mode: 0o600 }));
    tx(() => {
      getDb().prepare('INSERT INTO social_batches (id, post_id, user_id, post_version, fingerprint, size, pictures, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, postId, userId, version, fingerprint(post), size, clean.length, Date.now());
      // Earlier pictures of this person's for this post that were never confirmed are done with.
      getDb().prepare('UPDATE social_batches SET created_at = 0 WHERE post_id = ? AND user_id = ? AND id <> ? AND used_at IS NULL').run(postId, userId, id);
    });
  } catch (err) {
    fs.rmSync(batchDir(id), { recursive: true, force: true });
    throw err;
  }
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
  if (!c.connected || c.ended) return [];
  return [{ net: 'fb' as const, id: c.pageId, name: c.pageName }, ...(c.igId ? [{ net: 'ig' as const, id: c.igId, name: c.igName }] : [])];
}

/** The second press. `at` null = now. */
export function confirm(userId: number, postId: number, batchId: string, nets: PostNet[], at: number | null, ip?: string): Said<number[]> {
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
/** Still ours? Says so to the database, so nobody else takes it over. */
function beat(id: number, claim: string, publishing = false): void {
  if (!getDb().prepare(`UPDATE social_sends SET claimed_at = ?${publishing ? ', publishing = 1' : ''} WHERE id = ? AND claim = ? AND state = 'sending'`).run(Date.now(), id, claim).changes) throw new Stop('lost');
}

/** Everything that must still be true, judged again just before anything leaves. */
function ready(s: Send): { post: Post; access: { token: string; secret: string } } {
  if (Date.now() - s.at > (s.timed ? LATE_MS : NOW_LATE_MS)) throw new Stop('late');
  if (!featureOn('social')) throw new Stop('off');
  const actor = loadActor(s.confirmedBy), post = getPost(actor, s.postId);
  if (!post || !mayPostIt(actor, post)) throw new Stop('person');
  if (post.newer || fingerprint(post) !== s.fingerprint) throw new Stop('changed');
  if (!sourceStands(actor, post)) throw new Stop('source');
  const access = pageAccess();
  if (!access) throw new Stop('connection');
  if (accounts().find((a) => a.net === s.network)?.id !== s.accountId) throw new Stop('account');
  if (s.network === 'ig' && !publicBase()) throw new Stop('address');
  for (let i = 0; i < s.pictures; i++) if (!fs.existsSync(pictureFile(s.batch, i))) throw new Stop('pictures');
  return { post, access };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Instagram says when a container is ready. Meta asks for no more than about five minutes of asking. */
async function containerReady(id: string, access: { token: string; secret: string }, keep: () => void): Promise<void> {
  const unit = env('SOCIAL_POLL_MS', 1000);
  const started = Date.now();
  for (const wait of [2, 3, 5, 10, 20, 30, 60, 60, 60, 60]) {
    keep();
    const got = await call({ method: 'GET', path: id, params: { fields: 'status_code' }, ...access });
    if (got.status_code === 'FINISHED') return;
    if (got.status_code === 'ERROR' || got.status_code === 'EXPIRED' || got.status_code === 'PUBLISHED') throw new Stop('container');
    if (Date.now() - started > 300 * unit) break;
    await sleep(wait * unit);
  }
  throw new Stop('container', 'It was still not ready after five minutes.');
}

/** The one request that puts it online. Anything unclear after it is "unknown". */
async function publish(s: Send, claim: string, request: Parameters<typeof call>[0]): Promise<string> {
  beat(s.id, claim, true);
  const answer = await call(request);
  const id = idOf(answer.id);
  if (!id) throw new MetaProblem('unknown', 'Meta did not say what was made.');
  return id;
}

async function postFacebook(s: Send, claim: string, access: { token: string; secret: string }): Promise<string> {
  const media: Record<string, string> = {};
  for (let i = 0; i < s.pictures; i++) {
    beat(s.id, claim);
    // Uploaded unpublished: nothing shows on the Page until the post itself.
    const got = await call({ method: 'POST', path: `${idOf(s.accountId)}/photos`, params: { published: 'false', temporary: 'true' }, file: { name: `picture-${i + 1}.jpg`, bytes: fs.readFileSync(pictureFile(s.batch, i)), type: 'image/jpeg' }, ...access, ms: 60_000 });
    const id = idOf(got.id);
    if (!id) throw new Stop('refused', 'A picture was not taken.');
    media[`attached_media[${i}]`] = JSON.stringify({ media_fbid: id });
  }
  return publish(s, claim, { method: 'POST', path: `${idOf(s.accountId)}/feed`, params: { message: s.words, ...media }, ...access, ms: 60_000 });
}

async function postInstagram(s: Send, claim: string, access: { token: string; secret: string }): Promise<string> {
  const account = idOf(s.accountId), keep = () => beat(s.id, claim);
  const hide: string[] = [];
  const make = async (params: Record<string, string>): Promise<string> => {
    keep();
    const got = await call({ method: 'POST', path: `${account}/media`, params, ...access, hide, ms: 60_000 });
    const id = idOf(got.id);
    if (!id) throw new Stop('container');
    return id;
  };
  const urls = Array.from({ length: s.pictures }, (_, i) => offer(s, i));
  hide.push(...urls);
  let container: string;
  if (urls.length === 1) container = await make({ image_url: urls[0], caption: s.words });
  else {
    const children: string[] = [];
    for (const url of urls) children.push(await make({ image_url: url, is_carousel_item: 'true' }));
    for (const child of children) await containerReady(child, access, keep);
    container = await make({ media_type: 'CAROUSEL', children: children.join(','), caption: s.words });
  }
  await containerReady(container, access, keep);
  return publish(s, claim, { method: 'POST', path: `${account}/media_publish`, params: { creation_id: container }, ...access, ms: 60_000 });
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

function finish(s: Send, claim: string, state: 'posted' | 'failed' | 'unknown', code: string, detail: string, link = ''): void {
  tx(() => {
    // A success is recorded even when the claim went stale meanwhile: it happened.
    const from = state === 'posted' ? "('sending', 'unknown')" : "('sending')";
    if (!getDb().prepare(`UPDATE social_sends SET state = ?, code = ?, detail = ?, link = ?, done_at = ?, claim = NULL WHERE id = ? AND claim = ? AND state IN ${from}`)
      .run(state, code, redactSecrets(detail).slice(0, 300), link, Date.now(), s.id, claim).changes) return;
    getDb().prepare('DELETE FROM social_addresses WHERE send_id = ?').run(s.id);
    if (state === 'posted') mark(s.postId, s.network, s.confirmedBy, link);
    audit(state === 'posted' ? 'social.posted' : state === 'failed' ? 'social.send_failed' : 'social.send_unknown', { userId: s.confirmedBy, target: String(s.postId), detail: { network: s.network, ...(code ? { code } : {}) } });
  });
  removePictures(s.batch);
}

async function carryOut(id: number, claim: string): Promise<void> {
  const s = sendById(id);
  if (!s) return;
  let access: { token: string; secret: string } | null = null;
  try {
    access = ready(s).access;
    const made = s.network === 'fb' ? await postFacebook(s, claim, access) : await postInstagram(s, claim, access);
    finish(s, claim, 'posted', '', '', await addressOf(s, made, access));
  } catch (err) {
    if (err instanceof Stop) { if (err.code !== 'lost') finish(s, claim, 'failed', err.code, err.detail); return; }
    const publishing = sendById(id)?.publishing ?? false;
    const problem = err instanceof MetaProblem ? err : null;
    if (problem?.kind === 'auth' && access) markEnded(access.token);
    // Before the publishing request nothing is visible, so an unclear answer there is a plain failure.
    if (publishing && (!problem || problem.kind === 'unknown')) finish(s, claim, 'unknown', 'unknown', problem?.message ?? '');
    else finish(s, claim, 'failed', problem ? (problem.kind === 'unknown' ? 'refused' : problem.kind) : 'interrupted', problem?.message ?? '');
    if (!problem) console.error(`[social] posting ${s.id} stopped: ${(err as Error)?.name ?? 'error'}`);
  }
}

/** A posting whose server went silent: after the publishing request it may be out, before it nothing is. */
function recover(): void {
  const old = Date.now() - staleMs();
  for (const r of getDb().prepare("SELECT * FROM social_sends WHERE state = 'sending' AND claimed_at < ?").all(old) as Row[]) {
    const s = send(r);
    const [state, code] = s.publishing ? ['unknown', 'unknown'] : s.attempts < ATTEMPTS ? ['waiting', ''] : ['failed', 'interrupted'];
    if (getDb().prepare("UPDATE social_sends SET state = ?, code = ?, claim = NULL, done_at = ? WHERE id = ? AND state = 'sending' AND claimed_at < ?")
      .run(state, code, state === 'waiting' ? null : Date.now(), s.id, old).changes) {
      getDb().prepare('DELETE FROM social_addresses WHERE send_id = ?').run(s.id);
      if (state !== 'waiting') { audit(state === 'unknown' ? 'social.send_unknown' : 'social.send_failed', { userId: s.confirmedBy, target: String(s.postId), detail: { network: s.network, code } }); removePictures(s.batch); }
    }
  }
}

/** Carry out every posting that is due. Each is taken by one update, so only one process has it. */
export async function runDueSends(): Promise<void> {
  recover();
  for (;;) {
    const due = getDb().prepare("SELECT id FROM social_sends WHERE state = 'waiting' AND at <= ? ORDER BY at, id LIMIT 1").get(Date.now()) as { id: number } | undefined;
    if (!due) break;
    const claim = randomBytes(18).toString('base64url');
    if (!getDb().prepare("UPDATE social_sends SET state = 'sending', claim = ?, claimed_at = ?, attempts = attempts + 1, publishing = 0 WHERE id = ? AND state = 'waiting'").run(claim, Date.now(), due.id).changes) continue;
    await carryOut(due.id, claim);
  }
  sweep();
}

function removePictures(batch: string): void {
  if (!getDb().prepare("SELECT 1 FROM social_sends WHERE batch_id = ? AND state IN ('waiting', 'sending')").get(batch)) fs.rmSync(batchDir(batch), { recursive: true, force: true });
}

/** Pictures that nothing needs any more, and old addresses. */
export function sweep(): void {
  const db = getDb();
  db.prepare('DELETE FROM social_addresses WHERE expires_at < ?').run(Date.now());
  for (const old of db.prepare('DELETE FROM social_batches WHERE used_at IS NULL AND created_at < ? RETURNING id').all(Date.now() - PICTURE_KEEP_MS) as { id: string }[]) {
    fs.rmSync(batchDir(old.id), { recursive: true, force: true });
  }
  let names: string[] = [];
  try { names = fs.readdirSync(outDir()); } catch { return; }
  for (const name of names) {
    const batch = db.prepare('SELECT used_at, created_at FROM social_batches WHERE id = ?').get(name) as Row | undefined;
    // Unconfirmed pictures wait up to a day; a folder without a row (or replaced, or done with) goes.
    const wanted = batch && (batch.used_at == null ? Number(batch.created_at) > 0 : !!db.prepare("SELECT 1 FROM social_sends WHERE batch_id = ? AND state IN ('waiting', 'sending')").get(name));
    if (wanted) continue;
    try {
      // A folder just made may not have its row yet.
      if (batch || Date.now() - fs.statSync(batchDir(name)).mtimeMs > 600_000) fs.rmSync(batchDir(name), { recursive: true, force: true });
    } catch { /* gone */ }
  }
}

// ---------- the timer ----------
let running: Promise<void> | null = null;
/** Run now (after "Post now"), or join the run in progress and run once more after it. */
export function kick(): Promise<void> {
  const next = (running ?? Promise.resolve()).then(runDueSends).catch((err) => console.error(`[social] ${(err as Error)?.name ?? 'error'}`));
  running = next;
  void next.finally(() => { if (running === next) running = null; });
  return next;
}
let timer: ReturnType<typeof setInterval> | undefined;
export function ensureSocialSender(): void {
  if (timer) return;
  timer = setInterval(() => { if (!running) void kick(); }, env('SOCIAL_CHECK_MS', 60_000));
  timer.unref?.();
  void kick();
}
