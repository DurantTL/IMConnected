// Publishing rules (issue #304): the one module that reads the publishing_rules row, and the one place that decides whether
// a draft, a Studio story or a live story may be published under them. Publish, schedule, the scheduler, bulk actions,
// Studio and every screen that lists problems ask here; the publish transaction asks again. It reads through the server's
// own connection with no cache, so inside a transaction it sees the rules as they are at that moment.
import { getDb } from './db';
import type { Draft } from './drafts';
import { loadActors } from './draft-access';
import { maySomehowPublish } from './permissions';
import { readReviewState } from './review-state';
import { NO_RULES, contentRuleCodes, needsAnotherPerson, readRulesRow, type PublishingRules, type RuleCode, type RuleContent } from './publishing-rules';

export const storedPublishing = () =>
  getDb().prepare('SELECT version, config, updated_by, updated_at FROM publishing_rules WHERE id = 1').get() as { version: number; config: string; updated_by: number | null; updated_at: number } | undefined;

let said = '';
/** The rules in force. No row, or an unreadable one, is every rule off, and is logged once. */
export function publishingRules(): PublishingRules {
  const row = storedPublishing();
  const rules = row ? readRulesRow(row.config) : null;
  if (rules) return rules;
  const state = row ? 'unreadable' : 'none';
  if (said !== state) {
    said = state;
    if (row) console.warn('[publishing-rules] the saved rules could not be read, so every rule is off. Save them again under Settings, Publishing.');
    else console.log('[publishing-rules] none saved: every rule is off.');
  }
  return NO_RULES;
}

export const contentProblems = (c: RuleContent): RuleCode[] => contentRuleCodes(publishingRules(), c);

/** What the rules say about a draft as stored; with `publisher`, whether they may publish it alone too. */
export function draftRuleCodes(draft: Pick<Draft, 'id' | 'dek' | 'storyBlocks' | 'announcement'>, photos: readonly { alt: string }[], publisher?: number): RuleCode[] {
  const out = contentProblems({ kind: draft.announcement?.kind, dek: draft.dek, photoAlts: photos.map((p) => p.alt), blocks: draft.storyBlocks });
  if (publisher !== undefined && secondPersonNeeded(draft.id, publisher)) out.push('second_person');
  return out;
}

const ids = (table: 'draft_authors' | 'draft_approvals', draftId: number): number[] =>
  (getDb().prepare(`SELECT user_id AS id FROM ${table} WHERE draft_id = ?`).all(draftId) as { id: number }[]).map((r) => Number(r.id));

/** May this person not publish (or schedule) this draft alone? False whenever the rule is off. */
export function secondPersonNeeded(draftId: number, publisher: number): boolean {
  if (!publishingRules().secondPerson) return false;
  const d = getDb().prepare('SELECT review_state AS s, review_version AS v, updated_at AS u FROM drafts WHERE id = ?').get(draftId) as { s: unknown; v: unknown; u: unknown } | undefined;
  return needsAnotherPerson(publisher, ids('draft_authors', draftId), ids('draft_approvals', draftId), !!d && readReviewState(d.s, d.v, d.u) === 'approved');
}

/** Approvals that count towards the rule (draft-review.ts: given by Approve, taken away by asking for changes). */
export function noteApproval(draftId: number, userId: number): void {
  getDb().prepare('INSERT OR IGNORE INTO draft_approvals (draft_id, user_id) VALUES (?, ?)').run(draftId, userId);
}
export function forgetApprovals(draftId: number): void {
  getDb().prepare('DELETE FROM draft_approvals WHERE draft_id = ?').run(draftId);
}
/** The draft was filled again from the live story: nothing in it is anyone's change. */
export function forgetAuthors(draftId: number): void {
  getDb().prepare('DELETE FROM draft_authors WHERE draft_id = ?').run(draftId);
  forgetApprovals(draftId);
}

/** Nobody but whoever alone changed it has approved it: an Approve button helps, even on a draft that reads "Approved". */
export function awaitsSecondPerson(draftId: number): boolean {
  const authors = ids('draft_authors', draftId);
  return authors.length === 1 && secondPersonNeeded(draftId, authors[0]);
}
/** Would `viewer` be held by the rule once they change the words? (Nobody else has changed it, so it would be theirs alone.) */
export const soleIfEdited = (draftId: number, viewer: number): boolean => publishingRules().secondPerson && ids('draft_authors', draftId).every((a) => a === viewer);

/** Who changed it last, for the sentence the rule is refused with: "you", or the one person's name. */
export function soleAuthorName(userId: number, viewer: number | null): string {
  if (userId === viewer) return 'you';
  return (getDb().prepare('SELECT name FROM users WHERE id = ?').get(userId) as { name: string } | undefined)?.name ?? 'one person';
}
export function secondPersonText(publisher: number, viewer: number | null): string {
  const who = soleAuthorName(publisher, viewer);
  const stuck = publisherCount() < 2 ? ' Nobody else can publish right now: an administrator can turn this rule off under Settings, Publishing.' : '';
  return `A second person has to approve this: only ${who} ${who === 'you' ? 'have' : 'has'} changed it. Ask another editor to approve it.${stuck}`;
}

/** Active, unpaused people who may publish something. */
export const publisherCount = (): number => loadActors().filter((a) => maySomehowPublish(a)).length;
