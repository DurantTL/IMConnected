// Signing in to Google for Search Console (issue #281): the authorization code flow with PKCE and a client secret, for a
// Google app the owner makes. The flow's state lives in a signed ten-minute cookie bound to the person and their session;
// the tokens are kept encrypted by service-secrets.ts. A refresh token is used by one request at a time, in this process
// and in any other on the same database (a claim in app_state).
// Documentation read on 2026-12-27: https://developers.google.com/identity/protocols/oauth2/web-server (addresses,
// access_type=offline, state, invalid_grant, revoke), .../oauth2/native-app (PKCE S256), .../oauth2 (refresh token ends).
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { AstroCookies } from 'astro';
import { answerText, withDeadline } from './db/deadline.mjs';
import { signToken, verifyToken } from './auth/secret';
import { getDb } from './db';
import { rememberSecret, serviceDef, serviceValue, serviceVersion, storeHidden } from './service-secrets';
import { siteUrl } from './draft-http';
import { SC_SCOPE } from './search-console-rules';

export const SC_SERVICE = 'searchconsole';
export const SC_COOKIE = '__Host-imc_gsc';
export const SC_CALLBACK_PATH = '/admin/audience/search/callback';
export const scRedirectUri = (): string => `${siteUrl()}${SC_CALLBACK_PATH}`;
const COOKIE_MS = 10 * 60_000;
const PURPOSE = 'searchconsole-flow v1';
const cookieOptions = { httpOnly: true, secure: true, sameSite: 'lax', path: '/' } as const;
export const SC_TIMEOUT_MS = 12_000;

/** Only for tests: Google's addresses can be replaced outside production (or with SEARCH_CONSOLE_TEST_ENDPOINTS=1). */
export function scAddress(name: string, real: string, env: Record<string, string | undefined> = process.env): string | null {
  const override = env.NODE_ENV !== 'production' || env.SEARCH_CONSOLE_TEST_ENDPOINTS === '1' ? env[name]?.trim() : '';
  if (!override) return real;
  try {
    const u = new URL(override);
    return u.protocol === 'https:' || (u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)) ? u.href.replace(/\/+$/, '') : null;
  } catch {
    return null;
  }
}
const authorizeUrl = () => scAddress('SEARCH_CONSOLE_AUTH_URL', 'https://accounts.google.com/o/oauth2/v2/auth');
const tokenUrl = () => scAddress('SEARCH_CONSOLE_TOKEN_URL', 'https://oauth2.googleapis.com/token');
const revokeUrl = () => scAddress('SEARCH_CONSOLE_REVOKE_URL', 'https://oauth2.googleapis.com/revoke');

/** Words shown to people. They never hold anything Google sent. */
export class ScProblem extends Error {
  /** `ended`: connect again. `busy`: Google asked us to wait. `forbidden`: no access to the property. */
  constructor(readonly kind: 'ended' | 'busy' | 'forbidden' | 'setup' | 'failed', message: string, readonly waitMs = 0) { super(message); }
}
export const ENDED = 'Google ended the connection. Connect again.';

export interface Flow { userId: number; session: string }
const binding = (sessionId: string) => createHash('sha256').update(`searchconsole ${sessionId}`).digest('base64url');
const value = (field: string) => serviceValue(SC_SERVICE, field);
const service = () => serviceDef(SC_SERVICE)!;

export const scConfigured = (): boolean => !!value('client_id') && !!value('client_secret');
export const scConnected = (): boolean => !!value('refresh_token');

/** The address to send the person to, or null when the app's details are missing. */
export function beginSc(cookies: AstroCookies, flow: Flow): string | null {
  const clientId = value('client_id');
  const address = authorizeUrl();
  if (!clientId || !value('client_secret') || !address) return null;
  const state = randomBytes(32).toString('base64url');
  const verifier = randomBytes(48).toString('base64url');
  cookies.set(SC_COOKIE, signToken(PURPOSE, { state, v: verifier, n: serviceVersion(SC_SERVICE), u: flow.userId, s: binding(flow.session), exp: Date.now() + COOKIE_MS }), { ...cookieOptions, maxAge: COOKIE_MS / 1000 });
  const url = new URL(address);
  for (const [k, v] of Object.entries({
    client_id: clientId, redirect_uri: scRedirectUri(), response_type: 'code', scope: SC_SCOPE, state, access_type: 'offline', prompt: 'consent',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
  })) url.searchParams.set(k, v);
  return url.toString();
}

