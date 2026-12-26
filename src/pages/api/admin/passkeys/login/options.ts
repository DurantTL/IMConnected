import type { APIRoute } from 'astro';
import { authenticationOptions, passkeysEnabled } from '../../../../../lib/auth/passkeys';
import { isIpLocked, reserveOptionsRequest } from '../../../../../lib/auth/ratelimit';
import { clientIp } from '../../../../../lib/request';
import { methodAllowed } from '../../../../../lib/security-settings';

export const prerender = false;

// Open (no session): options for the passwordless "Sign in with a passkey" ceremony. Discoverable
// credentials, so the list of allowed credentials is empty and nothing here depends on who is asking.
const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

export const POST: APIRoute = async ({ request, clientAddress }) => {
  if (!passkeysEnabled()) return reply(503, { ok: false, error: 'Passkeys are not available on this site.' });
  if (!methodAllowed('passkey')) return reply(403, { ok: false, error: 'Sign-in with a passkey is turned off on this site.' });
  const ip = clientIp(request, clientAddress);
  // Each request stores a challenge, so it is limited per IP (20 in 15 minutes); the global cap is only a backstop.
  if (isIpLocked(ip) || !reserveOptionsRequest(ip)) return reply(429, { ok: false, error: 'Too many attempts. Please wait 15 minutes and try again.' });
  const options = await authenticationOptions('login', null);
  return options ? reply(200, { ok: true, options }) : reply(429, { ok: false, error: 'Busy. Please try again in a few minutes.' });
};
