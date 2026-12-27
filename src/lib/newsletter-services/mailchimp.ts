// Mailchimp, Marketing API 3.0 (issue #276). Documentation read on 2026-12-27:
//   https://mailchimp.com/developer/marketing/api/campaigns/add-campaign/
//   https://mailchimp.com/developer/marketing/api/campaigns/get.md  (status "save" is a draft; web_id and its web page)
//   https://mailchimp.com/developer/marketing/api/campaign-content/set-campaign-content/
//   https://mailchimp.com/developer/marketing/api/campaigns/update-campaign-settings/
//   https://mailchimp.com/developer/marketing/api/campaigns/list-campaigns/
//   https://mailchimp.com/developer/marketing/api/lists/list.md
//   https://mailchimp.com/developer/marketing/api/root/list-api-root-resources.md  (GET /: account_id)
//   https://mailchimp.com/developer/marketing/api/verified-domains/list-sending-domains.md
//   https://mailchimp.com/developer/marketing/api-concepts/authentication.md  (basic auth, any user name)
//   https://mailchimp.com/developer/marketing/docs/errors/  (problem+json; 429 above 10 connections)
//   https://mailchimp.com/help/all-the-merge-tags-cheat-sheet/  (*|UNSUB|*, *|LIST:ADDRESS|*, *|HTML:LIST_ADDRESS_HTML|*)
// The "-usNN" end of a key names the data center in the address; the pages above do not describe it.
// Never asked: any send, schedule, test or member path.
import { POSTAL_MARKER, UNSUBSCRIBE_MARKER } from '../newsletter-email';
import { idOf, madeId, mustBeOurs, nameOf, rows, testAddress } from './request';
import { ServiceProblem, type Adapter, type Audience, type Connection, type DraftMail, type Made, type Sender } from './types';

/** The data center a key belongs to. Nothing else may become part of the address. */
export const dataCenter = (key: string): string => /^[A-Za-z0-9]{8,100}-(us[1-9]\d{0,2})$/.exec(key)?.[1] ?? '';

const web = (key: string, path: string) => `https://${dataCenter(key) || 'us1'}.admin.mailchimp.com/campaigns/${path}`;
const linkTo = (c: Connection, webId: unknown) => {
  const dc = c.setting('dc');
  return /^\d{1,20}$/.test(String(webId)) ? `https://${dc || 'us1'}.admin.mailchimp.com/campaigns/show/?id=${String(webId)}` : `https://${dc || 'us1'}.admin.mailchimp.com/campaigns/`;
};

const settings = (mail: DraftMail) => ({ subject_line: mail.subject, preview_text: mail.preview, title: mail.name, from_name: mail.sender.name, reply_to: mail.sender.email });
const content = (c: Connection, id: string, mail: DraftMail) => c.send({ method: 'PUT', path: `/campaigns/${id}/content`, body: { html: mail.html, plain_text: mail.text } });
const lists = (c: Connection, fields: string) => c.send({ method: 'GET', path: '/lists', query: { count: 1000, fields } });

export const mailchimp: Adapter = {
  id: 'mailchimp',
  label: 'Mailchimp',
  base: ({ key }) => {
    const dc = dataCenter(key);
    return dc ? testAddress('NEWSLETTER_MAILCHIMP_API_URL', `https://${dc}.api.mailchimp.com/3.0`) : null;
  },
  auth: (key) => ({ Authorization: `Basic ${Buffer.from(`imconnected:${key}`).toString('base64')}` }),
  allow: [
    /^GET \/$/,
    /^GET \/(lists|verified-domains|campaigns)$/,
    /^POST \/campaigns$/,
    /^(GET|PATCH) \/campaigns\/[A-Za-z0-9_-]{1,100}$/,
    /^PUT \/campaigns\/[A-Za-z0-9_-]{1,100}\/content$/,
  ],
  draftsLink: ({ key }) => web(key, ''),
  async check(c) { return idOf((await c.send({ method: 'GET', path: '/', query: { fields: 'account_id' } })).account_id); },
  async audiences(c): Promise<Audience[]> {
    const out = await lists(c, 'lists.id,lists.name,lists.stats.member_count');
    return rows(out.lists).flatMap((l) => (idOf(l.id) ? [{ id: idOf(l.id), name: nameOf(l.name), ...(Number.isInteger(l.stats?.member_count) ? { size: l.stats.member_count as number } : {}) }] : []));
  },
  // Mailchimp has no list of verified senders: the From name and address each audience is set up with are offered.
  async senders(c): Promise<Sender[]> {
    const out = await lists(c, 'lists.campaign_defaults.from_name,lists.campaign_defaults.from_email');
    const domains = await c.send({ method: 'GET', path: '/verified-domains' }).catch(() => ({}));
    const verified = new Set(rows(domains.domains).filter((d) => d.verified === true || d.authenticated === true).map((d) => nameOf(d.domain).toLowerCase()));
    const seen = new Map<string, Sender>();
    for (const l of rows(out.lists)) {
      const name = nameOf(l.campaign_defaults?.from_name), email = nameOf(l.campaign_defaults?.from_email);
      if (!email) continue;
      const id = `${name} <${email}>`;
      const unsure = verified.size > 0 && !verified.has(email.split('@').pop()!.toLowerCase());
      seen.set(id, { id, name: name || email, email, ...(unsure ? { note: 'its domain is not verified in Mailchimp' } : {}) });
    }
    return [...seen.values()];
  },
  fill: (mail) => ({
    html: mail.html.split(UNSUBSCRIBE_MARKER).join('*|UNSUB|*').split(POSTAL_MARKER).join('*|HTML:LIST_ADDRESS_HTML|*'),
    text: mail.text.split(UNSUBSCRIBE_MARKER).join('*|UNSUB|*').split(POSTAL_MARKER).join('*|LIST:ADDRESS|*'),
  }),
  async create(c, mail, made): Promise<Made> {
    const out = await c.send({ method: 'POST', path: '/campaigns', body: { type: 'regular', recipients: { list_id: mail.audience.id }, settings: settings(mail) } });
    const id = madeId(out.id, 'Mailchimp');
    made(id);
    await content(c, id, mail);
    return { id, link: linkTo(c, out.web_id) };
  },
  async update(c, id, mail, changed): Promise<Made> {
    const now = await c.send({ method: 'GET', path: `/campaigns/${id}`, query: { fields: 'id,web_id,status,settings.title' } });
    mustBeOurs(now.settings?.title, mail.ref, 'Mailchimp');
    if (now.status !== 'save') throw new ServiceProblem('not_draft', 'It is not a draft in Mailchimp any more.');
    await content(c, id, mail);
    changed();
    await c.send({ method: 'PATCH', path: `/campaigns/${id}`, body: { recipients: { list_id: mail.audience.id }, settings: settings(mail) } });
    return { id, link: linkTo(c, now.web_id) };
  },
  async find(c, ref) {
    const out = await c.send({ method: 'GET', path: '/campaigns', query: { status: 'save', count: 100, sort_field: 'create_time', sort_dir: 'DESC', fields: 'campaigns.id,campaigns.web_id,campaigns.settings.title' } });
    const hit = rows(out.campaigns).find((x) => nameOf(x.settings?.title).includes(ref) && idOf(x.id));
    return hit ? { id: idOf(hit.id), link: linkTo(c, hit.web_id) } : null;
  },
};