/** The cookie is single use. The verifier, only for the same person, the same session and the state we sent. */
export function finishSc(cookies: AstroCookies, flow: Flow, returned: string): { verifier: string; version: number } | null {
  const raw = cookies.get(SC_COOKIE)?.value;
  cookies.set(SC_COOKIE, '', { ...cookieOptions, maxAge: 0 });
  if (!raw || raw.length > 800) return null;
  const v = verifyToken(PURPOSE, raw) as { state?: unknown; v?: unknown; n?: unknown; u?: unknown; s?: unknown; exp?: unknown } | null;
  if (!v || typeof v.state !== 'string' || typeof v.v !== 'string' || typeof v.n !== 'number' || typeof v.exp !== 'number' || v.exp < Date.now()) return null;
  const a = Buffer.from(v.state), b = Buffer.from(returned);
  if (a.length !== b.length || !timingSafeEqual(a, b) || v.u !== flow.userId || v.s !== binding(flow.session)) return null;
  return { verifier: v.v, version: v.n };
}

interface Tokens { access: string; refresh: string | null; expires: number; scope: string }

/** One request to the token address. Never repeated. */
async function tokenRequest(form: Record<string, string>): Promise<Tokens> {
  const id = value('client_id'), secret = value('client_secret'), url = tokenUrl();
  if (!id || !secret || !url) throw new ScProblem('setup', 'The Google app’s details are not complete.');
  let status = 0, text = '';
  try {
    await withDeadline(SC_TIMEOUT_MS, async (signal) => {
      const res = await fetch(url, {
        method: 'POST', signal, redirect: 'manual',
        headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ ...form, client_id: id, client_secret: secret }).toString(),
      });
      status = res.status;
      text = (await answerText(res, signal, 64 * 1024)) ?? '';
    });
  } catch {
    throw new ScProblem('failed', 'Google did not answer while signing in. Try again in a few minutes.');
  }
  if (status === 429) throw new ScProblem('busy', 'Google is busy. Try again in a few minutes.', 15 * 60_000);
  let o: any = null;
  try { o = JSON.parse(text); } catch { /* said below */ }
  // Only this answer says the sign-in itself is finished.
  if (status >= 400 && status < 500 && o?.error === 'invalid_grant') throw new ScProblem('ended', ENDED);
  if (status === 400 || status === 401) throw new ScProblem('setup', 'Google did not accept the client ID and client secret. Check them.');
  if (status < 200 || status >= 300 || typeof o?.access_token !== 'string' || !o.access_token) throw new ScProblem('failed', 'Google did not give a sign-in. Try again in a few minutes.');
  const seconds = Number(o.expires_in);
  return {
    access: o.access_token, scope: typeof o.scope === 'string' ? o.scope : '',
    refresh: typeof o.refresh_token === 'string' && o.refresh_token ? o.refresh_token : null,
    expires: Date.now() + (Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds, 86_400) : 3600) * 1000,
  };
}

/** How long a person waits to hear whether Google ended a sign-in. The request itself may go on a little longer. */
const REVOKE_WAIT_MS = 3_000;
/**
 * Ask Google to end a sign-in. Best effort, and the last thing done: what is kept here is removed before, whatever Google
 * answers. True when Google said yes in time.
 */
export async function revokeSc(token: string | undefined): Promise<boolean> {
  const url = revokeUrl();
  if (!token || !url) return false;
  const asked = askRevoke(url, token);
  return withDeadline(REVOKE_WAIT_MS, () => asked).catch(() => false);
}
async function askRevoke(url: string, token: string): Promise<boolean> {
  try {
    return await withDeadline(SC_TIMEOUT_MS, async (signal) => {
      const res = await fetch(url, { method: 'POST', signal, redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token }).toString() });
      await answerText(res, signal, 16 * 1024);
      return res.status === 200;
    });
  } catch {
    return false;
  }
}
export const refreshToken = (): string | undefined => value('refresh_token');

const fields = (t: Tokens, refresh: string) => ({ refresh_token: refresh, access_token: t.access, access_expires: String(Math.floor(t.expires)) });

/**
 * Trade the code from the callback for tokens and keep them, unless the connection changed meanwhile (someone disconnected
 * or changed the app's details): then all of it is refused. `also` is written in the same transaction as the tokens.
 */
