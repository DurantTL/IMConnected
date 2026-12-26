// "See the dashboard as this role" (issue #245). A signed cookie says who is looking, in which session, at which role and
// sections, and until when. It only ever takes rights away: the person for each request is made again from their own
// current rights and the role's (permissions.ts viewingAs), nothing is stored in the session or the database, and the
// middleware refuses everything that is not a read while it is on.
import { createHash } from 'node:crypto';
import type { AstroCookies } from 'astro';
import { signToken, verifyToken } from './auth/secret';
import type { Session, SessionUser } from './auth/session';
import { can, sectionsOf, viewingAs } from './permissions';
import { getRole } from './roles';

export const VIEW_COOKIE = '__Host-imc_view';
export const VIEW_STOP_PATH = '/api/admin/view-as/stop';
export const VIEW_MS = 30 * 60 * 1000;
const PURPOSE = 'see-as-role v1';
// The cookie outlasts the view on purpose: a button pressed on a page left open after it ended must still be refused once,
// not carried out with the viewer's own rights.
const options = { httpOnly: true, secure: true, sameSite: 'lax', path: '/' } as const;
const binding = (sessionId: string) => createHash('sha256').update(`see-as ${sessionId}`).digest('base64url');

export function startViewing(cookies: AstroCookies, user: SessionUser, session: Session, roleId: string, sections: readonly string[]): boolean {
  if (!can(user, 'roles.manage') || roleId === 'admin' || !getRole(roleId)) return false;
  const token = signToken(PURPOSE, { u: user.id, s: binding(session.id), r: roleId, x: [...sections], e: Date.now() + VIEW_MS });
  cookies.set(VIEW_COOKIE, token, { ...options, maxAge: 7 * 24 * 60 * 60 });
  return true;
}

export function stopViewing(cookies: AstroCookies): void {
  if (cookies.has(VIEW_COOKIE)) cookies.set(VIEW_COOKIE, '', { ...options, maxAge: 0 });
}

export interface Viewing { user: SessionUser; roleName: string; sections: string[] }

/** null: no view. 'ended': there was one for this person that no longer holds (the cookie is cleared). */
export function readViewing(cookies: AstroCookies, user: SessionUser, session: Session): Viewing | 'ended' | null {
  const raw = cookies.get(VIEW_COOKIE)?.value;
  if (!raw) return null;
  const v = verifyToken(PURPOSE, raw);
  // Another person's or another session's cookie (signed out and in again) is nothing to this one.
  if (!v || v.u !== user.id || v.s !== binding(session.id)) { stopViewing(cookies); return null; }
  const role = typeof v.r === 'string' && v.r !== 'admin' ? getRole(v.r) : null;
  if (!role || typeof v.e !== 'number' || v.e <= Date.now() || !can(user, 'roles.manage')) { stopViewing(cookies); return 'ended'; }
  const picked = Array.isArray(v.x) ? v.x.filter((k): k is string => typeof k === 'string') : [];
  const actor = viewingAs(user, role, picked);
  const seen = { ...user, ...actor, role: 'editor' as const, access: 'contributor', sections: [...(actor.sections as string[])] } as SessionUser;
  return { user: seen, roleName: role.name, sections: sectionsOf(seen) };
}
