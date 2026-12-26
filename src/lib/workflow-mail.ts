// "A draft needs you" emails (issue #181): sent for review, changes requested, approved, assigned. Each is one person's
// action on one draft. It is called only after that action's transaction has committed, never awaited by the request, and
// never throws. A message sent right away is not stored or queued across restarts. One held for a person's daily summary
// or quiet hours (issue #249) is queued as ids only (notice-prefs.ts) and judged again when it goes. Repeating an
// action (submit again, assign back and forth) doesn't repeat its email for 15 minutes. Each person gets their own message (no address is visible to another), one failure never stops the rest,
// and logs name the draft id and user id only.
import { getDb } from './db';
import { loadActor, loadDraftItem } from './draft-access';
import { activeSql } from './actor-sql';
import { can } from './permissions';
import { readReviewState } from './review-state';
import { buildWorkflowEmail, emailConfigured, postEmail, type WorkflowKind } from './email';
import { dressed, orgAllows } from './notice-settings';
import { enqueue, sectionWanted, waits } from './notice-prefs';

export type { WorkflowKind };

/** The users column holding each kind's on/off setting (fixed names, never taken from input). */
export const WORKFLOW_COLUMN: Record<WorkflowKind, string> = { review: 'notify_review', changes: 'notify_changes', approved: 'notify_approved', assigned: 'notify_assigned' };

/** Resend limits requests per second, shared with confirmations and invites a person is waiting on: one queued message a second. */
const GAP_MS = 1000;
/** The most messages waiting in each queue; beyond it (the email service is stuck) new actions are dropped and logged. */
const MAX_WAITING = 2000;
/** How long the same person is not told the same thing about the same draft again ('review' and 'assigned'). */
export const COOLDOWN_MS = 15 * 60 * 1000;

/** What was attempted lately, oldest first, so expired entries can be dropped from the front. In memory only. */
export function createCooldown(ms: number) {
  const at = new Map<string, number>();
  const prune = (now: number) => {
    for (const [key, t] of at) {
      if (now - t < ms) break;
      at.delete(key);
    }
  };
  return {
    has: (key: string, now = Date.now()) => (prune(now), at.has(key)),
    add(key: string, now = Date.now()) {
      prune(now);
      at.delete(key);
      at.set(key, now);
    },
    forget(prefix: string) {
      for (const key of at.keys()) if (key.startsWith(prefix)) at.delete(key);
    },
    drop: (key: string) => void at.delete(key),
    size: () => at.size,
  };
}

const cooldown = createCooldown(COOLDOWN_MS);
const limited = (kind: WorkflowKind) => kind === 'review' || kind === 'assigned';
const keyOf = (kind: WorkflowKind, draftId: number, userId: number) => `${kind}:${draftId}:${userId}`;

/** A reviewer answered (changes requested, or approved), so a later submission is news again. (Taking it back yourself is not.) */
export const forgetReviewMail = (draftId: number): void => cooldown.forget(`review:${draftId}:`);
/** The assignee handed it back, so being assigned it again is news to them. */
export const forgetAssignedMail = (draftId: number, userId: number): void => cooldown.drop(keyOf('assigned', draftId, userId));

/** A notice that waited and was no longer true when its time came was never told, so the same thing later is news. */
export const forgetHeld = (kind: string, draftId: number, userId: number): void => cooldown.drop(keyOf(kind as WorkflowKind, draftId, userId));

/** What someone does themselves is never told to them later: their own waiting copy goes. */
function dropOwn(kind: WorkflowKind, draftId: number, actorId: number): void {
  try {
    if (Number(getDb().prepare('DELETE FROM notice_queue WHERE user_id = ? AND kind = ? AND draft_id = ? AND claimed_at IS NULL').run(actorId, kind, draftId).changes)) forgetHeld(kind, draftId, actorId);
  } catch {
    console.error(`[workflow-mail] a waiting ${kind} notice for draft ${draftId} could not be removed`); // the others are still told
  }
}

interface Message { kind: WorkflowKind; draftId: number; userId: number; actorId: number; env: NodeJS.ProcessEnv }
// "Sent for review" can reach many people, so a message that concerns one person goes ahead of it.
const personal: Message[] = [];
const reviews: Message[] = [];
let sending = false;
let lastSend = 0;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * This person, if they should still get this email now: active, fully set up (has a second factor), opted in, not the one
 * who acted, allowed by the permission layer to open the draft as it is now (and for "review" to publish it), and the
 * draft still in the state the email talks about, the organization sending this kind to their role and their own "only
 * my sections" allowing it. Returns their address and the draft's title, or null.
 */
export function workflowRecipient(kind: WorkflowKind, draftId: number, userId: number, actorId: number): { to: string; title: string } | null {
  if (userId === actorId) return null;
  const db = getDb();
  const user = db
    .prepare(
      `SELECT u.email FROM users u WHERE u.id = ? AND ${activeSql('u')} AND u.${WORKFLOW_COLUMN[kind]} = 1
         AND (EXISTS (SELECT 1 FROM totp_credentials t WHERE t.user_id = u.id AND t.confirmed_at IS NOT NULL)
              OR EXISTS (SELECT 1 FROM passkeys k WHERE k.user_id = u.id))`,
    )
    .get(userId) as { email: string } | undefined;
  if (!user) return null;
  const actor = loadActor(userId), item = loadDraftItem(draftId);
  if (!actor || !item || !can(actor, 'draft.view', item)) return null;
  if (kind === 'review' && !can(actor, 'draft.publish', item)) return null;
  if (!orgAllows(kind, actor.role === 'admin' ? 'admin' : actor.roleId) || !sectionWanted(userId, kind, item.section)) return null;
  const d = db.prepare('SELECT title, status, review_state, review_version, updated_at, assignee_id FROM drafts WHERE id = ?').get(draftId) as
    | { title: string; status: string; review_state: string; review_version: number | null; updated_at: number; assignee_id: number | null }
    | undefined;
  if (!d) return null;
  const open = d.status === 'new' || d.status === 'in_review';
  const state = readReviewState(d.review_state, d.review_version, d.updated_at);
  if (kind === 'review' && !(open && state === 'submitted')) return null;
  if (kind === 'changes' && !(open && state === 'changes')) return null;
  if (kind === 'approved' && !((open && state === 'approved') || d.status === 'published')) return null;
  if (kind === 'assigned' && !(open && d.assignee_id === userId)) return null;
  return { to: user.email, title: d.title };
}

