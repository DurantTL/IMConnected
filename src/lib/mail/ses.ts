// Amazon SES, API v2 SendEmail with Simple content. SES has no batch for different message texts, so each message is one
// request. SES_API_URL points it somewhere else, for tests only.
import { SES_REGION, serviceValue } from '../service-secrets';
import { postOnce } from './http';
import { signV4 } from './sigv4';
import type { Adapter, Env, Outgoing } from './types';

function keys(env: Env) {
  const accessKeyId = serviceValue('ses', 'access_key_id', env);
  const secretAccessKey = serviceValue('ses', 'secret_access_key', env);
  const region = serviceValue('ses', 'region', env);
  // The server's own value is not checked when read, and the region is part of the host.
  if (!accessKeyId || !secretAccessKey || !region || !SES_REGION.test(region)) return null;
  return { accessKeyId, secretAccessKey, region };
}

/**
 * The address to post to. SES_API_URL is for tests only: it is ignored under NODE_ENV=production unless
 * SES_TEST_ENDPOINTS=1, and null (nothing is sent) when it is neither https nor loopback http.
 */
export function sesEndpoint(region: string, env: Env): URL | null {
  const override = env.SES_API_URL?.trim();
  if (!override || (env.NODE_ENV === 'production' && env.SES_TEST_ENDPOINTS !== '1')) {
    return new URL(`https://email.${region}.amazonaws.com/v2/email/outbound-emails`);
  }
  try {
    const u = new URL(override);
    return u.protocol === 'https:' || (u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)) ? u : null;
  } catch {
    return null;
  }
}

/** A sender as SES wants it: a name outside ASCII becomes MIME encoded words, one with special characters is quoted. */
export function sesAddress(from: string): string {
  const m = /^(.*?)\s*<([^<>]+)>$/.exec(from);
  if (!m || !m[1]) return m ? m[2] : from;
  const address = m[2], name = m[1].replace(/^"(.*)"$/, '$1');
  if (!name) return address;
  if (/[^\x20-\x7e]/.test(name)) {
    const words: string[] = [];
    let part = '';
    for (const ch of name) {
      if (Buffer.byteLength(part + ch) > 45) {
        words.push(part);
        part = '';
      }
      part += ch;
    }
    words.push(part);
    return `${words.map((w) => `=?UTF-8?B?${Buffer.from(w).toString('base64')}?=`).join(' ')} <${address}>`;
  }
  return /[^A-Za-z0-9 !#$%&'*+\-/=?^_`{|}~]/.test(name) ? `"${name.replace(/["\\]/g, '')}" <${address}>` : `${name} <${address}>`;
}

const utf8 = (Data: string) => ({ Data, Charset: 'UTF-8' });

export const ses: Adapter = {
  id: 'ses',
  label: 'Amazon SES',
  ready: (env) => !!keys(env),
  async send(msg: Outgoing, env, ms) {
    const k = keys(env);
    const url = k && sesEndpoint(k.region, env);
    if (!k || !url) return { result: 'refused', reason: 'Amazon SES is not set up' };
    const set = serviceValue('ses', 'configuration_set', env);
    const body = JSON.stringify({
      FromEmailAddress: sesAddress(msg.from),
      Destination: { ToAddresses: [msg.to] },
      ReplyToAddresses: [sesAddress(msg.replyTo)],
      Content: { Simple: { Subject: utf8(msg.subject), Body: { Text: utf8(msg.text), Html: utf8(msg.html) } } },
      ...(set ? { ConfigurationSetName: set } : {}),
    });
    const headers = signV4({ method: 'POST', url, headers: { 'Content-Type': 'application/json' }, body, ...k, service: 'ses', now: Date.now() });
    return postOnce(url.href, headers, body, ms);
  },
};
