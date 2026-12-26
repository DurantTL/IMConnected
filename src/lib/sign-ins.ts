// What My account shows about a person's own sign-ins (issue #246). Nothing new is stored for it: it is read from the
// activity log, and only the time, the method and the outcome are shown (never an address, IP or device).
import { createHash } from 'node:crypto';
import { getDb } from './db';

/** How a page names a session: one-way, so the session id is never put in a page. */
export const sessionRef = (sessionId: string): string => createHash('sha256').update(`imc-device\0${sessionId}`).digest('base64url').slice(0, 22);

export type SignInResult = 'in' | 'refused' | 'unfinished';
export const RESULT_TEXT: Record<SignInResult, string> = { in: 'Signed in', refused: 'Refused', unfinished: 'Second step not finished' };
export interface SignIn { at: number; method: string; result: SignInResult }

const PROVIDER: Record<string, string> = { google: 'Google', microsoft: 'Microsoft 365' };
const SECOND: Record<string, string> = { totp: 'authenticator app', recovery: 'recovery code', passkey: 'passkey' };
/** A second step finishes a first one recorded this shortly before. */
const PAIR_MS = 30 * 60 * 1000;

export function recentSignIns(userId: number, limit = 20): SignIn[] {
  const rows = (getDb()
    .prepare(
      `SELECT at, action, detail FROM audit_log WHERE user_id = ? AND action IN ('auth.password_ok', 'auth.oauth_login', 'auth.invite_accepted', 'auth.login', 'auth.login_failed', 'auth.2fa_failed', 'auth.passkey_failed', 'auth.passkey_counter_rejected', 'auth.oauth_failed')
       ORDER BY at DESC, id DESC LIMIT 200`,
    )
    .all(userId) as { at: number; action: string; detail: string | null }[]).reverse();
  const out: SignIn[] = [];
  let first: SignIn | null = null; // a first step still waiting for its second
  for (const r of rows) {
    let d: Record<string, unknown> = {};
    try { d = (r.detail && JSON.parse(r.detail)) || {}; } catch { /* shown without detail */ }
    const provider = PROVIDER[String(d.provider)];
    const add = (method: string, result: SignInResult): SignIn => {
      const entry = { at: r.at, method, result };
      out.push(entry);
      return entry;
    };
    if (r.action === 'auth.password_ok') first = add('Password', 'unfinished');
    else if (r.action === 'auth.oauth_login') first = add(provider ?? 'Work account', 'unfinished');
    else if (r.action === 'auth.invite_accepted') { if (!d.via) first = add('Invitation and password', 'unfinished'); }
    else if (r.action === 'auth.login') {
      const how = String(d.method);
      if (first && r.at - first.at <= PAIR_MS) {
        first.method = how === 'enrollment' ? `${first.method}, two-step sign-in set up` : `${first.method} and ${SECOND[how] ?? 'second step'}`;
        first.result = 'in';
        first.at = r.at;
        first = null;
      } else add(how === 'passkey' ? 'Passkey' : 'Two-step sign-in', 'in');
    } else if (r.action === 'auth.login_failed') add('Password', 'refused');
    // Without a first step waiting it was a wrong code for a sensitive change, not a sign-in.
    else if (r.action === 'auth.2fa_failed') { if (first && r.at - first.at <= PAIR_MS) add('Authenticator or recovery code', 'refused'); }
    else if (r.action === 'auth.oauth_failed') { if (d.intent !== 'link' && d.reason !== 'link_session') add(provider ?? 'Work account', 'refused'); }
    else if (d.purpose === 'login' || d.purpose === 'second_factor') add('Passkey', 'refused');
  }
  return out.sort((a, b) => b.at - a.at).slice(0, limit);
}
