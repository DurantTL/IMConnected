// Connecting one Facebook Page and its linked Instagram account (issue #284): Facebook Login with the organization's own
// app. The sign-in's state lives in a signed ten-minute cookie bound to the person and their session, used once. Tokens are
// kept encrypted by service-secrets.ts and are never shown. A check only reads.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { AstroCookies } from 'astro';
import { signToken, verifyToken } from '../auth/secret';
import { audit } from '../auth/audit';
import { rememberSecret, serviceDef, serviceValue, serviceVersion, storeHidden } from '../service-secrets';
import { siteUrl } from '../draft-http';
import { MetaProblem, call, dialogUrl, idOf, nameOf } from './api';

export const META_COOKIE = '__Host-imc_meta';
export const META_CALLBACK_PATH = '/admin/social/connect/callback';
export const metaRedirectUri = (): string => `${siteUrl()}${META_CALLBACK_PATH}`;
const COOKIE_MS = 10 * 60_000;
const PURPOSE = 'meta-flow v1';
const cookieOptions = { httpOnly: true, secure: true, sameSite: 'lax', path: '/' } as const;

/** The smallest set for a Page post and for its linked Instagram account. */
export const FACEBOOK_PERMISSIONS = ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts'] as const;
export const INSTAGRAM_PERMISSIONS = ['instagram_basic', 'instagram_content_publish'] as const;
/** Only when the person's role on the Page was given through Business Manager (Meta's content publishing guide). */
export const PORTFOLIO_PERMISSIONS = ['ads_management', 'ads_read'] as const;

const def = () => serviceDef('meta')!;
const value = (field: string) => serviceValue('meta', field) ?? '';
export const appKeys = (): { id: string; secret: string } | null => {
  const id = value('app_id'), secret = value('app_secret');
  return id && secret ? { id, secret } : null;
};

export interface Connection {
  /** A sign-in is kept (a Page may still have to be chosen). */
  signedIn: boolean;
  /** A Page is chosen and its token is kept. */
  connected: boolean;
  /** Nothing can be posted until someone signs in again: Meta ended it, or its end date has passed (`over`). */
  ended: boolean; over: boolean;
  /** What is kept was made with another Meta app than the one entered now. Not when none is: the server's settings may be missing for one start. */
  otherApp: boolean;
  pageId: string; pageName: string;
  /** '' when the Page has no linked professional account, or Instagram was not allowed. */
  igId: string; igName: string;
  /** When Meta says access ends (ms), or null when it gives no date. */
  endsAt: number | null;
}
export function connection(): Connection {
  // A sign-in belongs to the app it was made with: with another app's details it is worth nothing.
  const keys = appKeys(), ours = !!keys && value('for_app') === keys.id;
  const connected = ours && !!value('page_token') && !!value('page_id');
  const ends = Number(value('ends')), over = connected && ends > 0 && ends <= Date.now();
  return {
    signedIn: ours && !!value('user_token'), connected, ended: over || (connected && value('ended') === '1'), over, otherApp: !!keys && !ours && !!value('for_app'),
    pageId: connected ? value('page_id') : '', pageName: connected ? value('page_name') : '',
    igId: connected ? value('ig_id') : '', igName: connected ? value('ig_name') : '',
    endsAt: ends > 0 ? ends : null,
  };
}
/** For posting: the Page token and app secret, or null when there is no working connection. */
export function pageAccess(): { token: string; secret: string } | null {
  const keys = appKeys(), c = connection();
  return keys && c.connected && !c.ended ? { token: value('page_token'), secret: keys.secret } : null;
}
/** Meta said this token is finished: say "Connect again" from now on. Ignored if it was replaced meanwhile. */
export const markEnded = (token: string): void => { storeHidden(def(), { ended: '1' }, { field: 'page_token', is: token }); };

// ---------- signing in ----------
const binding = (sessionId: string) => createHash('sha256').update(`meta ${sessionId}`).digest('base64url');
export interface Flow { userId: number; session: string }

/** The address to send the person to, or null when the app's details are missing. */
export function beginLogin(cookies: AstroCookies, flow: Flow, portfolio: boolean): string | null {
  const keys = appKeys(), address = dialogUrl();
  if (!keys || !address) return null;
  const state = randomBytes(32).toString('base64url');
  cookies.set(META_COOKIE, signToken(PURPOSE, { state, u: flow.userId, s: binding(flow.session), exp: Date.now() + COOKIE_MS }), { ...cookieOptions, maxAge: COOKIE_MS / 1000 });
  const url = new URL(address);
  url.searchParams.set('client_id', keys.id);
  url.searchParams.set('redirect_uri', metaRedirectUri());
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('state', state);
  const config = value('config_id');
  // Facebook Login for Business: the configuration replaces the list of permissions.
  if (config) url.searchParams.set('config_id', config);
  else url.searchParams.set('scope', [...FACEBOOK_PERMISSIONS, ...INSTAGRAM_PERMISSIONS, ...(portfolio ? PORTFOLIO_PERMISSIONS : [])].join(','));
  return url.toString();
}

