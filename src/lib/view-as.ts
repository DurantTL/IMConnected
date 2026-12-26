// "See the dashboard as this role" (issue #245). A signed cookie says who is looking, in which session, at which role and
// sections, and until when. It only ever takes rights away: the person for each request is made again from their own
// current rights and the role's (permissions.ts viewingAs), nothing is stored in the session or the database, and the
// middleware refuses everything that is not a read while it is on.
import { createHash } from 'node:crypto';
import type { AstroCookies } from 'astro';
import { signToken, verifyToken } from './auth/secret';
import type { Session, SessionUser } from './auth/session';
import { can, sectionsOf, viewingAs } from './permissions';
import { currentGroups } from './groups';
import { getRole } from './roles';

export const VIEW_COOKIE = '__Host-imc_view';
export const VIEW_STOP_PATH = '/api/admin/view-as/stop';
/** Where every form on a page made in the view posts to: always refused, also from a tab left open after the view ended. */
export const VIEW_DEAD_PATH = '/admin/view-as/closed';
export const VIEW_MS = 30 * 60 * 1000;
const PURPOSE = 'see-as-role v1';
// The cookie outlasts the view on purpose (deadForms() is the other half): a button pressed on a page left open after it ended must still be refused once,
// not carried out with the viewer's own rights.
const options = { httpOnly: true, secure: true, sameSite: 'lax', path: '/' } as const;
const binding = (sessionId: string) => createHash('sha256').update(`see-as ${sessionId}`).digest('base64url');

export function startViewing(cookies: AstroCookies, user: SessionUser, session: Session, roleId: string, sections: readonly string[]): boolean {
  if (!can(user, 'roles.manage') || roleId === 'admin' || !getRole(roleId)) return false;
  const token = signToken(PURPOSE, { u: user.id, s: binding(session.id), r: roleId, x: [...sections], e: Date.now() + VIEW_MS });
  cookies.set(VIEW_COOKIE, token, { ...options, maxAge: 7 * 24 * 60 * 60 });
  return true;
}

/** The end of the tag that starts at `from` (just after its ">"), quoted values taken whole; -1 when it never ends. */
function tagEnd(html: string, from: number): number {
  for (let i = from + 1; i < html.length; i++) {
    const c = html[i];
    if (c === '>') return i + 1;
    if (c === '"' || c === "'") { i = html.indexOf(c, i + 1); if (i < 0) return -1; }
  }
  return -1;
}
const ATTRIBUTE = /([^\s=>"'\/]+)(?:(\s*=\s*)("[^"]*"|'[^']*'|[^\s>"']+))?/g;
const WRITES_TO = new Set(['formaction', 'data-save', 'data-save-then']);
/**
 * A page made in the view, with every form that changes something pointed at VIEW_DEAD_PATH (Stop and signing out
 * excepted). The page says nothing can be changed, so that has to stay true for as long as it is open, whatever the cookie
 * says by then.
 */
export function deadForms(html: string): string {
  // Read once from left to right, as a browser does: a comment, a script or style with its content, or one whole tag. So
  // nothing someone typed (a story title in a label, a search in its box) is ever read as an attribute or a tag, and hostile
  // text takes no longer than any other.
  const out: string[] = [];
  let kept = 0;
  for (let at = html.indexOf('<'); at >= 0; at = html.indexOf('<', at)) {
    if (html.startsWith('<!--', at)) { const end = html.indexOf('-->', at + 4); if (end < 0) break; at = end + 3; continue; }
    const name = /^[a-z][a-z0-9-]*/i.exec(html.slice(at + 1, at + 33))?.[0];
    if (!name) { at++; continue; }
    const end = tagEnd(html, at);
    if (end < 0) break;
    const tag = name.toLowerCase();
    if (tag === 'form' || tag === 'button' || tag === 'input') {
      out.push(html.slice(kept, at), `<${name}`, deadTag(tag, html.slice(at + 1 + name.length, end)));
      kept = end;
    }
    at = end;
    if (tag === 'script' || tag === 'style') {
      const close = tag === 'script' ? /<\/script/gi : /<\/style/gi;
      close.lastIndex = end;
      const found = close.exec(html);
      if (!found) break;
      at = found.index + 2;
    }
  }
  return out.join('') + html.slice(kept);
}

/** The rest of a form, button or input tag, from after its name. */
function deadTag(tag: string, rest: string): string {
  // The first of a repeated attribute counts, as in a browser.
  const found = new Map<string, string>();
  for (const [, key, , value = ''] of rest.matchAll(ATTRIBUTE)) if (!found.has(key.toLowerCase())) found.set(key.toLowerCase(), value.replace(/^(["'])([\s\S]*)\1$/, '$2'));
  const to = found.get('action');
  const dead = tag === 'form' && found.get('method')?.trim().toLowerCase() === 'post' && to !== VIEW_STOP_PATH && to !== '/api/admin/logout';
  const out = rest.replace(ATTRIBUTE, (attribute, key: string) => {
    const k = key.toLowerCase();
    return WRITES_TO.has(k) || (dead && k === 'action') ? `${key}="${VIEW_DEAD_PATH}"` : attribute;
  });
  return (dead && to === undefined ? ` action="${VIEW_DEAD_PATH}"` : '') + out;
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
  const actor = viewingAs(user, role, picked, currentGroups().map((g) => g.key));
  const seen = { ...user, ...actor, role: 'editor' as const, access: 'contributor', sections: [...(actor.sections as string[])] } as SessionUser;
  return { user: seen, roleName: role.name, sections: sectionsOf(seen) };
}