/** Who might get it; recipient() then decides for each. */
function candidates(kind: WorkflowKind, draftId: number, assigneeId: number | null): number[] {
  const db = getDb();
  if (kind === 'review') return (db.prepare(`SELECT u.id FROM users u WHERE ${activeSql('u')} ORDER BY u.id`).all() as { id: number }[]).map((r) => r.id);
  if (kind === 'assigned') return assigneeId === null ? [] : [assigneeId];
  // Form, agent and Studio drafts have no creator account.
  const row = db.prepare('SELECT created_by FROM drafts WHERE id = ?').get(draftId) as { created_by: number | null } | undefined;
  return row?.created_by == null ? [] : [row.created_by];
}

async function sendOne({ kind, draftId, userId, actorId, env }: Message): Promise<void> {
  // Decided again right before the message: rights, settings and the draft may have changed while others were sent.
  const who = workflowRecipient(kind, draftId, userId, actorId);
  if (!who) return;
  try {
    if (waits(userId, kind)) return hold(kind, draftId, userId); // their choice changed while others were sent
  } catch {
    // It can't be kept for later, so it goes now.
  }
  if (!firstTime(kind, draftId, userId)) return;
  lastSend = Date.now();
  const site = (env.SITE_URL || 'https://stories.imadventist.org').replace(/\/+$/, '');
  const res = await postEmail({ to: who.to, purpose: 'editorial', ...dressed(kind, buildWorkflowEmail(kind, who.title, `${site}/admin/drafts/${draftId}`)) }, env);
  // The hourly limit stopped it before anything was tried, so it may be sent as soon as there is room again.
  if (!res.sent && res.limited) cooldown.drop(keyOf(kind, draftId, userId));
  if (!res.sent) console.error(`[workflow-mail] ${kind} email for draft ${draftId} to user ${userId} was not sent: ${res.reason}`);
}

/** Takes the cooldown for this message: false when the same one was told them lately. */
function firstTime(kind: WorkflowKind, draftId: number, userId: number): boolean {
  if (!limited(kind)) return true;
  const key = keyOf(kind, draftId, userId);
  if (cooldown.has(key)) return false;
  cooldown.add(key);
  return true;
}

/** Keep it for their daily summary or the end of their quiet hours, under the same cooldown. */
function hold(kind: WorkflowKind, draftId: number, userId: number): void {
  if (!firstTime(kind, draftId, userId)) return;
  try {
    enqueue(userId, kind, draftId);
  } catch (err) {
    forgetHeld(kind, draftId, userId);
    throw err;
  }
}

async function drain(): Promise<void> {
  if (sending) return;
  sending = true;
  try {
    while (personal.length || reviews.length) {
      const wait = lastSend + GAP_MS - Date.now();
      if (wait > 0) await sleep(wait);
      // Chosen after the pause, so a personal message that arrived during it goes first.
      const next = (personal.shift() ?? reviews.shift())!;
      try {
        await sendOne(next);
      } catch {
        console.error(`[workflow-mail] ${next.kind} email for draft ${next.draftId} to user ${next.userId} failed unexpectedly`);
      }
    }
  } finally {
    sending = false;
  }
}

/**
 * Tell the right people about one committed action by `actorId` on a draft. `assigneeId` is for 'assigned' only. Returns at
 * once; does nothing when email is not configured.
 */
export function sendWorkflowMail(kind: WorkflowKind, draftId: number, actorId: number, assigneeId: number | null = null, env = process.env): void {
  if (!emailConfigured(env)) return;
  try {
    dropOwn(kind, draftId, actorId);
    // Chosen now, at the time of the action; each is checked again as their message goes out.
    const all = candidates(kind, draftId, assigneeId).filter((id) => workflowRecipient(kind, draftId, id, actorId) !== null);
    // One person's row that can't be read or written never stops the others: they are emailed now instead.
    const ids = all.filter((id) => {
      try {
        if (!waits(id, kind)) return true;
        hold(kind, draftId, id);
        return false;
      } catch {
        console.error(`[workflow-mail] ${kind} email for draft ${draftId} to user ${id} could not be kept for later`);
        return true;
      }
    });
    if (!ids.length) return;
    const queue = kind === 'review' ? reviews : personal;
    if (queue.length + ids.length > MAX_WAITING) {
      console.error(`[workflow-mail] too many emails waiting; the ${kind} email for draft ${draftId} was dropped`);
      return;
    }
    for (const userId of ids) queue.push({ kind, draftId, userId, actorId, env });
    void Promise.resolve().then(drain);
  } catch {
    console.error(`[workflow-mail] ${kind} email for draft ${draftId} could not be prepared`);
  }
}