export async function exchangeSc(code: string, flow: { verifier: string; version: number }, userId: number, also: () => void): Promise<void> {
  const client = value('client_id');
  let t: Tokens;
  try {
    t = await tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: scRedirectUri(), code_verifier: flow.verifier });
  } catch (err) {
    throw err instanceof ScProblem && err.kind === 'ended' ? new ScProblem('failed', 'Google did not accept this sign-in. Start again.') : err;
  }
  rememberSecret(t.access);
  if (t.refresh) rememberSecret(t.refresh);
  if (!t.scope.split(' ').includes(SC_SCOPE)) {
    await revokeSc(t.refresh ?? t.access);
    throw new ScProblem('setup', 'Permission to see Search Console was not given, so nothing was connected. Start again and tick it.');
  }
  if (!t.refresh) throw new ScProblem('setup', 'Google gave no lasting sign-in. Start again.');
  if (value('client_id') !== client || !storeHidden(service(), fields(t, t.refresh), { version: flow.version, userId }, also)) {
    await revokeSc(t.refresh);
    throw new ScProblem('setup', 'The connection was changed while you were signing in, so nothing was connected. Start again.');
  }
}

// ---------- renewing ----------

const CLAIM = 'searchconsole_renewing';
/**
 * Whoever renews says so every second, so a claim nobody has touched for this long belongs to a process that stopped. If
 * one is ever taken from a server that only stood still, two ask Google at once, which Google allows, and the tokens are
 * kept only if the sign-in is still the same one.
 */
const CLAIM_MS = 5_000;
const BEAT_MS = 1_000;
/** How long to wait for another process that is renewing. */
const WAIT_MS = SC_TIMEOUT_MS + 1_000;
function claim(mine: string): boolean {
  const now = Date.now();
  return getDb().prepare('INSERT INTO app_state (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at WHERE app_state.updated_at < ? OR app_state.updated_at > ?')
    .run(CLAIM, mine, now, now - CLAIM_MS, now + CLAIM_MS).changes === 1;
}
const beat = (mine: string) => { try { getDb().prepare('UPDATE app_state SET updated_at = ? WHERE key = ? AND value = ?').run(Date.now(), CLAIM, mine); } catch { /* busy: the next one does it */ } };
const release = (mine: string) => { getDb().prepare('DELETE FROM app_state WHERE key = ? AND value = ?').run(CLAIM, mine); };

/** The saved access token, unless it is the one Google just refused or is about to end. */
function usable(refused: string): string {
  const access = value('access_token');
  return access && access !== refused && Number(value('access_expires')) - Date.now() > 5 * 60_000 ? access : '';
}

let renewing: Promise<string> | null = null;

/** A token that works now. `refused` is one Google did not take. */
export function scAccessToken(refused = ''): Promise<string> {
  const access = usable(refused);
  if (access) return Promise.resolve(access);
  renewing ??= renew(refused).finally(() => { renewing = null; });
  return renewing;
}

async function renew(refused: string): Promise<string> {
  const mine = randomBytes(12).toString('hex');
  for (const until = Date.now() + WAIT_MS; !claim(mine);) {
    if (Date.now() > until) throw new ScProblem('failed', 'Google is being asked for a new sign-in. Try again in a minute.');
    await new Promise((done) => setTimeout(done, 200));
    const theirs = usable(refused);
    if (theirs) return theirs;
  }
  const beats = setInterval(() => beat(mine), BEAT_MS);
  beats.unref?.();
  try {
    const theirs = usable(refused);
    if (theirs) return theirs;
    const refresh = value('refresh_token');
    if (!refresh) throw new ScProblem('ended', ENDED);
    let t: Tokens;
    try {
      t = await tokenRequest({ grant_type: 'refresh_token', refresh_token: refresh });
    } catch (err) {
      // A finished refresh token would only fail again. One that was replaced meanwhile stays.
      if (err instanceof ScProblem && err.kind === 'ended') storeHidden(service(), { refresh_token: null, access_token: null, access_expires: null }, { field: 'refresh_token', is: refresh });
      throw err;
    }
    rememberSecret(t.access);
    if (!storeHidden(service(), fields(t, t.refresh ?? refresh), { field: 'refresh_token', is: refresh })) throw new ScProblem('failed', 'The connection was changed just now. Try again.');
    return t.access;
  } finally {
    clearInterval(beats);
    release(mine);
  }
}
