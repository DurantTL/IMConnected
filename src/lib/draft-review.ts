// The review workflow's actions (issue #179): submit, withdraw, request changes, approve. Each one is a person's action on
// one draft: version-checked, permission-checked and audited in one transaction (ids only, never the note's text). None
// of them publishes or schedules anything.
import { forgetApprovals, noteApproval } from './publishing';
import { getDb } from './db';
import { audit } from './auth/audit';
import { fail, getDraft, isEditable, listPhotos, setReviewState, tx, type OpResult } from './drafts';
import { loadActor, loadDraftItem } from './draft-access';
import { can } from './permissions';
import { nextReviewState, REVIEW_NOTE_MAX } from './review-state';
import { draftProblems } from './story-publish';
import type { ErrorCode } from './messages';
import { forgetReviewMail, sendWorkflowMail } from './workflow-mail';

export type ReviewAction = 'submit' | 'withdraw' | 'request_changes' | 'approve';
export type ReviewResult = (OpResult & { unscheduled?: boolean }) & { missing?: ErrorCode[] };

/** True when the newest change to the draft (its updated_at) was one of the review steps, read from their audit entries. */
export function lastChangeWasReviewStep(id: number, updatedAt: number): boolean {
  const last = getDb()
    .prepare("SELECT MAX(at) AS at FROM audit_log WHERE target = ? AND action IN ('draft.submit', 'draft.withdraw', 'draft.request_changes', 'draft.approve')")
    .get(`draft:${id}`) as { at: number | null };
  // The entry is written in the step's own transaction, within a millisecond or so of the version it set.
  return last.at !== null && last.at >= updatedAt - 5;
}

export function changeReview(id: number, expected: number, userId: number, action: ReviewAction, ip: string, note = ''): ReviewResult {
  // Who to tell, set only when this action really moved the draft to a new step (approving an approved draft tells nobody).
  let tell: 'review' | 'changes' | 'approved' | null = null;
  const result = tx((): ReviewResult => {
    const cur = getDraft(id);
    const actor = loadActor(userId), item = loadDraftItem(id);
    if (!cur || !item || !can(actor, 'draft.view', item)) return fail('invalid', 'draft_gone');
    if (!can(actor, `draft.${action}`, item)) return fail('forbidden', item.off ? 'feature_off' : 'not_allowed');
    if (!isEditable(cur)) return fail('locked', 'closed');
    if (cur.modulesUnreadable && (action === 'submit' || action === 'approve')) return fail('invalid', 'modules_newer');
    if (cur.updatedAt !== expected) return fail('conflict', 'conflict');
    const next = nextReviewState(cur.reviewState, action, can(actor, 'draft.publish', item) ? 'reviewer' : 'writer', { scheduled: item.scheduled });
    if (!next.ok) return fail('invalid', next.reason);
    const text = action === 'request_changes' ? note.replace(/\r\n?/g, '\n').trim() : '';
    if (action === 'request_changes' && !text) return fail('invalid', 'review_note_required');
    if (text.length > REVIEW_NOTE_MAX) return fail('invalid', 'review_note_long');
    const now = Date.now();
    const version = Math.max(now, expected + 1);
    // A review step changes no content. updated_by stays the last content changer while a publish is scheduled (the scheduler
    // judges that person, issue #178) and on a draft linked to a story (unpublish judges it for Featured). Otherwise it is
    // set, which also marks the draft as touched so the AI agent can no longer update it.
    getDb().prepare('UPDATE drafts SET translation_checked_version = CASE WHEN translation_checked_version = updated_at THEN ? ELSE translation_checked_version END, updated_at = ?, updated_by = CASE WHEN publish_at IS NULL AND slug IS NULL THEN ? ELSE updated_by END WHERE id = ?').run(version, version, userId, id);
    setReviewState(id, next.state, next.state === 'approved' ? version : null);
    // Issue #304: who approved it, for "a second person must approve".
    if (action === 'approve') noteApproval(id, userId);
    else if (action !== 'submit') forgetApprovals(id);
    let unscheduled = false;
    if (action === 'request_changes') {
      getDb().prepare('UPDATE drafts SET review_note = ?, review_note_by = ?, review_note_at = ? WHERE id = ?').run(text, userId, now, id);
      if (cur.publishAt !== null) {
        getDb().prepare('UPDATE drafts SET publish_at = NULL, publish_at_by = NULL, publish_claimed_at = NULL, publish_fail_count = 0, publish_error = NULL, publish_error_at = NULL, updated_by = CASE WHEN slug IS NULL THEN ? ELSE updated_by END WHERE id = ?').run(userId, id);
        audit('draft.unschedule', { userId, target: `draft:${id}`, detail: { reason: 'changes_requested', was: new Date(cur.publishAt).toISOString() }, ip });
        unscheduled = true;
      }
    }
    audit(`draft.${action}`, { userId, target: `draft:${id}`, ip });
    if (next.state !== cur.reviewState) tell = action === 'submit' ? 'review' : action === 'request_changes' ? 'changes' : action === 'approve' ? 'approved' : null;
    return { ok: true, updatedAt: version, ...(unscheduled ? { unscheduled } : {}) };
  });
  // Issue #181: only after the commit, never awaited, never able to fail the action.
  if (result.ok && (action === 'request_changes' || action === 'approve')) forgetReviewMail(id);
  if (result.ok && tell) sendWorkflowMail(tell, id, userId);
  return result;
}

/**
 * Send a draft for review after the same completeness check as publishing. The check reads the saved draft; the version
 * check inside changeReview refuses if it changed meanwhile.
 */
export async function submitForReview(id: number, expected: number, userId: number, ip: string): Promise<ReviewResult> {
  const draft = getDraft(id);
  // Anything about rights, version or step is changeReview's to answer; only a draft this person may submit is checked.
  if (draft && draft.updatedAt === expected && isEditable(draft) && !draft.modulesUnreadable && can(loadActor(userId), 'draft.submit', loadDraftItem(id))) {
    // Issue #271: a machine translation waits for its check until publishing, not review (the checker is often the reviewer).
    const missing = (await draftProblems(draft, listPhotos(id))).filter((c) => c !== 'translation_unchecked');
    if (missing.length) return { ...fail('invalid', 'review_incomplete'), missing };
  }
  return changeReview(id, expected, userId, 'submit', ip);
}
