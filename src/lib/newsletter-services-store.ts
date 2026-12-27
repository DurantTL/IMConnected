// Newsletter services (issue #276): the only reader and writer of `newsletter_targets` and `newsletter_drafts`, and the one
// place a draft is made or updated at a service. Nothing is ever sent or scheduled. Audit entries hold ids, the service and
// field names only: never a key, an address, an audience's name or a subject.
// The numbers a service gives its audiences and drafts mean something else in another account, so each choice and draft
// record notes the account it belongs to, and the account is asked for again before any of them is used.
import { createHash, randomBytes } from 'node:crypto';
import { getDb } from './db';
import { audit } from './auth/audit';
import { tx } from './drafts';
import { adapterFor, adapters } from './newsletter-services';
import { connected, connection, draftsLink, ownSenderName } from './newsletter-services/connect';
import { ServiceProblem, type Adapter, type Audience, type Connection, type DraftMail, type Sender } from './newsletter-services/types';
import { byteSize, checklist, emailHtml, emailText, type Check } from './newsletter-email';
import { noMergeTags } from './newsletter-data';
import { emailContext, getEdition, keepPicturesOf, type Edition } from './newsletter-store';
import { loadActor } from './draft-access';
import { can, mayDraftNewsletter } from './permissions';
import { siteUrl } from './draft-http';
import { redactSecrets, serviceVersion } from './service-secrets';
import { shownName } from './last-change';

type Row = Record<string, unknown>;

export interface Target {
  group: string; service: string; audienceId: string; audienceName: string; senderId: string; senderName: string; version: number;
  account: string;
  /** The connection, or a name there, changed since: nothing is made until someone chooses again. */
  again: boolean;
}
/** A sender as it is shown and stored. */
export const senderLabel = (x: Pick<Sender, 'name' | 'email'>): string => (x.name === x.email ? x.email : `${x.name} <${x.email}>`);
/** Where the name is the organization's own, it is today's: renaming the organization is not another sender. */
const senderNow = (r: Row): string => {
  const email = String(r.sender_id);
  return adapterFor(String(r.service))?.namedHere ? senderLabel({ name: ownSenderName() || email, email }) : String(r.sender_name);
};
const toTarget = (r: Row): Target => ({
  group: String(r.group_key), service: String(r.service), audienceId: String(r.audience_id), audienceName: String(r.audience_name),
  senderId: String(r.sender_id), senderName: senderNow(r), version: Number(r.version),
  account: String(r.account), again: r.again === 1,
});
export const targets = (): Target[] => (getDb().prepare('SELECT * FROM newsletter_targets').all() as Row[]).map(toTarget);
export const targetOf = (group: string): Target | null => {
  const r = getDb().prepare('SELECT * FROM newsletter_targets WHERE group_key = ?').get(group) as Row | undefined;
  return r ? toTarget(r) : null;
};
/** The group's own choice, else the default. */
export const targetFor = (group: string): Target | null => targetOf(group) ?? (group ? targetOf('') : null);

/** Stands for one choice as it is now: sent with the confirmation, so nothing else is made than what was confirmed. */
export const choiceMark = (t: Target): string =>
  createHash('sha256').update(JSON.stringify([t.group, t.version, t.service, t.account, t.audienceId, t.audienceName, t.senderId, t.senderName])).digest('base64url').slice(0, 22);

export const connectedServices = (): Adapter[] => adapters().filter(connected);

const said = (err: unknown): string => (err instanceof ServiceProblem ? redactSecrets(err.message) : 'Something went wrong while asking the service.');

/** Stands for the lists a person chose from, on this connection. The same number is another list in another account. */
const offerMark = (stamp: number, audiences: Audience[], senders: Sender[]): string =>
  createHash('sha256').update(JSON.stringify([stamp, audiences.map((a) => `${a.id}\n${a.name}`).sort(), senders.map((x) => `${x.id}\n${senderLabel(x)}`).sort()])).digest('base64url').slice(0, 22);

/** The audiences and senders a service has now, or why they can't be read. */
export async function choicesOf(service: string): Promise<{ ok: true; audiences: Audience[]; senders: Sender[]; offer: string } | { ok: false; error: string }> {
  const adapter = adapterFor(service);
  if (!adapter) return { ok: false, error: 'That service is not known.' };
  try {
    const c = connection(adapter);
    const audiences = await adapter.audiences(c), senders = await adapter.senders(c);
    return { ok: true, audiences, senders, offer: offerMark(c.stamp, audiences, senders) };
  } catch (err) {
    return { ok: false, error: said(err) };
  }
}

