// The part of social posting (issue #284) that the post store needs: what is queued for a post. Only the database is
// used here, so social-store.ts can import it; the sending is in social-send.ts.
import { getDb } from './db';

/** Cancel what is still waiting for a post, or for one network of it. `code` says why (social-send-rules.ts). */
export function cancelWaiting(postId: number, code: string, network = ''): number {
  return Number(getDb().prepare(`UPDATE social_sends SET state = 'cancelled', code = ?, done_at = ? WHERE state = 'waiting' AND post_id = ?${network ? ' AND network = ?' : ''}`)
    .run(code, Date.now(), postId, ...(network ? [network] : [])).changes);
}
/** Is something going out now, or waiting for a person to say what happened? */
export const hasUnsettled = (postId: number): boolean =>
  !!getDb().prepare("SELECT 1 FROM social_sends WHERE post_id = ? AND state IN ('sending', 'unknown')").get(postId);
/** The one open posting of a network, if there is one. */
export const openState = (postId: number, network: string): 'waiting' | 'sending' | 'unknown' | null =>
  (getDb().prepare("SELECT state FROM social_sends WHERE post_id = ? AND network = ? AND state IN ('waiting', 'sending', 'unknown')").get(postId, network) as { state: 'waiting' | 'sending' | 'unknown' } | undefined)?.state ?? null;
/** The person looked and it is there. */
export const settlePosted = (postId: number, network: string, link: string): boolean =>
  getDb().prepare("UPDATE social_sends SET state = 'posted', link = ?, code = '', detail = '', done_at = ? WHERE post_id = ? AND network = ? AND state = 'unknown'").run(link, Date.now(), postId, network).changes > 0;