/** The cookie is single use. True only for the same person, the same session and the state we sent. */
export function finishLogin(cookies: AstroCookies, flow: Flow, returned: string): boolean {
  const raw = cookies.get(META_COOKIE)?.value;
  cookies.set(META_COOKIE, '', { ...cookieOptions, maxAge: 0 });
  if (!raw || raw.length > 600) return false;
  const v = verifyToken(PURPOSE, raw) as { state?: unknown; u?: unknown; s?: unknown; exp?: unknown } | null;
  if (!v || typeof v.state !== 'string' || typeof v.exp !== 'number' || v.exp < Date.now()) return false;
  const a = Buffer.from(v.state), b = Buffer.from(returned);
  return a.length === b.length && timingSafeEqual(a, b) && v.u === flow.userId && v.s === binding(flow.session);
}

const changed = () => new MetaProblem('refused', 'The connection was changed or removed while this was going on, so nothing was saved. Look at it, then start again.');
const NONE = { page_token: null, page_id: null, page_name: null, ig_id: null, ig_name: null, ends: null, ended: null };

/** Trade the code for a long-lived sign-in and keep it. A Page chosen before stays chosen when it is still offered. */
export async function exchangeCode(code: string, userId: number): Promise<void> {
  const keys = appKeys();
  if (!keys) throw new MetaProblem('refused', 'Save the app ID and secret first.');
  const version = serviceVersion('meta'), before = value('page_id');
  const short = await call({ method: 'GET', path: 'oauth/access_token', params: { client_id: keys.id, redirect_uri: metaRedirectUri(), client_secret: keys.secret, code }, hide: [keys.secret, code] });
  if (typeof short.access_token !== 'string') throw new MetaProblem('refused', 'Meta gave no sign-in.');
  rememberSecret(short.access_token);
  const long = await call({ method: 'GET', path: 'oauth/access_token', params: { grant_type: 'fb_exchange_token', client_id: keys.id, client_secret: keys.secret, fb_exchange_token: short.access_token }, hide: [keys.secret, short.access_token] });
  const token = typeof long.access_token === 'string' ? long.access_token : '';
  if (!token) throw new MetaProblem('refused', 'Meta gave no lasting sign-in.');
  rememberSecret(token);
  const me = await call({ method: 'GET', path: 'me', params: { fields: 'id' }, token, secret: keys.secret });
  const user = idOf(me.id);
  if (!user) throw new MetaProblem('refused', 'Meta did not say who signed in.');
  const missing = await missingPermissions(user, token, keys.secret, FACEBOOK_PERMISSIONS);
  if (missing.length) throw new MetaProblem('permission', `These permissions were not allowed: ${missing.join(', ')}. Connect again and allow them.`);
  // The Page chosen before is looked up first and everything is written in one step: a passing problem at Meta leaves the
  // connection, and the times set with it, as they were. Only a list that came back without that Page drops it.
  let kept: Partial<Awaited<ReturnType<typeof keepOf>>> = {};
  if (before) {
    try {
      const page = (await listPages({ token, user })).find((p) => p.id === before && p.canPost);
      if (page) kept = await keepOf(page, keys, { token, user });
    } catch (err) {
      throw new MetaProblem('unknown', `Your Pages could not be read just now, so nothing was changed. Try again in a few minutes.${err instanceof MetaProblem && err.said ? ` Meta says: ${err.said}` : ''}`);
    }
  }
  if (!storeHidden(def(), { user_token: token, meta_user: user, for_app: keys.id, ...NONE, ...kept }, { version, userId })) throw changed();
}

async function missingPermissions(user: string, token: string, secret: string, wanted: readonly string[]): Promise<string[]> {
  const got = await call({ method: 'GET', path: `${user}/permissions`, token, secret });
  const granted = new Set((Array.isArray(got.data) ? got.data : []).filter((p: any) => p?.status === 'granted').map((p: any) => p.permission));
  return wanted.filter((p) => !granted.has(p));
}

