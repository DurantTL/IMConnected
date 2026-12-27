// Constant Contact, V3 API (issue #276). Documentation read on 2026-12-27:
//   https://v3.developer.constantcontact.com/api_guide/server_flow.html  (OAuth2 with a client secret; rotating refresh
//     tokens; the scopes; the token endpoint is rate limited)
//   https://v3.developer.constantcontact.com/api_guide/email-campaigns/email-campaign-create  (POST /emails, a new one is
//     a Draft; the account's address is used in the footer when none is given)
//   .../email-campaigns/email-campaign-activity-update  (PUT replaces the whole activity; allowed while a draft)
//   .../email-campaigns/email-campaigns-rename, -id, -collection, email-campaigns-activity-id
//   .../email-campaigns/design-code-emails  ([[trackingImage]], 400 KB, no "[#", "${" or "<@")
//   https://api.cc.email/v3/swagger.yaml, the reference's own file  (html_content: 150,000 characters at most, which is not
//     what the guide says; GET /emails: 50 unless `limit`, 500 at most, deleted ones included as "Removed")
//   GET /account/summary in the same file  (encoded_account_id, "uniquely identifies the account"; account_read)
//   https://v3.developer.constantcontact.com/api_guide/contact-lists/lists-get-all
//   https://v3.developer.constantcontact.com/api_guide/account-services/account-get-emails
//   https://v3.developer.constantcontact.com/api_guide/rate_limits.html  (4 a second, 10,000 a day; 429)
// Constant Contact adds its own footer with the unsubscribe link and the account's postal address to every email (its
// community pages say so; the API pages do not), so the generator's own line for them is taken out, and the person is told
// to look for the link before sending. No web address for one
// campaign is documented. Never asked: any schedule, test send or contact path.
import { POSTAL_MARKER, UNSUBSCRIBE_MARKER } from '../newsletter-email';
import { idOf, madeId, mustBeOurs, nameOf, rows, testAddress } from './request';
import { ServiceProblem, type Adapter, type Audience, type Connection, type DraftMail, type Made, type Sender } from './types';

