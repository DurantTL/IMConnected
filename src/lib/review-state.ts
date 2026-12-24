// The review workflow's state machine (issue #179). Pure: no database, no imports. Who may do each thing is decided by
// src/lib/permissions.ts; this module only says which state follows from a state, an event and the kind of person.

export const REVIEW_STATES = ['draft', 'submitted', 'changes', 'approved'] as const;
export type ReviewState = (typeof REVIEW_STATES)[number];
export const REVIEW_LABEL: Record<ReviewState, string> = { draft: 'Draft', submitted: 'Waiting for review', changes: 'Changes requested', approved: 'Approved' };
/** The longest request-changes note, in characters. */
export const REVIEW_NOTE_MAX = 2000;

/**
 * The state a stored row is really in. An unknown value is 'submitted' (read only for its writer, never approved). An
 * approval is good only for the exact version it was given to (drafts.review_version = drafts.updated_at): anything that
 * moved the version without carrying the approval forward, including an older image after a rollback, ends it.
 */
export function readReviewState(stored: unknown, reviewVersion: unknown, version: unknown): ReviewState {
  if (stored === 'draft' || stored === 'changes') return stored;
  if (stored === 'approved' && reviewVersion != null && Number(reviewVersion) === Number(version)) return 'approved';
  return 'submitted';
}

/** A writer (someone who may not publish the draft) may change it only in these states. */
export const writerMayEdit = (state: unknown): boolean => state === 'draft' || state === 'changes';

/** 'writer' may edit the draft but not publish it where it is; 'reviewer' may publish it. */
export type Who = 'writer' | 'reviewer';
/** 'edit' is a change of content or schedule; 'move' is a change of primary section. */
export type ReviewEvent = 'submit' | 'withdraw' | 'request_changes' | 'approve' | 'edit' | 'move';
export type Refusal = 'review_state' | 'review_scheduled' | 'review_role';
export type Transition = { ok: true; state: ReviewState } | { ok: false; reason: Refusal };

const to = (state: ReviewState): Transition => ({ ok: true, state });
const no = (reason: Refusal): Transition => ({ ok: false, reason });

export function nextReviewState(state: ReviewState, event: ReviewEvent, who: Who, ctx: { scheduled?: boolean } = {}): Transition {
  switch (event) {
    case 'submit':
      // While a publish is scheduled nothing about the draft's review changes.
      if (ctx.scheduled) return no('review_scheduled');
      return state === 'draft' || state === 'changes' ? to('submitted') : no('review_state');
    case 'withdraw':
      if (who !== 'writer') return no('review_role');
      if (ctx.scheduled) return no('review_scheduled');
      return state === 'submitted' || state === 'approved' ? to('draft') : no('review_state');
    case 'request_changes':
    case 'approve':
      if (who !== 'reviewer') return no('review_role');
      if (state !== 'submitted' && state !== 'approved') return no('review_state');
      return to(event === 'approve' ? 'approved' : 'changes');
    case 'edit':
      // A reviewer's change keeps the state. Anyone else's ends an approval.
      return to(who !== 'reviewer' && state === 'approved' ? 'submitted' : state);
    case 'move':
      return to(state === 'approved' ? 'submitted' : state);
    default:
      return no('review_state');
  }
}
