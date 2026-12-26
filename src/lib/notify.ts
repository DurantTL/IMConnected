// Tells the editors who opted in that a story arrived. Only the title and church leave the database
// (never the submitter's name, email, phone or story text), and a failure never fails the submission.
import { ACTIVE_USERS, loadActors, loadDraftItem } from './draft-access';
import { can, type Actor } from './permissions';
import { buildBatchNotice, buildSubmissionNotice, emailConfigured, postEmailBatch } from './email';
import { dressed, noticeSettings, orgAllows } from './notice-settings';
import { enqueue, loadPrefs, sectionWanted, waits } from './notice-prefs';

/**
 * Opted-in active people who may be told about new submissions, each with the drafts (of `draftIds`) they may open
 * (issue #177): a Contributor is never told about a submission, a section editor only about ones in their sections.
 * The organization's choice of roles and a person's "only my sections" (issue #249) narrow it further.
 */
export function notifyRecipients(draftIds: number[]): { userId: number; email: string; draftIds: number[] }[] {
  const rows = loadActors<{ email: string }>(`${ACTIVE_USERS} AND u.notify_submissions = 1`, 'u.email');
  const items = draftIds.map((id) => ({ id, item: loadDraftItem(id) }));
  const settings = noticeSettings();
  return rows
    .filter((u) => can(u, 'submission.notify') && orgAllows('submission', u.roleId, settings))
    .map((u) => {
      const prefs = loadPrefs(u.id);
      return { userId: u.id, email: u.email, draftIds: items.filter((d) => can(u, 'draft.view', d.item) && sectionWanted(u.id, 'submission', d.item!.section, prefs)).map((d) => d.id) };
    })
    .filter((u) => u.draftIds.length > 0);
}

/** Those to email now. For anyone who reads a summary or is in quiet hours, the drafts wait in the queue (ids only). */
function sendNow(people: ReturnType<typeof notifyRecipients>, env: NodeJS.ProcessEnv): ReturnType<typeof notifyRecipients> {
  if (!emailConfigured(env)) return people;
  return people.filter((p) => {
    try {
      if (!waits(p.userId, 'submission')) return true;
      for (const id of p.draftIds) enqueue(p.userId, 'submission', id);
      return false;
    } catch {
      // Told now rather than never.
      console.error(`[notify] a notice for user ${p.userId} could not be kept for later`);
      return true;
    }
  });
}

/** One email per opted-in active editor, sent as a single batch request. Returns counts only (addresses are never logged). */
export async function notifyEditorsOfSubmission(draft: { id: number; title: string; church: string; fromAgent?: boolean; kind?: 'story' | 'announcement' | 'event' }, env = process.env): Promise<{ sent: number; failed: number }> {
  let to: string[];
  try {
    to = sendNow(notifyRecipients([draft.id]), env).map((r) => r.email);
  } catch {
    return { sent: 0, failed: 0 };
  }
  if (!to.length) return { sent: 0, failed: 0 };
  const site = (env.SITE_URL || 'https://stories.imadventist.org').replace(/\/+$/, '');
  const mail = dressed('submission', buildSubmissionNotice(draft.title, draft.church, `${site}/admin/drafts/${draft.id}`, draft.fromAgent === true, draft.kind ?? 'story'));
  // One batch request, one message per recipient (no BCC), so Resend's request rate limit isn't hit.
  return postEmailBatch(to.map((addr) => ({ to: addr, ...mail })), env, 'editorial');
}

/** One summary email per opted-in editor for a whole agent batch (titles and links only). Same opt-in and send path as above. */
export async function notifyEditorsOfBatch(items: { id: number; title: string }[], env = process.env): Promise<{ sent: number; failed: number }> {
  if (!items.length) return { sent: 0, failed: 0 };
  let to: ReturnType<typeof notifyRecipients>;
  try {
    to = sendNow(notifyRecipients(items.map((i) => i.id)), env);
  } catch {
    return { sent: 0, failed: 0 };
  }
  if (!to.length) return { sent: 0, failed: 0 };
  const site = (env.SITE_URL || 'https://stories.imadventist.org').replace(/\/+$/, '');
  return postEmailBatch(to.map((r) => ({ to: r.email, ...dressed('submission', buildBatchNotice(items.filter((i) => r.draftIds.includes(i.id)), site)) })), env, 'editorial');
}
