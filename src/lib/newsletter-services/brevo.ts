// Brevo, API v3 (issue #276). Documentation read on 2026-12-27:
//   https://developers.brevo.com/reference/create-email-campaign.md  (a campaign with no scheduledAt is a draft; no plain
//     text field)
//   https://developers.brevo.com/reference/updateemailcampaign  (drafts and scheduled ones only)
//   https://developers.brevo.com/reference/get-email-campaigns.md and get-email-campaign.md  (status "draft")
//   https://developers.brevo.com/reference/get-senders.md
//   https://developers.brevo.com/reference/get-lists.md
//   https://developers.brevo.com/reference/get-account.md (organization_id) and /docs/api-key-authentication.md  (api-key header)
//   https://developers.brevo.com/docs/api-limits.md and /docs/limit-headers.md  (429)
// The unsubscribe field {{ unsubscribe }} is from Brevo's help article 209553645 as quoted by a search; the page itself
// refused to be read. Brevo documents no field for the postal address, so the one entered with the connection is written in.
// Never asked: any send, test, status or schedule path.
import { POSTAL_MARKER, UNSUBSCRIBE_MARKER } from '../newsletter-email';
import { idOf, madeId, mustBeOurs, nameOf, rows, testAddress } from './request';
import { postalHtml, postalText } from './postal';
import { ServiceProblem, type Adapter, type Audience, type Connection, type DraftMail, type Made, type Sender } from './types';

const LINK = 'https://app.brevo.com/';
const body = (mail: DraftMail) => ({
  name: mail.name, subject: mail.subject, sender: { id: Number(mail.sender.id) }, previewText: mail.preview,
  replyTo: mail.sender.email, htmlContent: mail.html, recipients: { listIds: [Number(mail.audience.id)] },
});
const PAGE = 50;

export const brevo: Adapter = {
  id: 'brevo',
  label: 'Brevo',
  base: () => testAddress('NEWSLETTER_BREVO_API_URL', 'https://api.brevo.com/v3'),
  auth: (key) => ({ 'api-key': key }),
  allow: [
    /^GET \/(account|senders|contacts\/lists|emailCampaigns)$/,
    /^POST \/emailCampaigns$/,
    /^(GET|PUT) \/emailCampaigns\/\d{1,20}$/,
  ],
  draftsLink: () => LINK,
  async check(c) { return idOf((await c.send({ method: 'GET', path: '/account' })).organization_id); },
  async audiences(c): Promise<Audience[]> {
    const out: Audience[] = [];
    for (let page = 0; page < 20; page++) {
      const got = rows((await c.send({ method: 'GET', path: '/contacts/lists', query: { limit: PAGE, offset: page * PAGE } })).lists);
      for (const l of got) if (idOf(l.id)) out.push({ id: idOf(l.id), name: nameOf(l.name), ...(Number(l.uniqueSubscribers) > 0 ? { size: Number(l.uniqueSubscribers) } : {}) });
      if (got.length < PAGE) break;
    }
    return out;
  },
  async senders(c): Promise<Sender[]> {
    const out = await c.send({ method: 'GET', path: '/senders' });
    return rows(out.senders).flatMap((s) => (idOf(s.id) && s.active !== false ? [{ id: idOf(s.id), name: nameOf(s.name), email: nameOf(s.email) }] : []));
  },
  fill: (mail, c) => ({
    html: mail.html.split(UNSUBSCRIBE_MARKER).join('{{ unsubscribe }}').split(POSTAL_MARKER).join(postalHtml(c)),
    text: mail.text.split(UNSUBSCRIBE_MARKER).join('{{ unsubscribe }}').split(POSTAL_MARKER).join(postalText(c)),
  }),
  async create(c, mail, made): Promise<Made> {
    const out = await c.send({ method: 'POST', path: '/emailCampaigns', body: body(mail) });
    const id = madeId(out.id, 'Brevo');
    made(id);
    return { id, link: LINK };
  },
  async update(c, id, mail, changed): Promise<Made> {
    const now = await c.send({ method: 'GET', path: `/emailCampaigns/${id}`, query: { excludeHtmlContent: 'true' } });
    mustBeOurs(now.name, mail.ref, 'Brevo');
    if (now.status !== 'draft') throw new ServiceProblem('not_draft', 'It is not a draft in Brevo any more.');
    await c.send({ method: 'PUT', path: `/emailCampaigns/${id}`, body: body(mail) });
    changed();
    return { id, link: LINK };
  },
  async find(c, ref) {
    const out = await c.send({ method: 'GET', path: '/emailCampaigns', query: { status: 'draft', limit: PAGE, offset: 0, sort: 'desc', excludeHtmlContent: 'true' } });
    const hit = rows(out.campaigns).find((x) => nameOf(x.name).includes(ref) && idOf(x.id));
    return hit ? { id: idOf(hit.id), link: LINK } : null;
  },
};