/** Which account this connection is in: the service's own id, or what stands for the key where it has none. */
async function accountOf(adapter: Adapter, c: Connection): Promise<string> {
  const id = await adapter.check(c);
  if (id) return `id:${id}`;
  if (adapter.noAccountId && c.mark) return `key:${c.mark}`;
  throw new ServiceProblem('unknown', `${adapter.label} did not say which account this is.`);
}

/**
 * The service is now in `account` (null: disconnected). Choices made in another one are marked "choose again" and drafts
 * made there are left: they stay as history and can't be updated. Inside the caller's transaction. True when any changed.
 */
function settle(service: string, account: string | null, userId: number, ip: string): boolean {
  const db = getDb(), now = Date.now(), here = account ?? '';
  const n = Number(db.prepare('UPDATE newsletter_targets SET again = 1, version = version + 1, updated_at = ? WHERE service = ? AND again = 0 AND (? OR account <> ?)').run(now, service, account === null ? 1 : 0, here).changes)
    + Number(db.prepare("UPDATE newsletter_drafts SET state = 'left', updated_at = ? WHERE service = ? AND state <> 'left' AND (? OR account <> ?)").run(now, service, account === null ? 1 : 0, here).changes);
  if (n) audit('newsletter.choose_again', { userId, target: `service:${service}`, detail: { service }, ip });
  return n > 0;
}

/** Does the key work now, and is it still the same account? `changed`: something must be chosen again. */
export async function checkService(adapter: Adapter, userId: number, ip: string): Promise<{ ok: true; changed: boolean } | { ok: false; error: string }> {
  try {
    const c = connection(adapter), account = await accountOf(adapter, c);
    return { ok: true, changed: tx(() => serviceVersion(adapter.id) === c.stamp && settle(adapter.id, account, userId, ip)) };
  } catch (err) {
    return { ok: false, error: said(err) };
  }
}

/**
 * After a key was saved, a sign-in or a removal. When the service can't be asked nothing is marked yet: no draft can be
 * made or updated without asking it first, and that marks what belongs to another account.
 */
export async function connectionChanged(adapter: Adapter, removed: boolean, userId: number, ip: string): Promise<boolean> {
  if (removed && !connected(adapter)) return tx(() => settle(adapter.id, null, userId, ip));
  const used = getDb().prepare("SELECT 1 FROM newsletter_targets WHERE service = ?1 AND again = 0 UNION ALL SELECT 1 FROM newsletter_drafts WHERE service = ?1 AND state <> 'left' LIMIT 1").get(adapter.id);
  if (!used || !connected(adapter)) return false;
  const out = await checkService(adapter, userId, ip);
  return out.ok && out.changed;
}

/** `lists`: what the person chose from is not what is there now, so nothing they picked may be filled in again. */
export type TargetResult = { ok: true } | { ok: false; status: number; error: string; lists?: true };

/** Save which service, audience and sender a group (or the default) uses, checked against the service as it is now. */
export async function saveTarget(group: string, service: string, audienceId: string, senderId: string, offer: string, expected: number, userId: number, ip: string): Promise<TargetResult> {
  const adapter = adapterFor(service);
  if (!adapter) return { ok: false, status: 400, error: 'That service is not known.' };
  let account: string, stamp: number, audience: Audience | undefined, sender: Sender | undefined, seen: boolean;
  try {
    const c = connection(adapter);
    stamp = c.stamp;
    account = await accountOf(adapter, c);
    const audiences = await adapter.audiences(c), senders = await adapter.senders(c);
    seen = offer === offerMark(stamp, audiences, senders);
    audience = audiences.find((a) => a.id === audienceId);
    sender = senders.find((x) => x.id === senderId);
  } catch (err) {
    return { ok: false, status: 502, error: said(err) };
  }
  if (!seen) return { ok: false, status: 409, lists: true, error: `The connection to ${adapter.label}, or its audiences and senders, changed since this page was opened, so nothing was saved. Choose from the lists as they are now.` };
  if (!audience || !sender) return { ok: false, status: 400, error: `Choose an audience and a sender from the list. ${!audience ? 'The audience' : 'The sender'} you chose is not there.` };
  const { id, name } = audience, from = sender;
  return tx((): TargetResult => {
    if (!can(loadActor(userId), 'newsletter.connect')) return { ok: false, status: 403, error: 'You may not change this.' };
    const now = targetOf(group);
    if ((now?.version ?? 0) !== expected) return { ok: false, status: 409, error: 'Someone else changed this choice first, so nothing was saved.' };
    if (serviceVersion(service) !== stamp) return { ok: false, status: 409, lists: true, error: `The connection to ${adapter.label} was changed just now, so nothing was saved. Choose again.` };
    getDb().prepare(`INSERT INTO newsletter_targets (group_key, service, audience_id, audience_name, sender_id, sender_name, account, again, version, updated_by, updated_at) VALUES (?,?,?,?,?,?,?,0,?,?,?)
      ON CONFLICT (group_key) DO UPDATE SET service = excluded.service, audience_id = excluded.audience_id, audience_name = excluded.audience_name, sender_id = excluded.sender_id, sender_name = excluded.sender_name, account = excluded.account, again = 0, version = excluded.version, updated_by = excluded.updated_by, updated_at = excluded.updated_at`)
      .run(group, service, id, name, from.id, senderLabel(from), account, expected + 1, userId, Date.now());
    audit('newsletter.target_save', { userId, target: `newsletter_target:${group || 'default'}`, detail: { service, fields: ['service', 'audience', 'sender'] }, ip });
    settle(service, account, userId, ip);
    return { ok: true };
  });
}

