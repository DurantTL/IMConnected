// The part of social posting (issue #284) that the post store needs: what is queued for a post. Only the database is
// used here, so social-store.ts can import it; the sending is in social-send.ts.
import { getDb } from './db';

/** Cancel what is still waiting. Returns how many; `code` says why (social-send-words.ts). */
export function cancelWaiting(postId: number | null, code: string): number {
  return Number(getDb().prepare(`UPDATE social_sends SET state = 'cancelled', code = ?, done_at = ? WHERE state = 'waiting'${postId === null ? '' : ' AND post_id = ?'}`)
    .run(code, Date.now(), ...(postId === null ? [] : [postId])).changes);
}
/** Is something going out now, or waiting for a person to say what happened? */
export const hasUnsettled = (postId: number): boolean =>
  !!getDb().prepare("SELECT 1 FROM social_sends WHERE post_id = ? AND state IN ('sending', 'unknown')").get(postId);
