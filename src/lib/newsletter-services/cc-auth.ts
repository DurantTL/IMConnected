// Signing in to Constant Contact (issue #276): their server flow with a client secret. The flow's state lives in a signed
// ten-minute cookie bound to the person and their session, as the Google and Microsoft sign-ins do; the tokens are kept
// encrypted by service-secrets.ts. Their refresh token changes every time it is used, so it is used by one request at a
// time, in this process and in any other on the same database (a claim in app_state), and the new one is saved before
// anything else happens.
// Documentation read on 2026-12-27: https://v3.developer.constantcontact.com/api_guide/server_flow.html (authorize and
// token addresses, scopes, a 300 second code, Basic client_id:client_secret, `expires_in`).
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { AstroCookies } from 'astro';
import { answerText, withDeadline } from '../db/deadline.mjs';
import { signToken, verifyToken } from '../auth/secret';
import { getDb } from '../db';
import { rememberSecret, serviceDef, serviceValue, serviceVersion, storeHidden } from '../service-secrets';
import { siteUrl } from '../draft-http';
import { testAddress } from './request';
import { ServiceProblem } from './types';

export const CC_COOKIE = '__Host-imc_nlcc';
export const CC_CALLBACK_PATH = '/admin/newsletter-services/constant-contact/callback';
export const ccRedirectUri = (): string => `${siteUrl()}${CC_CALLBACK_PATH}`;
/** account_read for the sender addresses, contact_data for the list names, campaign_data for drafts. */
const SCOPES = 'account_read campaign_data contact_data offline_access';
const COOKIE_MS = 10 * 60_000;
const PURPOSE = 'newsletter-cc-flow v1';
const cookieOptions = { httpOnly: true, secure: true, sameSite: 'lax', path: '/' } as const;

const authorizeUrl = () => testAddress('NEWSLETTER_CONSTANTCONTACT_AUTH_URL', 'https://authz.constantcontact.com/oauth2/default/v1/authorize');
const tokenUrl = () => testAddress('NEWSLETTER_CONSTANTCONTACT_TOKEN_URL', 'https://authz.constantcontact.com/oauth2/default/v1/token');

export interface Flow { userId: number; session: string }
const binding = (sessionId: string) => createHash('sha256').update(`newsletter-cc ${sessionId}`).digest('base64url');

/** The address to send the person to, or null when the connection's details are missing. */
export function beginCc(cookies: AstroCookies, flow: Flow): string | null {
  const clientId = serviceValue('constantcontact', 'client_id');
  const address = authorizeUrl();
  if (!clientId || !serviceValue('constantcontact', 'client_secret') || !address) return null;
  const state = randomBytes(32).toString('base64url');
  cookies.set(CC_COOKIE, signToken(PURPOSE, { state, u: flow.userId, s: binding(flow.session), exp: Date.now() + COOKIE_MS }), { ...cookieOptions, maxAge: COOKIE_MS / 1000 });
  const url = new URL(address);
  for (const [k, v] of Object.entries({ client_id: clientId, redirect_uri: ccRedirectUri(), response_type: 'code', scope: SCOPES, state })) url.searchParams.set(k, v);
  return url.toString();
}

/** The cookie is single use. True only for the same person, the same session and the state we sent. */
export function finishCc(cookies: AstroCookies, flow: Flow, returned: string): boolean {
  const raw = cookies.get(CC_COOKIE)?.value;
  cookies.set(CC_COOKIE, '', { ...cookieOptions, maxAge: 0 });
  if (!raw || raw.length > 600) return false;
  const v = verifyToken(PURPOSE, raw) as { state?: unknown; u?: unknown; s?: unknown; exp?: unknown } | null;
  if (!v || typeof v.state !== 'string' || typeof v.exp !== 'number' || v.exp < Date.now()) return false;
  const a = Buffer.from(v.state), b = Buffer.from(returned);
  return a.length === b.length && timingSafeEqual(a, b) && v.u === flow.userId && v.s === binding(flow.session);
}

class Ended extends ServiceProblem {
  constructor() { super('auth', 'Constant Contact ended the connection. Connect it again under Newsletter services.'); }
}
interface Tokens { access: string; refresh: string | null; expires: number }

