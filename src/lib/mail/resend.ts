// Resend (HTTP API, no SDK). EMAIL_API_URL points it somewhere else, for local testing only.
import { serviceValue } from '../service-secrets';
import { postOnce } from './http';
import type { Adapter, Env, Outgoing } from './types';

const RESEND_URL = 'https://api.resend.com/emails';

/**
 * The environment with Resend's key and sender filled in from Connections (issue #247) where the server does not set them.
 * The server's own values always win, so an installation that sets them behaves as before.
 */
export function emailEnv(env: Env = process.env): Env {
  return {
    ...env,
    RESEND_API_KEY: serviceValue('resend', 'api_key', env),
    EMAIL_FROM: serviceValue('resend', 'from', env),
    EMAIL_REPLY_TO: serviceValue('resend', 'reply_to', env),
  };
}

const shape = (m: Outgoing) => ({ from: m.from, to: [m.to], reply_to: m.replyTo, subject: m.subject, text: m.text, html: m.html });
const headers = (env: Env) => ({ Authorization: `Bearer ${serviceValue('resend', 'api_key', env)}`, 'Content-Type': 'application/json' });

export const resend: Adapter = {
  id: 'resend',
  label: 'Resend',
  ready: (env) => !!serviceValue('resend', 'api_key', env),
  send: (msg, env, ms) => postOnce(env.EMAIL_API_URL || RESEND_URL, headers(env), JSON.stringify(shape(msg)), ms),
  batchMax: 100, // Resend's limit per batch request
  sendBatch: (msgs, env, ms) => postOnce((env.EMAIL_API_URL || RESEND_URL).replace(/\/+$/, '') + '/batch', headers(env), JSON.stringify(msgs.map(shape)), ms),
};