export interface Page { id: string; name: string; canPost: boolean; igId: string; igName: string; token: string }
/** The Pages of the person who signed in. The tokens stay on the server. */
export async function listPages(as?: { token: string; user: string }): Promise<Page[]> {
  const keys = appKeys(), token = as?.token ?? value('user_token'), user = as?.user ?? idOf(value('meta_user'));
  if (!keys || !token || !user || (!as && value('for_app') !== keys.id)) throw new MetaProblem('auth', 'Sign in with Facebook first.');
  const out: Page[] = [];
  let after = '';
  for (let i = 0; i < 5; i++) {
    const got = await call({ method: 'GET', path: `${user}/accounts`, params: { fields: 'id,name,tasks,access_token,instagram_business_account{id,username}', limit: '100', ...(after ? { after } : {}) }, token, secret: keys.secret });
    for (const p of Array.isArray(got.data) ? got.data : []) {
      const id = idOf(p?.id);
      if (!id || typeof p.access_token !== 'string') continue;
      rememberSecret(p.access_token);
      out.push({ id, name: nameOf(p.name) || id, canPost: !Array.isArray(p.tasks) || p.tasks.includes('CREATE_CONTENT') || p.tasks.includes('MANAGE'), igId: idOf(p.instagram_business_account?.id), igName: nameOf(p.instagram_business_account?.username), token: p.access_token });
    }
    after = typeof got.paging?.cursors?.after === 'string' && got.paging?.next ? got.paging.cursors.after : '';
    if (!after) break;
  }
  return out;
}

/** What is kept of a chosen Page. Only asks Meta; nothing is written. */
async function keepOf(page: Page, keys: { id: string; secret: string }, as: { token: string; user: string }) {
  if (!page.canPost) throw new MetaProblem('permission', 'You may not make posts on that Page. Ask someone who manages it to give you that right.');
  const instagram = !(await missingPermissions(as.user, as.token, keys.secret, INSTAGRAM_PERMISSIONS)).length;
  // When the Page token or access to the person's data ends, as far as Meta says. No date is no problem.
  let ends = 0;
  try {
    const app = `${keys.id}|${keys.secret}`;
    const info = (await call({ method: 'GET', path: 'debug_token', params: { input_token: page.token }, token: app, secret: keys.secret, hide: [page.token] })).data ?? {};
    const dates = [info.expires_at, info.data_access_expires_at].map(Number).filter((n) => Number.isFinite(n) && n > 0);
    if (dates.length) ends = Math.min(...dates) * 1000;
  } catch { /* the date is only a warning */ }
  return {
    page_token: page.token, page_id: page.id, page_name: page.name,
    ig_id: instagram ? page.igId || null : null, ig_name: instagram ? page.igName || null : null,
    ends: ends ? String(Math.floor(ends)) : null, ended: null,
  };
}

export async function choosePage(pageId: string, version: number, userId: number, ip = ''): Promise<void> {
  const keys = appKeys();
  const page = keys && (await listPages()).find((p) => p.id === pageId);
  if (!keys || !page) throw new MetaProblem('refused', 'That Page is not among yours any more. Look at the list again.');
  const kept = await keepOf(page, keys, { token: value('user_token'), user: idOf(value('meta_user')) });
  if (!storeHidden(def(), kept, { version, userId })) throw changed();
  audit('social.page', { userId, target: 'service:meta', detail: { instagram: !!kept.ig_id }, ip });
}

/** Reads the account names and nothing else. */
export async function checkConnection(): Promise<{ page: string; instagram: string }> {
  const access = pageAccess();
  if (!access) throw new MetaProblem('auth', 'Connect again first.');
  const c = connection();
  try {
    const page = await call({ method: 'GET', path: idOf(c.pageId), params: { fields: 'name' }, ...access });
    const ig = c.igId ? await call({ method: 'GET', path: idOf(c.igId), params: { fields: 'username' }, ...access }) : null;
    return { page: nameOf(page.name), instagram: ig ? nameOf(ig.username) : '' };
  } catch (err) {
    if (err instanceof MetaProblem && err.kind === 'auth') markEnded(access.token);
    throw err;
  }
}

/** Ours first, then Meta is asked to forget the app. `revoked` false: it did not confirm that. */
export async function disconnect(version: number, userId: number, ip: string): Promise<{ result: 'removed' | 'conflict'; revoked: boolean }> {
  const keys = appKeys(), user = idOf(value('meta_user'));
  if (!storeHidden(def(), { user_token: null, meta_user: null, for_app: null, ...NONE }, { version, userId })) return { result: 'conflict', revoked: false };
  audit('social.disconnect', { userId, target: 'service:meta', ip });
  return { result: 'removed', revoked: !user || (!!keys && (await revoke(keys, user))) };
}
export async function revoke(keys: { id: string; secret: string }, user: string): Promise<boolean> {
  try {
    await call({ method: 'DELETE', path: `${user}/permissions`, token: `${keys.id}|${keys.secret}`, secret: keys.secret });
    return true;
  } catch {
    return false;
  }
}
/** Who signed in, for revoking when the whole app is removed. */
export const signedInUser = (): string => idOf(value('meta_user'));