/** One request to the token address. Never repeated: a refresh token is used up by it. */
async function tokenRequest(form: Record<string, string>): Promise<Tokens> {
  const id = serviceValue('constantcontact', 'client_id'), secret = serviceValue('constantcontact', 'client_secret'), url = tokenUrl();
  if (!id || !secret || !url) throw new ServiceProblem('setup', 'Constant Contact is not set up.');
  let status = 0, text = '';
  try {
    await withDeadline(15_000, async (signal) => {
      const res = await fetch(url, {
        method: 'POST', signal, redirect: 'manual',
        headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded', Authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}` },
        body: new URLSearchParams(form).toString(),
      });
      status = res.status;
      text = (await answerText(res, signal, 64 * 1024)) ?? '';
    });
  } catch {
    throw new ServiceProblem('refused', 'Constant Contact did not answer while signing in. Try again in a few minutes.');
  }
  if (status === 429) throw new ServiceProblem('refused', 'Constant Contact is busy (too many sign-ins). Try again in a few minutes.');
  let o: any = null;
  try { o = JSON.parse(text); } catch { /* said below */ }
  // Only this answer says the sign-in itself is finished; any other refusal may be about the application or pass by itself.
  if (status >= 400 && status < 500 && o?.error === 'invalid_grant') throw new Ended();
  if (status === 400 || status === 401) throw new ServiceProblem('auth', 'Constant Contact did not accept the API key and client secret. Check them under Newsletter services.');
  if (status < 200 || status >= 300 || typeof o?.access_token !== 'string' || !o.access_token) throw new ServiceProblem('refused', `Constant Contact did not give a sign-in (${status}).`);
  const seconds = Number(o.expires_in);
  return { access: o.access_token, refresh: typeof o.refresh_token === 'string' && o.refresh_token ? o.refresh_token : null, expires: Date.now() + (Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds, 86_400) : 3600) * 1000 };
}

const service = () => serviceDef('constantcontact')!;
const value = (field: string) => serviceValue('constantcontact', field);
const fields = (t: Tokens, refresh: string) => ({ refresh_token: refresh, access_token: t.access, access_expires: String(Math.floor(t.expires)) });

/** Trade the code from the callback for tokens and keep them, unless the connection was changed or removed meanwhile. */
export async function exchangeCc(code: string, userId: number): Promise<void> {
  const version = serviceVersion('constantcontact'), client = value('client_id');
  let t: Tokens;
  try {
    t = await tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: ccRedirectUri() });
  } catch (err) {
    throw err instanceof Ended ? new ServiceProblem('auth', 'Constant Contact did not accept this sign-in. Start again from Newsletter services.') : err;
  }
  if (!t.refresh) throw new ServiceProblem('setup', 'Constant Contact gave no lasting sign-in. Check that the application allows refresh tokens (offline access).');
  rememberSecret(t.access);
  if (value('client_id') !== client || !storeHidden(service(), fields(t, t.refresh), { version, userId })) throw new ServiceProblem('setup', 'The Constant Contact connection was changed or removed while you were signing in, so nothing was connected. Look at it, then start again.');
}

export const ccConnected = (): boolean => !!value('refresh_token');

// ---------- renewing ----------

const CLAIM = 'newsletter_cc_renewing';
/** Longer than a token request may take, so a claim this old belongs to a process that stopped. */
const CLAIM_MS = 20_000;
/** Only one process may use the refresh token. False while another one is. */
function claim(mine: string): boolean {
  const now = Date.now();
  return getDb().prepare('INSERT INTO app_state (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at WHERE app_state.updated_at < ? OR app_state.updated_at > ?')
    .run(CLAIM, mine, now, now - CLAIM_MS, now + CLAIM_MS).changes === 1;
}
const release = (mine: string) => { getDb().prepare('DELETE FROM app_state WHERE key = ? AND value = ?').run(CLAIM, mine); };

/** The saved access token, unless it is the one the service just refused or is about to end. */
function usable(refused: string): string {
  const access = value('access_token');
  return access && access !== refused && Number(value('access_expires')) - Date.now() > 5 * 60_000 ? access : '';
}

let renewing: Promise<string> | null = null;

/** A token that works now. `refused` is one the service did not take. */
export function ccAccessToken(refused = ''): Promise<string> {
  const access = usable(refused);
  if (access) return Promise.resolve(access);
  renewing ??= renew(refused).finally(() => { renewing = null; });
  return renewing;
}

async function renew(refused: string): Promise<string> {
  const mine = randomBytes(12).toString('hex');
  for (const until = Date.now() + CLAIM_MS + 5_000; !claim(mine);) {
    if (Date.now() > until) throw new ServiceProblem('refused', 'Constant Contact is being asked for a new sign-in. Try again in a minute.');
    await new Promise((done) => setTimeout(done, 200));
    const theirs = usable(refused);
    if (theirs) return theirs;
  }
  try {
    // Another process may have finished just before.
    const theirs = usable(refused);
    if (theirs) return theirs;
    const refresh = value('refresh_token');
    if (!refresh) throw new ServiceProblem('auth', 'Constant Contact is not connected. Connect it under Newsletter services.');
    let t: Tokens;
    try {
      t = await tokenRequest({ grant_type: 'refresh_token', refresh_token: refresh });
    } catch (err) {
      // A finished refresh token would only fail again. One that was replaced meanwhile stays.
      if (err instanceof Ended) storeHidden(service(), { refresh_token: null, access_token: null, access_expires: null }, { field: 'refresh_token', is: refresh });
      throw err;
    }
    rememberSecret(t.access);
    if (!storeHidden(service(), fields(t, t.refresh ?? refresh), { field: 'refresh_token', is: refresh })) throw new ServiceProblem('refused', 'The Constant Contact connection was changed just now. Try again.');
    return t.access;
  } finally {
    release(mine);
  }
}
