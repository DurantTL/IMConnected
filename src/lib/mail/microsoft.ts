// Microsoft 365 (issue #287): Microsoft Graph sendMail with the app's own sign-in (client credentials) in ONE tenant.
// Nothing is saved to Sent Items. Graph takes one body, so the HTML one is sent. The From is the sender the site chose:
// the mailbox itself, or an address the mailbox may send as, otherwise Microsoft refuses it.
import { serviceValue } from '../service-secrets';
import { endpoint } from './override';
import { asciiAddress, parseAddress } from './mime';
import { sendWithToken } from './token';
import type { Adapter, Env, Outgoing } from './types';

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The tenant of personal Microsoft accounts. */
const CONSUMERS = '9188040d-6c67-4c5b-b112-36a304b66dad';

function settings(env: Env) {
  const tenant = serviceValue('microsoft', 'tenant_id', env)?.toLowerCase();
  const clientId = serviceValue('microsoft', 'client_id', env);
  const secret = serviceValue('microsoft', 'client_secret', env);
  const mailbox = asciiAddress(serviceValue('microsoft', 'mailbox', env) ?? '');
  if (!tenant || !GUID.test(tenant) || tenant === CONSUMERS || !clientId || !GUID.test(clientId) || !secret || !mailbox) return null;
  return { tenant, clientId, secret, mailbox };
}

export const microsoft: Adapter = {
  id: 'microsoft',
  label: 'Microsoft 365',
  ready: (env) => !!settings(env),
  mailbox: (env) => settings(env)?.mailbox,
  async send(msg: Outgoing, env, ms) {
    const s = settings(env);
    const tokenUrl = s && endpoint('MSMAIL_TOKEN_URL', `https://login.microsoftonline.com/${s.tenant}/oauth2/v2.0/token`, env);
    const api = endpoint('MSMAIL_API_URL', 'https://graph.microsoft.com/v1.0', env);
    if (!s || !tokenUrl || !api) return { result: 'refused', reason: 'Microsoft 365 is not set up' };
    const from = parseAddress(msg.from);
    const to = parseAddress(msg.to);
    const replyTo = msg.replyTo ? parseAddress(msg.replyTo) : null;
    if (!from || !to || (msg.replyTo && !replyTo)) return { result: 'refused', reason: 'an email address could not be used' };
    const recipient = (a: { name: string; address: string }) => ({ emailAddress: a.name ? { name: a.name, address: a.address } : { address: a.address } });
    const body = JSON.stringify({
      message: {
        subject: msg.subject,
        body: { contentType: 'HTML', content: msg.html },
        from: recipient(from),
        toRecipients: [recipient(to)],
        ...(replyTo ? { replyTo: [recipient(replyTo)] } : {}),
      },
      saveToSentItems: false,
    });
    return sendWithToken(
      {
        key: ['microsoft', tokenUrl, s.tenant, s.clientId, s.secret, s.mailbox],
        url: tokenUrl,
        body: () => new URLSearchParams({ grant_type: 'client_credentials', client_id: s.clientId, client_secret: s.secret, scope: 'https://graph.microsoft.com/.default' }),
      },
      `${api}/users/${encodeURIComponent(s.mailbox)}/sendMail`,
      body,
      ms,
    );
  },
};
