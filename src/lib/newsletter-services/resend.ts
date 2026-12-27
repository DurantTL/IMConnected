// Resend Broadcasts (issue #276), separate from Resend as the site's own email service. Documentation read on 2026-12-27:
//   https://resend.com/openapi.json  (POST and PATCH /broadcasts, GET /broadcasts, /broadcasts/{id}, /segments, /domains)
//   https://resend.com/docs/api-reference/broadcasts/create-broadcast  (without send or scheduled_at it is a draft)
//   https://resend.com/docs/dashboard/broadcasts/editor.md  ({{{RESEND_UNSUBSCRIBE_URL}}} in a link)
//   https://resend.com/docs/api-reference/rate-limit  (10 a second; 429 with retry-after)
// Resend says nowhere which account a key belongs to, so a changed key counts as another account.
// Resend has no list of senders: the address entered with the connection is used, and its domain is checked. It documents no
// postal address field, so the one entered with the connection is written in.
// Never asked: /broadcasts/{id}/send, and never with `send` or `scheduled_at`.
import { POSTAL_MARKER, UNSUBSCRIBE_MARKER } from '../newsletter-email';
import { idOf, madeId, mustBeOurs, nameOf, rows, testAddress } from './request';
import { postalHtml, postalText } from './postal';
import { ServiceProblem, type Adapter, type Audience, type Connection, type DraftMail, type Made, type Sender } from './types';

const LINK = 'https://resend.com/broadcasts';
const body = (mail: DraftMail) => ({
  name: mail.name, segment_id: mail.audience.id, from: mail.sender.name === mail.sender.email ? mail.sender.email : `${mail.sender.name} <${mail.sender.email}>`, reply_to: [mail.sender.email],
  subject: mail.subject, preview_text: mail.preview, html: mail.html, text: mail.text,
});
/** `Name <address>` or an address. */
const parse = (from: string) => {
  const m = /^(.*?)\s*<([^<>]+)>$/.exec(from.trim());
  return m ? { name: m[1].trim(), email: m[2].trim() } : { name: '', email: from.trim() };
};
async function pages(c: Connection, path: '/segments' | '/broadcasts' | '/domains') {
  const out: Record<string, any>[] = [];
  let after = '';
  for (let page = 0; page < 10; page++) {
    const got = await c.send({ method: 'GET', path, query: { limit: 100, ...(after ? { after } : {}) } });
    const list = rows(got.data);
    out.push(...list);
    after = got.has_more ? idOf(list.at(-1)?.id) : '';
    if (!after) break;
  }
  return out;
}

export const resendBroadcasts: Adapter = {
  id: 'resend_broadcasts',
  label: 'Resend Broadcasts',
  base: () => testAddress('NEWSLETTER_RESEND_API_URL', 'https://api.resend.com'),
  auth: (key) => ({ Authorization: `Bearer ${key}` }),
  allow: [
    /^GET \/(segments|domains|broadcasts)$/,
    /^POST \/broadcasts$/,
    /^(GET|PATCH) \/broadcasts\/[A-Za-z0-9-]{1,100}$/,
  ],
  draftsLink: () => LINK,
  noAccountId: true,
  async check(c) { await c.send({ method: 'GET', path: '/domains' }); return ''; },
  async audiences(c): Promise<Audience[]> {
    return (await pages(c, '/segments')).flatMap((s) => (idOf(s.id) ? [{ id: idOf(s.id), name: nameOf(s.name) }] : []));
  },
  async senders(c): Promise<Sender[]> {
    const from = parse(c.setting('from'));
    if (!from.email) return [];
    const domain = from.email.split('@').pop()!.toLowerCase();
    const verified = (await pages(c, '/domains')).some((d) => nameOf(d.name).toLowerCase() === domain && d.status === 'verified');
    return [{ id: from.email, name: from.name || from.email, email: from.email, ...(verified ? {} : { note: 'its domain is not verified in Resend' }) }];
  },
  fill: (mail, c) => ({
    html: mail.html.split(UNSUBSCRIBE_MARKER).join('{{{RESEND_UNSUBSCRIBE_URL}}}').split(POSTAL_MARKER).join(postalHtml(c)),
    text: mail.text.split(UNSUBSCRIBE_MARKER).join('{{{RESEND_UNSUBSCRIBE_URL}}}').split(POSTAL_MARKER).join(postalText(c)),
  }),
  async create(c, mail, made): Promise<Made> {
    const out = await c.send({ method: 'POST', path: '/broadcasts', body: body(mail) });
    const id = madeId(out.id, 'Resend');
    made(id);
    return { id, link: LINK };
  },
  async update(c, id, mail, changed): Promise<Made> {
    const now = await c.send({ method: 'GET', path: `/broadcasts/${id}` });
    mustBeOurs(now.name, mail.ref, 'Resend');
    if (now.status !== 'draft') throw new ServiceProblem('not_draft', 'It is not a draft in Resend any more.');
    await c.send({ method: 'PATCH', path: `/broadcasts/${id}`, body: body(mail) });
    changed();
    return { id, link: LINK };
  },
  async find(c, ref) {
    const hit = (await pages(c, '/broadcasts')).find((x) => x.status === 'draft' && nameOf(x.name).includes(ref) && idOf(x.id));
    return hit ? { id: idOf(hit.id), link: LINK } : null;
  },
};
