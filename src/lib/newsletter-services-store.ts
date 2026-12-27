// Newsletter services (issue #276): the only reader and writer of `newsletter_targets` and `newsletter_drafts`, and the one
// place a draft is made or updated at a service. Nothing is ever sent or scheduled. Audit entries hold ids, the service and
// field names only: never a key, an address, an audience's name or a subject.
import { randomBytes } from 'node:crypto';
import { getDb } from './db';
import { audit } from './auth/audit';
import { tx } from './drafts';
import { adapterFor, adapters } from './newsletter-services';
import { connected, connection, draftsLink } from './newsletter-services/connect';
import { ServiceProblem, type Adapter, type Audience, type DraftMail, type Sender } from './newsletter-services/types';
import { byteSize, checklist, emailHtml, emailText, type Check } from './newsletter-email';
import { noMergeTags } from './newsletter-data';
import { emailContext, keepPictures, type Edition } from './newsletter-store';
import { siteUrl } from './draft-http';
import { redactSecrets } from './service-secrets';
import { shownName } from './last-change';

type Row = Record<string, unknown>;

export interface Target {
  group: string; service: string; audienceId: string; audienceName: string; senderId: string; senderName: string; version: number;
}
const toTarget = (r: Row): Target => ({
  group: String(r.group_key), service: String(r.service), audienceId: String(r.audience_id), audienceName: String(r.audience_name),
  senderId: String(r.sender_id), senderName: String(r.sender_name), version: Number(r.version),
});
export const targets = (): Target[] => (getDb().prepare('SELECT * FROM newsletter_targets').all() as Row[]).map(toTarget);
export const targetOf = (group: string): Target | null => {
  const r = getDb().prepare('SELECT * FROM newsletter_targets WHERE group_key = ?').get(group) as Row | undefined;
  return r ? toTarget(r) : null;
};
/** The group's own choice, else the default. */
export const targetFor = (group: string): Target | null => targetOf(group) ?? (group ? targetOf('') : null);

export const connectedServices = (): Adapter[] => adapters().filter(connected);

const said = (err: unknown): string => (err instanceof ServiceProblem ? redactSecrets(err.message) : 'Something went wrong while asking the service.');

/** The audiences and senders a service has now, or why they can't be read. */
export async function choicesOf(service: string): Promise<{ ok: true; audiences: Audience[]; senders: Sender[] } | { ok: false; error: string }> {
  const adapter = adapterFor(service);
  if (!adapter) return { ok: false, error: 'That service is not known.' };
  try {
    const c = connection(adapter);
    return { ok: true, audiences: await adapter.audiences(c), senders: await adapter.senders(c) };
  } catch (err) {
    return { ok: false, error: said(err) };
  }
}

/** Does the key work now? */
export async function checkService(adapter: Adapter): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    await adapter.check(connection(adapter));
    return { ok: true };
  } catch (err) {
    return { ok: false, error: said(err) };
  }
}

export type TargetResult = { ok: true } | { ok: false; status: number; error: string };