export function removeTarget(group: string, expected: number, userId: number, ip: string): TargetResult {
  return tx((): TargetResult => {
    const now = targetOf(group);
    if (!now || now.version !== expected) return { ok: false, status: 409, error: 'Someone else changed this choice first, so nothing was changed.' };
    getDb().prepare('DELETE FROM newsletter_targets WHERE group_key = ?').run(group);
    audit('newsletter.target_remove', { userId, target: `newsletter_target:${group || 'default'}`, detail: { service: now.service }, ip });
    return { ok: true };
  });
}

// ---------- drafts ----------

/** 'closed': not a draft there any more. 'left': made in an account that is not connected now. */
export type DraftState = 'sending' | 'made' | 'partial' | 'unknown' | 'closed' | 'left';
export interface DraftRecord {
  service: string; label: string; remoteId: string; link: string; ref: string; state: DraftState; editionVersion: number;
  audienceName: string; senderName: string; madeBy: string; madeById: number | null; madeAt: number | null; draftsLink: string;
  account: string; attempt: number;
}
/** A draft being made longer than this was cut off (a restart), so whether it exists is not known. */
const STALE_MS = 2 * 60_000;

export function draftOf(editionId: number): DraftRecord | null {
  const r = getDb().prepare('SELECT d.*, u.name AS by_name FROM newsletter_drafts d LEFT JOIN users u ON u.id = d.made_by WHERE d.edition_id = ?').get(editionId) as Row | undefined;
  if (!r) return null;
  const adapter = adapterFor(String(r.service));
  const state = String(r.state) as DraftState;
  let list = '';
  try { list = adapter ? draftsLink(adapter) : ''; } catch { /* no link */ }
  return {
    service: String(r.service), label: adapter?.label ?? String(r.service), remoteId: String(r.remote_id), link: state === 'left' ? '' : String(r.link) || list, ref: String(r.ref),
    state: state === 'sending' && Date.now() - Number(r.updated_at) > STALE_MS ? 'unknown' : state,
    editionVersion: Number(r.edition_version), audienceName: String(r.audience_name), senderName: String(r.sender_name),
    madeBy: shownName(r.by_name), madeById: r.made_by == null ? null : Number(r.made_by), madeAt: r.made_at == null ? null : Number(r.made_at), draftsLink: list,
    account: String(r.account), attempt: Number(r.attempt),
  };
}

/** Nobody knows whether this draft was made: someone must have looked before another is. Also after a new key. */
export const mayExist = (d: { state: DraftState; madeAt: number | null } | null | undefined): boolean => !!d && (d.state === 'unknown' || (d.state === 'left' && !d.madeAt));

/** What must be put right before a draft is made at a service; the rest of the checklist is advice. */
export function mustFix(edition: Edition): Check[] {
  const ctx = emailContext(edition);
  const doc = { subject: edition.subject, preview: edition.preview, data: edition.data };
  return checklist(doc, ctx, byteSize(emailHtml(doc, ctx))).filter((c) => c.kind === 'subject' || c.kind === 'empty' || c.kind === 'link');
}

