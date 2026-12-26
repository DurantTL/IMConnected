// Tells the editors who opted in that a story arrived. Only the title and church leave the database
// (never the submitter's name, email, phone or story text), and a failure never fails the submission.
import { getDb } from './db';
import { SECTIONS_SQL, loadDraftItem } from './draft-access';
import { can, type Actor } from './permissions';
import { buildBatchNotice, buildSubmissionNotice, postEmailBatch } from './email';

/**
 * Opted-in active people who may be told about new submissions, each with the drafts (of `draftIds`) they may open
 * (issue #177): a Contributor is never told about a submission, a section editor only about ones in their sections.
 */
export function notifyRecipients(draftIds: number[]): { email: string; draftIds: number[] }[] {
  const rows = getDb().prepare(`SELECT u.id, u.email, u.role, u.access, u.status, ${SECTIONS_SQL} FROM users u WHERE u.status = 'active' AND u.notify_submissions = 1 ORDER BY u.id`).all() as unknown as (Actor & { email: string })[];
  const items = draftIds.map((id) => ({ id, item: loadDraftItem(id) }));
  return rows
    .filter((u) => can(u, 'submission.notify'))
    .map((u) => ({ email: u.email, draftIds: items.filter((d) => can(u, 'draft.view', d.item)).map((d) => d.id) }))
    .filter((u) => u.draftIds.length > 0);
}

/** One email per opted-in active editor, sent as a single batch request. Returns counts only (addresses are never logged). */
export async function notifyEditorsOfSubmission(draft: { id: number; title: string; church: string; fromAgent?: boolean; kind?: 'story' | 'announcement' | 'event' }, env = process.env): Promise<{ sent: number; failed: number }> {
  let to: string[];
  try {
    to = notifyRecipients([draft.id]).map((r) => r.email);
  } catch {
    return { sent: 0, failed: 0 };
  }
  if (!to.length) return { sent: 0, failed: 0 };
  const site = (env.SITE_URL || 'https://stories.imadventist.org').replace(/\/+$/, '');
  const mail = buildSubmissionNotice(draft.title, draft.church, `${site}/admin/drafts/${draft.id}`, draft.fromAgent === true, draft.kind ?? 'story');
  // One batch request, one message per recipient (no BCC), so Resend's request rate limit isn't hit.
  return postEmailBatch(to.map((addr) => ({ to: addr, ...mail })), env, 'editorial');
}

/** One summary email per opted-in editor for a whole agent batch (titles and links only). Same opt-in and send path as above. */
export async function notifyEditorsOfBatch(items: { id: number; title: string }[], env = process.env): Promise<{ sent: number; failed: number }> {
  if (!items.length) return { sent: 0, failed: 0 };
  let to: ReturnType<typeof notifyRecipients>;
  try {
    to = notifyRecipients(items.map((i) => i.id));
  } catch {
    return { sent: 0, failed: 0 };
  }
  if (!to.length) return { sent: 0, failed: 0 };
  const site = (env.SITE_URL || 'https://stories.imadventist.org').replace(/\/+$/, '');
  return postEmailBatch(to.map((r) => ({ to: r.email, ...buildBatchNotice(items.filter((i) => r.draftIds.includes(i.id)), site) })), env, 'editorial');
}
