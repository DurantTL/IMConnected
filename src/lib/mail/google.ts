// Google Workspace (issue #287): the Gmail API with a service account that has domain-wide delegation for gmail.send only,
// acting as one mailbox. Gmail sends from that mailbox or one of its verified "send mail as" addresses; any other From is
// replaced by Gmail with the mailbox's own.
import { createSign } from 'node:crypto';
import { rememberSecret, serviceValue } from '../service-secrets';
import { readGoogleKey, type GoogleKey } from './google-key';
import { asciiAddress, buildMessage } from './mime';
import { endpoint } from './override';
import { sendWithToken } from './token';
import type { Adapter, Env, Outgoing } from './types';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const GMAIL_SCOPE = 'https://www.googleapis.com/auth/gmail.send';

function settings(env: Env) {
  const raw = serviceValue('google', 'service_account_json', env);
  const key = raw ? readGoogleKey(raw) : null;
  const mailbox = asciiAddress(serviceValue('google', 'mailbox', env) ?? '');
  return key && mailbox ? { key, mailbox } : null;
}

const b64u = (v: string) => Buffer.from(v).toString('base64url');

function assertion(key: GoogleKey, mailbox: string): string {
  const now = Math.floor(Date.now() / 1000);
  const head = b64u(JSON.stringify({ alg: 'RS256', typ: 'JWT', ...(key.privateKeyId ? { kid: key.privateKeyId } : {}) }));
  const claims = b64u(JSON.stringify({ iss: key.clientEmail, sub: mailbox, scope: GMAIL_SCOPE, aud: TOKEN_URL, iat: now, exp: now + 3600 }));
  const signed = `${head}.${claims}.${createSign('RSA-SHA256').update(`${head}.${claims}`).sign(key.privateKey).toString('base64url')}`;
  rememberSecret(signed);
  return signed;
}

export const google: Adapter = {
  id: 'google',
  label: 'Google Workspace',
  ready: (env) => !!settings(env),
  mailbox: (env) => settings(env)?.mailbox,
  async send(msg: Outgoing, env, ms) {
    const s = settings(env);
    const tokenUrl = endpoint('GMAIL_TOKEN_URL', TOKEN_URL, env);
    const api = endpoint('GMAIL_API_URL', 'https://gmail.googleapis.com/gmail/v1', env);
    if (!s || !tokenUrl || !api) return { result: 'refused', reason: 'Google Workspace is not set up' };
    const built = buildMessage(msg);
    if (!built) return { result: 'refused', reason: 'an email address could not be used' };
    return sendWithToken(
      {
        key: ['google', tokenUrl, s.key.clientEmail, s.key.privateKey, s.mailbox, GMAIL_SCOPE],
        url: tokenUrl,
        body: () => new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: assertion(s.key, s.mailbox) }),
      },
      `${api}/users/me/messages/send`,
      JSON.stringify({ raw: Buffer.from(built.raw).toString('base64url') }),
      ms,
    );
  },
};