/** A sentence when the pictures can't show in an email: their addresses must be public and https. */
export function pictureWarning(): string {
  let u: URL;
  try { u = new URL(siteUrl()); } catch { return 'This site has no web address set, so pictures will not show in the email.'; }
  const local = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[::1\])/.test(u.hostname) || u.hostname.endsWith('.local') || !u.hostname.includes('.');
  return u.protocol === 'https:' && !local ? '' : 'This site is not on a public https address, so pictures will not show in the email.';
}

export type MakeMode = 'new' | 'update';
export type MakeResult = { ok: true } | { ok: false; status: number; error: string };

/**
 * The name of a draft at the service: the edition's own, and the reference it is found by. Constant Contact takes 80
 * characters, however it counts them, so the first part is 60 at most and never ends in half a character.
 */
const draftName = (edition: Edition, ref: string) => `${noMergeTags(edition.name).toWellFormed().slice(0, 60).replace(/[\uD800-\uDBFF]$/, '')} [${ref}]`;

/** The email as this service is given it. */
function filled(adapter: Adapter, c: Connection, edition: Edition): { html: string; text: string } {
  const ctx = emailContext(edition), doc = { subject: edition.subject, preview: edition.preview, data: edition.data };
  return adapter.fill({ html: emailHtml(doc, ctx), text: emailText(doc, ctx) }, c);
}

/** A sentence when the service may not take an email this large, for the confirmation. */
export function sizeWarning(adapter: Adapter, edition: Edition): string {
  if (!adapter.sizeNote) return '';
  try { return adapter.sizeNote(filled(adapter, connection(adapter), edition).html); } catch { return ''; }
}

/** One attempt at a draft. Every write after a request goes through here, so it only lands on that attempt. */
interface Attempt { edition: number; ref: string; attempt: number; state: DraftState }
function write(at: Attempt, values: Record<string, string | number | null>): boolean {
  const keys = Object.keys(values);
  return getDb().prepare(`UPDATE newsletter_drafts SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE edition_id = ? AND ref = ? AND attempt = ? AND state = ?`)
    .run(...keys.map((k) => values[k]), Date.now(), at.edition, at.ref, at.attempt, at.state).changes === 1;
}

/** What the person was shown and said yes to. */
export interface Confirmed {
  /** The reference of the draft they were shown ('' for none), so a form sent twice can't make two. */
  seen: string;
  /** choiceMark() of the choice they were shown. */
  choice: string;
}
const CHOICE_CHANGED = 'The audience or sender for this edition was changed since you were asked, so nothing was made. Look at what it says now and try again.';

/**
 * Make a draft of this saved edition at the chosen service, or update the one made before. One at a time per edition. The
 * service is asked several things first, which can take a while, so what the person may do, the edition, the choice they
 * confirmed and the connection are all looked at again in the transaction that claims the draft. When the answer is unclear
 * nothing is tried again by itself: the draft may exist, and it is looked for by its reference.
 */
