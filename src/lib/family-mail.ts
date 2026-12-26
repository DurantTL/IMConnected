// Tells the people who look after family notices that one arrived (issue #270): the kind and a link, never a name, the
// words or a contact. A failure never fails the notice. Those who turned off the new-submission email, or are in their
// quiet hours or have a daily summary for it, get none, not later either (the queue of held notices holds drafts only):
// Home, My work and the drafts list say how many are waiting (FamilyWaiting.astro).
import { ACTIVE_USERS, loadActors } from './draft-access';
import { can } from './permissions';
import { buildFamilyNotice, emailConfigured, postEmailBatch } from './email';
import { dressed, noticeSettings, orgAllows } from './notice-settings';
import { waits } from './notice-prefs';
import { siteUrl } from './draft-http';
import { KIND_INFO, type Kind } from './family-rules';

export async function notifyFamilyNotice(id: number, kind: Kind, env = process.env): Promise<{ sent: number; failed: number }> {
  if (!emailConfigured(env)) return { sent: 0, failed: 0 };
  const settings = noticeSettings();
  const to = loadActors<{ email: string }>(`${ACTIVE_USERS} AND u.notify_submissions = 1`, 'u.email')
    .filter((u) => can(u, 'family.manage') && orgAllows('family', u.roleId, settings) && !waits(u.id, 'submission'))
    .map((u) => u.email);
  if (!to.length) return { sent: 0, failed: 0 };
  const mail = dressed('family', buildFamilyNotice(KIND_INFO[kind].one, `${siteUrl()}/admin/family-notices/${id}`));
  return postEmailBatch(to.map((addr) => ({ to: addr, ...mail })), env, 'editorial');
}