const LINK = 'https://app.constantcontact.com/';
const CUSTOM_CODE = 5;
/** What the reference allows; the guide allows more. The service decides, and we say so. */
const SURE_HTML = 150_000;
/** The three starts its custom code may not hold. */
const forbidden = (s: string) => s.replace(/\[#/g, '[ #').replace(/\$\{/g, '$ {').replace(/<@/g, '< @');
const words = (mail: DraftMail) => ({
  from_name: mail.sender.name, from_email: mail.sender.email, reply_to_email: mail.sender.email,
  subject: forbidden(mail.subject), preheader: forbidden(mail.preview), html_content: mail.html,
});

const large = (html: string) => `This email is ${Math.round(Buffer.byteLength(html) / 1024)} KB. Constant Contact may not take one this large; if it does not, remove some blocks.`;
/** A refusal of a large email says why it probably was. */
async function put<T>(html: string, work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (err) {
    if (err instanceof ServiceProblem && err.kind === 'refused' && (err.status === 400 || err.status === 413) && html.length > SURE_HTML) throw new ServiceProblem('refused', `${err.message} ${large(html)}`, err.status);
    throw err;
  }
}

async function primary(c: Connection, campaign: string): Promise<{ activity: string; status: string; name: string }> {
  const got = await c.send({ method: 'GET', path: `/emails/${campaign}` });
  const activity = idOf(rows(got.campaign_activities).find((a) => a.role === 'primary_email')?.campaign_activity_id);
  if (!activity) throw new ServiceProblem('unknown', 'Constant Contact did not say which email belongs to that draft.');
  return { activity, status: nameOf(got.current_status).toLowerCase(), name: nameOf(got.name) };
}

/** Put the whole email and its list on the campaign's email. A PUT replaces the activity, so everything is sent. */
async function fillActivity(c: Connection, activity: string, mail: DraftMail): Promise<void> {
  const now = await c.send({ method: 'GET', path: `/emails/activities/${activity}` });
  const { campaign_activity_id, campaign_id, role, current_status, contact_list_ids, segment_ids, ...rest } = now;
  void campaign_activity_id; void campaign_id; void role; void current_status; void contact_list_ids; void segment_ids;
  await put(mail.html, c.send({ method: 'PUT', path: `/emails/activities/${activity}`, body: { ...rest, ...words(mail), format_type: CUSTOM_CODE, contact_list_ids: [mail.audience.id] } }));
}

export const constantContact: Adapter = {
  id: 'constantcontact',
  label: 'Constant Contact',
  base: () => testAddress('NEWSLETTER_CONSTANTCONTACT_API_URL', 'https://api.cc.email/v3'),
  auth: (token) => ({ Authorization: `Bearer ${token}` }),
  allow: [
    /^GET \/(account\/emails|account\/summary|contact_lists|emails)$/,
    /^POST \/emails$/,
    /^(GET|PATCH) \/emails\/[A-Za-z0-9-]{1,100}$/,
    /^(GET|PUT) \/emails\/activities\/[A-Za-z0-9-]{1,100}$/,
  ],
  draftsLink: () => LINK,
  lookAt: 'Check that the unsubscribe link shows before you send.',
  sizeNote: (html) => (html.length > SURE_HTML ? large(html) : ''),
  namedHere: true,
  async check(c) { return idOf((await c.send({ method: 'GET', path: '/account/summary' })).encoded_account_id); },
  async audiences(c): Promise<Audience[]> {
    const out = await c.send({ method: 'GET', path: '/contact_lists', query: { limit: 1000 } });
    return rows(out.lists).flatMap((l) => (idOf(l.list_id) ? [{ id: idOf(l.list_id), name: nameOf(l.name) }] : []));
  },
  // Its sender addresses have no name of their own, so the organization's name is put on the From line.
  async senders(c): Promise<Sender[]> {
    const out = await c.send({ method: 'GET', path: '/account/emails', query: { confirm_status: 'CONFIRMED' } });
    const name = c.setting('from_name');
    return rows(out).flatMap((a) => {
      const email = nameOf(a.email_address);
      return email && (!a.confirm_status || a.confirm_status === 'CONFIRMED') ? [{ id: email, name: name || email, email }] : [];
    });
  },
  fill: (mail) => {
    const html = forbidden(mail.html)
      .replace(/<p\b[^>]*>\s*<a\b[^>]*href="\{\{unsubscribe_url\}\}"[^>]*>[^<]*<\/a>\s*<\/p>/g, '')
      .split(UNSUBSCRIBE_MARKER).join('').split(POSTAL_MARKER).join('')
      .replace(/(<body\b[^>]*>)/, '$1\n[[trackingImage]]');
    const text = forbidden(mail.text).split(`Unsubscribe: ${UNSUBSCRIBE_MARKER}`).join('').split(UNSUBSCRIBE_MARKER).join('').split(POSTAL_MARKER).join('').trimEnd() + '\n';
    return { html, text };
  },
  async create(c, mail, made): Promise<Made> {
    const out = await put(mail.html, c.send({ method: 'POST', path: '/emails', body: { name: mail.name, email_campaign_activities: [{ format_type: CUSTOM_CODE, ...words(mail) }] } }));
    const id = madeId(out.campaign_id, 'Constant Contact');
    made(id);
    const activity = idOf(rows(out.campaign_activities).find((a) => a.role === 'primary_email')?.campaign_activity_id) || (await primary(c, id)).activity;
    await fillActivity(c, activity, mail);
    return { id, link: LINK };
  },
  async update(c, id, mail, changed): Promise<Made> {
    const now = await primary(c, id);
    mustBeOurs(now.name, mail.ref, 'Constant Contact');
    if (now.status !== 'draft') throw new ServiceProblem('not_draft', 'It is not a draft in Constant Contact any more.');
    await fillActivity(c, now.activity, mail);
    changed();
    if (now.name !== nameOf(mail.name)) await c.send({ method: 'PATCH', path: `/emails/${id}`, body: { name: mail.name } });
    return { id, link: LINK };
  },
  async find(c, ref) {
    const out = await c.send({ method: 'GET', path: '/emails', query: { limit: 500 } });
    const hit = rows(out.campaigns).find((x) => nameOf(x.name).includes(ref) && nameOf(x.current_status).toLowerCase() === 'draft' && idOf(x.campaign_id));
    return hit ? { id: idOf(hit.campaign_id), link: LINK } : null;
  },
};