export async function makeDraft(userId: number, edition: Edition, mode: MakeMode, confirmed: Confirmed, ip: string): Promise<MakeResult> {
  const no = (status: number, error: string): MakeResult => ({ ok: false, status, error });
  const target = targetFor(edition.group);
  const adapter = target && adapterFor(target.service);
  if (!target || !adapter) return no(400, 'No newsletter service is chosen yet. An administrator chooses one under Newsletter services.');
  const problems = mustFix(edition);
  if (problems.length) return no(400, `Put these right first: ${problems.map((p) => p.text).join(' ')}`);
  const chooseAgain = (why: string) => no(409, `${why} Nothing was made. An administrator chooses the audience and sender again under Newsletter services.`);
  if (target.again) return chooseAgain(`The connection to ${adapter.label}, or a name there, changed since the audience and sender were chosen.`);
  const choice = choiceMark(target);
  if (confirmed.choice !== choice) return no(409, CHOICE_CHANGED);

  let c: Connection, account: string, audience: Audience | undefined, sender: Sender | undefined, html: string, text: string;
  try {
    c = connection(adapter);
    account = await accountOf(adapter, c);
    if (account !== target.account) {
      tx(() => { if (serviceVersion(adapter.id) === c.stamp) settle(adapter.id, account, userId, ip); });
      return chooseAgain(`${adapter.label} is connected to another account since the audience and sender were chosen.`);
    }
    audience = (await adapter.audiences(c)).find((a) => a.id === target.audienceId);
    sender = (await adapter.senders(c)).find((x) => x.id === target.senderId);
    if (!audience) return no(409, `The audience “${target.audienceName}” is not in ${adapter.label} any more. Choose another under Newsletter services.`);
    if (!sender) return no(409, `The sender “${target.senderName}” is not in ${adapter.label} any more. Choose another under Newsletter services.`);
    const renamed = audience.name !== target.audienceName ? 'audience' : senderLabel(sender) !== target.senderName ? 'sender' : '';
    if (renamed) {
      getDb().prepare('UPDATE newsletter_targets SET again = 1, version = version + 1, updated_at = ? WHERE group_key = ? AND version = ?').run(Date.now(), target.group, target.version);
      return chooseAgain(`The ${renamed} “${renamed === 'audience' ? target.audienceName : target.senderName}” has another name in ${adapter.label} now.`);
    }
    ({ html, text } = filled(adapter, c, edition));
  } catch (err) {
    return no(err instanceof ServiceProblem && err.kind === 'refused' ? 400 : 502, said(err));
  }

  const update = mode === 'update';
  // The claim, with everything it rests on, is one transaction.
  const claimed = tx((): { at: Attempt; before: DraftRecord | null } | MakeResult => {
    const actor = loadActor(userId), saved = getEdition(actor, edition.id);
    if (!saved || !mayDraftNewsletter(actor, saved.group)) return no(403, 'You may not make drafts of this edition any more, so nothing was made.');
    if (saved.version !== edition.version) return no(409, 'This edition was saved again since you were asked, so nothing was made. Check it and try again.');
    const now = targetFor(saved.group);
    if (!now || now.again || choiceMark(now) !== choice) return no(409, CHOICE_CHANGED);
    if (serviceVersion(adapter.id) !== c.stamp) return no(409, `The connection to ${adapter.label} was changed just now, so nothing was made. Try again.`);
    const before = draftOf(edition.id);
    if (before?.state === 'sending' || (before?.ref ?? '') !== confirmed.seen) return no(409, 'A draft of this edition was made, or is being made, since you opened this. Look at what it says now before trying again.');
    if (update && (!before || before.service !== adapter.id || before.account !== account || !before.remoteId || before.state === 'closed' || before.state === 'left')) return no(409, 'There is no draft to update. Make a new one.');
    const at: Attempt = { edition: edition.id, ref: update ? before!.ref : `IMC-${randomBytes(4).toString('hex')}`, attempt: (before?.attempt ?? 0) + 1, state: 'sending' };
    // An update keeps what the record says of the draft until the service has taken the new one.
    if (update) getDb().prepare("UPDATE newsletter_drafts SET state = 'sending', attempt = ?, updated_at = ? WHERE edition_id = ?").run(at.attempt, Date.now(), edition.id);
    else {
      getDb().prepare(`INSERT INTO newsletter_drafts (edition_id, service, remote_id, link, ref, account, attempt, state, edition_version, audience_name, sender_name, made_by, made_at, updated_at) VALUES (?,?,'','',?,?,?,'sending',?,?,?,?,NULL,?)
        ON CONFLICT (edition_id) DO UPDATE SET service = excluded.service, remote_id = '', link = '', ref = excluded.ref, account = excluded.account, attempt = excluded.attempt, state = 'sending', edition_version = excluded.edition_version, audience_name = excluded.audience_name, sender_name = excluded.sender_name, made_by = excluded.made_by, made_at = NULL, updated_at = excluded.updated_at`)
        .run(edition.id, adapter.id, at.ref, account, at.attempt, edition.version, target.audienceName, target.senderName, userId, Date.now());
    }
    return { at, before };
  });
  if ('ok' in claimed) return claimed;
  const { at, before } = claimed;

  const mail: DraftMail = {
    ref: at.ref, name: draftName(edition, at.ref), subject: noMergeTags(edition.subject), preview: noMergeTags(edition.preview), html, text, audience, sender,
  };
  // Whether anything that could change something there was asked at all.
  let asked = false, changed = false, id = update ? before!.remoteId : '';
  const watched: Connection = { ...c, send: (spec) => { if (spec.method !== 'GET') asked = true; return c.send(spec); } };
  const apart = `The connection to ${adapter.label}, or this edition’s draft, was changed while this was going on.`;
  /** The service has it, wholly or in part. Its pictures may now be in an email, so they stay. False when the record moved on. */
  const done = (state: DraftState, values: Record<string, string | number | null>) => tx(() => {
    keepPicturesOf(edition.id, edition.data);
    if (state === 'made') audit(update ? 'newsletter.draft_update' : 'newsletter.draft_create', { userId, target: `newsletter:${edition.id}`, detail: { service: adapter.id }, ip });
    return write(at, { state, ...values });
  });
  const now = { made_by: userId, edition_version: edition.version, audience_name: target.audienceName, sender_name: target.senderName };
  try {
    const made = update
      ? await adapter.update(watched, id, mail, () => { changed = true; })
      : await adapter.create(watched, mail, (got) => { id = got; write(at, { remote_id: got }); });
    if (!done('made', { ...now, remote_id: made.id, link: made.link, made_at: Date.now() })) return no(409, `${apart} The draft named with ${at.ref} was ${update ? 'updated' : 'made'} in the account that was connected then. Look at it there.`);
    return { ok: true };
  } catch (err) {
    const kind = err instanceof ServiceProblem ? err.kind : 'unknown';
    const why = said(err);
    if (update) {
      if (changed || (kind === 'unknown' && asked)) {
        if (!done('partial', {})) return no(409, `${why} ${apart} The draft named with ${at.ref} may be only partly updated in the account that was connected then.`);
        return no(502, changed ? `${why} The draft is partly updated: it has the new words, but not everything else. Press “Update the draft” to finish it.` : `${why} The draft may be only partly updated. Press “Update the draft” again.`);
      }
      const closed = kind === 'not_draft' || kind === 'gone';
      write(at, { state: closed ? 'closed' : before!.state });
      return closed ? no(409, `${why} Nothing was changed. You can make a new draft.`) : no(kind === 'unknown' ? 502 : 400, `${why} The draft was not changed.`);
    }
    if (id) {
      if (!done('partial', { ...now, remote_id: id, link: draftsLink(adapter), made_at: Date.now() })) return no(409, `${why} ${apart} An unfinished draft named with ${at.ref} is in the account that was connected then.`);
      return no(502, `${adapter.label} made the draft but did not take everything: ${why} Press “Update the draft” to finish it.`);
    }
    if (kind !== 'unknown') {
      // Nothing was made: leave things as they were.
      if (!before) getDb().prepare("DELETE FROM newsletter_drafts WHERE edition_id = ? AND ref = ? AND attempt = ? AND state = 'sending'").run(edition.id, at.ref, at.attempt);
      else write(at, { service: before.service, remote_id: before.remoteId, link: before.link, ref: before.ref, account: before.account, state: before.state, edition_version: before.editionVersion, audience_name: before.audienceName, sender_name: before.senderName, made_by: before.madeById, made_at: before.madeAt });
      return no(400, `${why} No draft was made.`);
    }
    if (!done('unknown', { made_by: userId, made_at: null })) return no(502, `${why} ${apart} A draft named with ${at.ref} may have been made in the account that was connected then.`);
    const found = await lookFor(edition.id, userId, ip);
    return no(502, found ? `${why} A draft with this edition’s reference is in ${adapter.label}. Check it, or press “Update the draft” so it has everything.` : `${why} A draft may or may not have been made. Look in ${adapter.label} for one named with ${at.ref} before making another.`);
  }
}

/** Look for a draft that may have been made, by its reference and in the account it was asked for. True when it is there. */
export async function lookFor(editionId: number, userId: number, ip: string): Promise<boolean> {
  const now = draftOf(editionId);
  const adapter = now && adapterFor(now.service);
  if (!now || !adapter || now.state !== 'unknown') return false;
  // One cut off while it was being made still says so in the table.
  const state = (getDb().prepare('SELECT state FROM newsletter_drafts WHERE edition_id = ?').get(editionId) as Row | undefined)?.state as DraftState;
  try {
    const c = connection(adapter), account = await accountOf(adapter, c);
    if (account !== now.account) {
      tx(() => { if (serviceVersion(adapter.id) === c.stamp) settle(adapter.id, account, userId, ip); });
      return false;
    }
    const hit = await adapter.find(c, now.ref);
    if (!hit) return false;
    return tx(() => {
      const saved = getEdition(loadActor(userId), editionId);
      if (!saved || !write({ edition: editionId, ref: now.ref, attempt: now.attempt, state }, { state: 'partial', remote_id: hit.id, link: hit.link })) return false;
      keepPicturesOf(editionId, saved.data);
      return true;
    });
  } catch {
    return false;
  }
}
