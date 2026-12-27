// Kit (formerly ConvertKit), API v4 (issue #276). Documentation read on 2026-12-27:
//   https://developers.kit.com/api-reference/authentication.md  (X-Kit-Api-Key)
//   https://developers.kit.com/api-reference/broadcasts/create-a-broadcast.md  (public false and send_at null is a draft;
//     {{ unsubscribe_url }} and {{ address }})
//   https://developers.kit.com/api-reference/broadcasts/update-a-broadcast.md
//   https://developers.kit.com/api-reference/broadcasts/list-broadcasts.md  (status, description, pages)
//   https://developers.kit.com/api-reference/accounts/get-current-account.md  (account id, sending_addresses)
//   https://developers.kit.com/api-reference/broadcasts/get-a-broadcast.md  (status, description)
//   https://developers.kit.com/api-reference/tags/list-tags.md and /segments/list-segments.md
//   https://developers.kit.com/api-reference/rate-limits.md  (120 a minute; 429 with no Retry-After)
// Kit documents no field for plain text and no web address for one broadcast.
// Never asked: any send or subscriber path, and never with a send time.
import { POSTAL_MARKER, UNSUBSCRIBE_MARKER } from '../newsletter-email';
import { idOf, madeId, mustBeOurs, nameOf, rows, testAddress } from './request';
import { ServiceProblem, type Adapter, type Audience, type Connection, type DraftMail, type Made, type Sender } from './types';

const LINK = 'https://app.kit.com/campaigns';
/** No filter at all means every subscriber. */
const filter = (audience: string) => {
  const m = /^(tag|segment)-(\d{1,20})$/.exec(audience);
  return m ? [{ all: [{ type: m[1], ids: [Number(m[2])] }], any: null, none: null }] : [];
};
const body = (mail: DraftMail) => ({
  email_address: mail.sender.email, content: mail.html, description: mail.name, public: false,
  published_at: new Date().toISOString(), send_at: null, preview_text: mail.preview, subject: mail.subject,
  subscriber_filter: filter(mail.audience.id),
});
/** Up to 5,000 of one kind, a thousand at a time. */
async function all(c: Connection, path: '/tags' | '/segments' | '/broadcasts', key: string, extra: Record<string, string> = {}) {
  const out: Record<string, any>[] = [];
  let after = '';
  for (let page = 0; page < 5; page++) {
    const got = await c.send({ method: 'GET', path, query: { per_page: 1000, ...extra, ...(after ? { after } : {}) } });
    out.push(...rows(got[key]));
    after = got.pagination?.has_next_page ? nameOf(got.pagination.end_cursor) : '';
    if (!after) break;
  }
  return out;
}

export const kit: Adapter = {
  id: 'kit',
  label: 'Kit',
  base: () => testAddress('NEWSLETTER_KIT_API_URL', 'https://api.kit.com/v4'),
  auth: (key) => ({ 'X-Kit-Api-Key': key }),
  allow: [
    /^GET \/(account|tags|segments|broadcasts)$/,
    /^POST \/broadcasts$/,
    /^(GET|PUT) \/broadcasts\/\d{1,20}$/,
  ],
  draftsLink: () => LINK,
  async check(c) { return idOf((await c.send({ method: 'GET', path: '/account' })).account?.id); },
  async audiences(c): Promise<Audience[]> {
    const kinds = [['tag', 'Tag', await all(c, '/tags', 'tags')], ['segment', 'Segment', await all(c, '/segments', 'segments')]] as const;
    return [{ id: 'all', name: 'All subscribers' }, ...kinds.flatMap(([kind, word, list]) => list.flatMap((t) => (/^\d{1,20}$/.test(String(t.id)) ? [{ id: `${kind}-${t.id}`, name: `${word}: ${nameOf(t.name)}` }] : [])))];
  },
  async senders(c): Promise<Sender[]> {
    const out = await c.send({ method: 'GET', path: '/account' });
    return rows(out.account?.sending_addresses).flatMap((a) => {
      const email = nameOf(a.email_address);
      return email && a.is_verified !== false ? [{ id: email, name: nameOf(a.from_name) || email, email }] : [];
    });
  },
  fill: (mail) => ({
    html: mail.html.split(UNSUBSCRIBE_MARKER).join('{{ unsubscribe_url }}').split(POSTAL_MARKER).join('{{ address }}'),
    text: mail.text.split(UNSUBSCRIBE_MARKER).join('{{ unsubscribe_url }}').split(POSTAL_MARKER).join('{{ address }}'),
  }),
  async create(c, mail, made): Promise<Made> {
    const out = await c.send({ method: 'POST', path: '/broadcasts', body: body(mail) });
    const id = madeId(out.broadcast?.id, 'Kit');
    made(id);
    return { id, link: LINK };
  },
  async update(c, id, mail, changed): Promise<Made> {
    const now = await c.send({ method: 'GET', path: `/broadcasts/${id}` });
    mustBeOurs(now.broadcast?.description, mail.ref, 'Kit');
    if (now.broadcast?.status !== 'draft') throw new ServiceProblem('not_draft', 'It is not a draft in Kit any more.');
    await c.send({ method: 'PUT', path: `/broadcasts/${id}`, body: body(mail) });
    changed();
    return { id, link: LINK };
  },
  async find(c, ref) {
    const hit = (await all(c, '/broadcasts', 'broadcasts', { status: 'draft' })).find((x) => nameOf(x.description).includes(ref) && idOf(x.id));
    return hit ? { id: idOf(hit.id), link: LINK } : null;
  },
};