/** Save which service, audience and sender a group (or the default) uses, checked against the service as it is now. */
export async function saveTarget(group: string, service: string, audienceId: string, senderId: string, expected: number, userId: number, ip: string): Promise<TargetResult> {
  const got = await choicesOf(service);
  if (!got.ok) return { ok: false, status: 502, error: got.error };
  const audience = got.audiences.find((a) => a.id === audienceId), sender = got.senders.find((s) => s.id === senderId);
  if (!audience || !sender) return { ok: false, status: 400, error: `Choose an audience and a sender from the list. ${!audience ? 'The audience' : 'The sender'} you chose is not there.` };
  return tx((): TargetResult => {
    const now = targetOf(group);
    if ((now?.version ?? 0) !== expected) return { ok: false, status: 409, error: 'Someone else changed this choice first, so nothing was saved.' };
    getDb().prepare(`INSERT INTO newsletter_targets (group_key, service, audience_id, audience_name, sender_id, sender_name, version, updated_by, updated_at) VALUES (?,?,?,?,?,?,?,?,?)
      ON CONFLICT (group_key) DO UPDATE SET service = excluded.service, audience_id = excluded.audience_id, audience_name = excluded.audience_name, sender_id = excluded.sender_id, sender_name = excluded.sender_name, version = excluded.version, updated_by = excluded.updated_by, updated_at = excluded.updated_at`)
      .run(group, service, audience.id, audience.name, sender.id, sender.name === sender.email ? sender.email : `${sender.name} <${sender.email}>`, expected + 1, userId, Date.now());
    audit('newsletter.target_save', { userId, target: `newsletter_target:${group || 'default'}`, detail: { service, fields: ['service', 'audience', 'sender'] }, ip });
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

export type DraftState = 'sending' | 'made' | 'partial' | 'unknown' | 'closed';
export interface DraftRecord {
  service: string; label: string; remoteId: string; link: string; ref: string; state: DraftState; editionVersion: number;
  audienceName: string; senderName: string; madeBy: string; madeAt: number | null; draftsLink: string;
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
    service: String(r.service), label: adapter?.label ?? String(r.service), remoteId: String(r.remote_id), link: String(r.link) || list, ref: String(r.ref),
    state: state === 'sending' && Date.now() - Number(r.updated_at) > STALE_MS ? 'unknown' : state,
    editionVersion: Number(r.edition_version), audienceName: String(r.audience_name), senderName: String(r.sender_name),
    madeBy: shownName(r.by_name), madeAt: r.made_at == null ? null : Number(r.made_at), draftsLink: list,
  };
}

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

const set = (editionId: number, values: Record<string, string | number | null>) => {
  const keys = Object.keys(values);
  getDb().prepare(`UPDATE newsletter_drafts SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE edition_id = ?`).run(...keys.map((k) => values[k]), Date.now(), editionId);
};

/** The name of a draft at the service: the edition's own, and the reference it is found by. */
const draftName = (edition: Edition, ref: string) => `${noMergeTags(edition.name).slice(0, 60)} [${ref}]`;

/**
 * Make a draft of this saved edition at the chosen service, or update the one made before. The caller has checked that the
 * person may (newsletter.draft for this edition's group). One at a time per edition. When the answer is unclear nothing is
 * tried again by itself: the draft may exist, and it is looked for by its reference. `seen` is the reference of the draft the
 * person was shown ('' for none), so a form sent twice can't make two.
 */
export async function makeDraft(userId: number, edition: Edition, mode: MakeMode, seen: string, ip: string): Promise<MakeResult> {
  const no = (status: number, error: string): MakeResult => ({ ok: false, status, error });
  const target = targetFor(edition.group);
  const adapter = target && adapterFor(target.service);
  if (!target || !adapter) return no(400, 'No newsletter service is chosen yet. An administrator chooses one under Newsletter services.');
  const problems = mustFix(edition);
  if (problems.length) return no(400, `Put these right first: ${problems.map((p) => p.text).join(' ')}`);
  let c, audience: Audience | undefined, sender: Sender | undefined, html: string, text: string;
  try {
    c = connection(adapter);
    audience = (await adapter.audiences(c)).find((a) => a.id === target.audienceId);
    sender = (await adapter.senders(c)).find((s) => s.id === target.senderId);
    if (!audience) return no(409, `The audience “${target.audienceName}” is not in ${adapter.label} any more. Choose another under Newsletter services.`);
    if (!sender) return no(409, `The sender “${target.senderName}” is not in ${adapter.label} any more. Choose another under Newsletter services.`);
    const ctx = emailContext(edition);
    const doc = { subject: edition.subject, preview: edition.preview, data: edition.data };
    ({ html, text } = adapter.fill({ html: emailHtml(doc, ctx), text: emailText(doc, ctx) }, c));
  } catch (err) {
    return no(err instanceof ServiceProblem && err.kind === 'refused' ? 400 : 502, said(err));
  }

  const before = draftOf(edition.id);
  if (mode === 'update' && (!before || before.service !== adapter.id || !before.remoteId)) return no(409, 'There is no draft to update. Make a new one.');
  const ref = mode === 'update' ? before!.ref : `IMC-${randomBytes(4).toString('hex')}`;
  // One at a time: the claim and its check are one transaction.
  const claimed = tx(() => {
    const now = draftOf(edition.id);
    if (now?.state === 'sending' || (now?.ref ?? '') !== seen) return false;
    getDb().prepare(`INSERT INTO newsletter_drafts (edition_id, service, remote_id, link, ref, state, edition_version, audience_name, sender_name, made_by, made_at, updated_at) VALUES (?,?,?,?,?,'sending',?,?,?,?,NULL,?)
      ON CONFLICT (edition_id) DO UPDATE SET service = excluded.service, remote_id = excluded.remote_id, link = excluded.link, ref = excluded.ref, state = 'sending', edition_version = excluded.edition_version, audience_name = excluded.audience_name, sender_name = excluded.sender_name, updated_at = excluded.updated_at`)
      .run(edition.id, adapter.id, mode === 'update' ? before!.remoteId : '', mode === 'update' ? before!.link : '', ref, mode === 'update' ? before!.editionVersion : edition.version, audience!.name, target.senderName, userId, Date.now());
    return true;
  });
  if (!claimed) return no(409, 'A draft of this edition was made, or is being made, since you opened this. Look at what it says now before trying again.');
  // Its pictures may now be in an email, so they stay.
  keepPictures(edition.id);

  const mail: DraftMail = {
    ref, name: draftName(edition, ref), subject: noMergeTags(edition.subject), preview: noMergeTags(edition.preview), html, text, audience, sender,
  };
  let id = mode === 'update' ? before!.remoteId : '';
  const done = (state: DraftState, link: string) => tx(() => {
    set(edition.id, { state, remote_id: id, link, made_by: userId, made_at: Date.now(), edition_version: edition.version, audience_name: audience!.name, sender_name: target.senderName });
    if (state === 'made') audit(mode === 'update' ? 'newsletter.draft_update' : 'newsletter.draft_create', { userId, target: `newsletter:${edition.id}`, detail: { service: adapter.id }, ip });
  });
  try {
    const made = mode === 'update'
      ? await adapter.update(c, id, mail)
      : await adapter.create(c, mail, (got) => { id = got; set(edition.id, { remote_id: got }); });
    id = made.id;
    done('made', made.link);
    return { ok: true };
  } catch (err) {
    const kind = err instanceof ServiceProblem ? err.kind : 'unknown';
    const why = said(err);
    if (mode === 'update') {
      // It is where it was: certainly not changed, or maybe half changed.
      if (kind === 'not_draft' || kind === 'gone') { set(edition.id, { state: 'closed' }); return no(409, `${why} Nothing was changed. You can make a new draft.`); }
      set(edition.id, { state: kind === 'unknown' ? 'partial' : before!.state });
      return no(kind === 'unknown' ? 502 : 400, kind === 'unknown' ? `${why} The draft may be only partly updated. Press “Update the draft” again.` : `${why} The draft was not changed.`);
    }
    if (id) {
      done('partial', draftsLink(adapter));
      return no(502, `${adapter.label} made the draft but did not take everything: ${why} Press “Update the draft” to finish it.`);
    }
    if (kind !== 'unknown') {
      // Nothing was made: leave things as they were.
      tx(() => {
        if (!before) getDb().prepare('DELETE FROM newsletter_drafts WHERE edition_id = ?').run(edition.id);
        else set(edition.id, { service: before.service, remote_id: before.remoteId, link: before.link, ref: before.ref, state: before.state, edition_version: before.editionVersion, audience_name: before.audienceName, sender_name: before.senderName });
      });
      return no(400, `${why} No draft was made.`);
    }
    set(edition.id, { state: 'unknown' });
    const found = await lookFor(edition.id);
    return no(502, found ? `${why} A draft with this edition’s reference is in ${adapter.label}. Check it, or press “Update the draft” so it has everything.` : `${why} A draft may or may not have been made. Look in ${adapter.label} for one named with ${ref} before making another.`);
  }
}

/** Look for a draft that may have been made, by its reference. True when it is there. */
export async function lookFor(editionId: number): Promise<boolean> {
  const now = draftOf(editionId);
  const adapter = now && adapterFor(now.service);
  if (!now || !adapter || now.state === 'sending') return false;
  try {
    const hit = await adapter.find(connection(adapter), now.ref);
    if (!hit) return false;
    set(editionId, { state: 'partial', remote_id: hit.id, link: hit.link });
    return true;
  } catch {
    return false;
  }
}
