// A local stand-in for the five newsletter services (issue #276), for tests only. Each route accepts only the shapes the
// adapters' documentation comments describe: an unknown path, method, header or field is answered with an error and noted in
// `problems`. Every request is recorded. It has no send or schedule route at all. All keys and names are made up.
// Each service has two accounts. The second one (OTHER_KEYS, `state.other`) uses the same ids for other audiences, senders
// and drafts, as real accounts do with small numbers.
import http from 'node:http';

export const KEYS = {
  mailchimp: 'syntheticmailchimpkey0123456789abcdef-us21',
  brevo: 'synthetic-brevo-key-0123456789',
  kit: 'synthetic-kit-key-0123456789',
  resend: 're_synthetic_broadcasts_0123456789',
  ccId: 'synthetic-cc-client',
  ccSecret: 'synthetic-cc-secret-0123456789',
};
/** A second key of the same account, where the service gives one. */
export const SPARE_KEYS = { mailchimp: 'syntheticmailchimpspare0123456789a-us21', brevo: 'synthetic-brevo-spare-0123456789', kit: 'synthetic-kit-spare-0123456789' };
/** Keys of the second account. Constant Contact's depends on who signs in: `state.cc.signsIn`. */
export const OTHER_KEYS = { mailchimp: 'syntheticmailchimpother0123456789a-us21', brevo: 'synthetic-brevo-other-0123456789', kit: 'synthetic-kit-other-0123456789', resend: 're_synthetic_other_0123456789' };

const json = (res, status, body, headers = {}) => {
  res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
  res.end(body === undefined ? '' : JSON.stringify(body));
};
const isText = (v) => typeof v === 'string';
const page = (list, after, limit) => {
  const from = after ? list.findIndex((x) => String(x.id) === after) + 1 : 0;
  return { list: list.slice(from, from + limit), more: from + limit < list.length };
};

export function createMock() {
  let n = 100;
  const state = {
    requests: [], problems: [], rules: [], delays: [],
    drafts: { mc: new Map(), brevo: new Map(), kit: new Map(), resend: new Map(), cc: new Map() },
    mc: { audiences: [{ id: 'list-a', name: 'Synthetic readers', stats: { member_count: 12 }, campaign_defaults: { from_name: 'Synthetic News', from_email: 'news@example.invalid' } }, { id: 'list-b', name: 'Synthetic <b>friends</b>', stats: { member_count: 3 }, campaign_defaults: { from_name: 'Synthetic News', from_email: 'news@example.invalid' } }] },
    brevo: { lists: [{ id: 7, name: 'Synthetic list', uniqueSubscribers: 4 }], senders: [{ id: 3, name: 'Synthetic Sender', email: 'sender@example.invalid', active: true }] },
    kit: { tags: [{ id: 11, name: 'Synthetic tag' }], segments: [{ id: 21, name: 'Synthetic segment' }] },
    resend: { segments: [{ id: 'seg-1', name: 'Synthetic segment' }], domains: [{ id: 'dom-1', name: 'example.invalid', status: 'verified' }] },
    cc: {
      lists: [{ list_id: 'cc-list-1', name: 'Synthetic contacts' }], emails: [{ email_address: 'office@example.invalid', confirm_status: 'CONFIRMED' }],
      codes: new Set(), access: new Set(), refresh: new Set(), issued: 0, expiresIn: 7200, tokenCalls: [], tokenDelay: 0,
      /** Who signs in next, and which account each code and token is for. */
      signsIn: 'first', of: new Map(),
    },
  };
  const from = { from_name: 'Synthetic News', from_email: 'news@example.invalid' };
  state.other = {
    drafts: { mc: new Map(), brevo: new Map(), kit: new Map(), resend: new Map(), cc: new Map() },
    mc: { audiences: [{ id: 'list-a', name: 'Unrelated list', stats: { member_count: 900 }, campaign_defaults: from }] },
    brevo: { lists: [{ id: 7, name: 'Unrelated list', uniqueSubscribers: 900 }], senders: [{ id: 3, name: 'Unrelated Sender', email: 'unrelated@example.invalid', active: true }] },
    kit: { tags: [{ id: 11, name: 'Unrelated tag' }], segments: [] },
    resend: { segments: [{ id: 'seg-1', name: 'Unrelated segment' }], domains: [{ id: 'dom-1', name: 'example.invalid', status: 'verified' }] },
    cc: { lists: [{ list_id: 'cc-list-1', name: 'Unrelated contacts' }], emails: [{ email_address: 'office@example.invalid', confirm_status: 'CONFIRMED' }] },
  };
  const next = () => String(++n);

  /** Make the next matching requests misbehave: {service, match:/regex of "METHOD /path"/, times, status, body, headers, drop, after}. `after` does the work first. */
  const fail = (rule) => state.rules.push({ times: 1, ...rule });
  /** Answer the next matching requests late: {service, match, ms, times}. The work is done at once, only the answer waits. */
  const slow = (rule) => state.delays.push({ times: 1, ...rule });

  const problem = (res, service, words) => { state.problems.push(`${service}: ${words}`); json(res, 400, { title: words, detail: words, message: words }); };
  /** Fields that must be exactly these (optional ones end with "?"). */
  function shape(res, service, value, fields) {
    const known = fields.map((f) => f.replace(/\?$/, ''));
    const extra = Object.keys(value ?? {}).filter((k) => !known.includes(k));
    const missing = fields.filter((f) => !f.endsWith('?') && value?.[f] === undefined);
    if (!extra.length && !missing.length) return true;
    problem(res, service, `wrong fields, extra [${extra}] missing [${missing}]`);
    return false;
  }

  function route(req, res, url, body) {
    const [, service, ...rest] = url.pathname.split('/');
    const path = `/${rest.join('/')}`;
    const line = `${req.method} ${path}`;
    const query = Object.fromEntries(url.searchParams);
    state.requests.push({ service, line, method: req.method, path, query, headers: req.headers, body });
    const late = state.delays.find((r) => r.service === service && r.match.test(line) && r.times > 0);
    if (late) {
      late.times--;
      const { end } = res;
      res.end = (...a) => { setTimeout(() => end.apply(res, a), late.ms); return res; };
    }
    const rule = state.rules.find((r) => r.service === service && r.match.test(line) && r.times > 0);
    if (rule) {
      rule.times--;
      if (rule.after) handle(req, { writeHead() {}, end() {} }, service, path, query, body, rule);
      if (rule.drop) return req.socket.destroy();
      return json(res, rule.status ?? 500, rule.body ?? { title: 'Synthetic failure' }, rule.headers);
    }
    handle(req, res, service, path, query, body);
  }

  function handle(req, res, service, path, query, body) {
    const line = `${req.method} ${path}`;
    const auth = String(req.headers.authorization ?? '');
    const has = (words) => problem(res, service, words);
    const unknown = () => has(`no such route ${line}`);
    const denied = () => json(res, 401, { title: 'API Key Invalid', detail: 'Your API key may be invalid.', message: 'unauthorized' });
    if (body !== undefined && !/^application\/json/.test(req.headers['content-type'] ?? '') && service !== 'ccauth') return has('not JSON');
    let m;
    /** The account a key opens, or null. */
    const opened = (value, make = (k) => k) => { const id = { mc: 'mailchimp' }[service] ?? service; return [KEYS[id], SPARE_KEYS[id]].some((k) => k && make(k) === value) ? state : make(OTHER_KEYS[id]) === value ? state.other : null; };

    if (service === 'mc') {
      const at = opened(auth, (k) => `Basic ${Buffer.from(`imconnected:${k}`).toString('base64')}`);
      if (!at) return denied();
      const d = at.drafts.mc;
      if (line === 'GET /') return json(res, 200, { account_id: at === state ? 'acct-first' : 'acct-other' });
      if (line === 'GET /lists') return json(res, 200, { lists: at.mc.audiences });
      if (line === 'GET /verified-domains') return json(res, 200, { domains: [{ domain: 'example.invalid', verified: true }] });
      const settings = (s) => shape(res, service, s, ['subject_line', 'preview_text', 'title', 'from_name', 'reply_to']);
      if (line === 'POST /campaigns') {
        if (!shape(res, service, body, ['type', 'recipients', 'settings']) || !settings(body.settings)) return;
        if (body.type !== 'regular' || !at.mc.audiences.some((a) => a.id === body.recipients?.list_id)) return has('bad type or list');
        const id = `mc${next()}`;
        d.set(id, { id, web_id: Number(next()), status: 'save', settings: body.settings, recipients: body.recipients });
        return json(res, 200, d.get(id));
      }
      if (line === 'GET /campaigns') {
        if (query.status !== 'save') return has('only drafts are listed');
        return json(res, 200, { campaigns: [...d.values()].filter((c) => c.status === 'save').reverse() });
      }
      if ((m = /^\/campaigns\/([\w-]+)(\/content)?$/.exec(path))) {
        const c = d.get(m[1]);
        if (!c) return json(res, 404, { title: 'Resource Not Found' });
        if (m[2] && req.method === 'PUT') {
          if (!shape(res, service, body, ['html', 'plain_text'])) return;
          Object.assign(c, { html: body.html, text: body.plain_text });
          return json(res, 200, { html: body.html });
        }
        if (!m[2] && req.method === 'GET') return json(res, 200, c);
        if (!m[2] && req.method === 'PATCH') {
          if (!shape(res, service, body, ['recipients', 'settings']) || !settings(body.settings)) return;
          Object.assign(c, { settings: body.settings, recipients: body.recipients });
          return json(res, 200, c);
        }
      }
      return unknown();
    }

    if (service === 'brevo') {
      const at = opened(req.headers['api-key']);
      if (!at) return denied();
      const d = at.drafts.brevo;
      if (line === 'GET /account') return json(res, 200, { organization_id: at === state ? 'org-first' : 'org-other', email: 'account@example.invalid' });
      if (line === 'GET /contacts/lists') return json(res, 200, { lists: at.brevo.lists.slice(Number(query.offset), Number(query.offset) + Number(query.limit)) });
      if (line === 'GET /senders') return json(res, 200, { senders: at.brevo.senders });
      const fields = ['name', 'subject', 'sender', 'previewText', 'replyTo', 'htmlContent', 'recipients'];
      const good = () => shape(res, service, body, fields) && (at.brevo.senders.some((s) => s.id === body.sender?.id) && Array.isArray(body.recipients?.listIds) && body.recipients.listIds.every(Number.isInteger) || (has('bad sender or lists'), false));
      if (line === 'POST /emailCampaigns') {
        if (!good()) return;
        const id = Number(next());
        d.set(String(id), { id, status: 'draft', ...body });
        return json(res, 201, { id });
      }
      if (line === 'GET /emailCampaigns') {
        if (query.status !== 'draft') return has('only drafts are listed');
        return json(res, 200, { campaigns: [...d.values()].filter((c) => c.status === 'draft').reverse() });
      }
      if ((m = /^\/emailCampaigns\/(\d+)$/.exec(path))) {
        const c = d.get(m[1]);
        if (!c) return json(res, 404, { code: 'document_not_found', message: 'Campaign not found' });
        if (req.method === 'GET') return json(res, 200, c);
        if (req.method === 'PUT') { if (!good()) return; Object.assign(c, body); return json(res, 204); }
      }
      return unknown();
    }

    if (service === 'kit') {
      const at = opened(req.headers['x-kit-api-key']);
      if (!at) return denied();
      const d = at.drafts.kit;
      const paged = (key, list) => { const got = page(list, query.after, Number(query.per_page)); return json(res, 200, { [key]: got.list, pagination: { has_next_page: got.more, end_cursor: String(got.list.at(-1)?.id ?? '') } }); };
      if (line === 'GET /account') return json(res, 200, { account: { id: at === state ? 501 : 502, sending_addresses: [{ email_address: 'hello@example.invalid', from_name: 'Synthetic Hello', is_verified: true }, { email_address: 'unsure@example.invalid', is_verified: false }] } });
      if (line === 'GET /tags') return paged('tags', at.kit.tags);
      if (line === 'GET /segments') return paged('segments', at.kit.segments);
      const fields = ['email_address', 'content', 'description', 'public', 'published_at', 'send_at', 'preview_text', 'subject', 'subscriber_filter'];
      const good = () => shape(res, service, body, fields) && ((body.public === false && body.send_at === null && Array.isArray(body.subscriber_filter) && !Number.isNaN(Date.parse(body.published_at))) || (has('not a draft shape'), false));
      if (line === 'POST /broadcasts') {
        if (!good()) return;
        const id = Number(next());
        d.set(String(id), { id, status: 'draft', ...body });
        return json(res, 201, { broadcast: d.get(String(id)) });
      }
      if (line === 'GET /broadcasts') return paged('broadcasts', [...d.values()].filter((c) => !query.status || c.status === query.status).reverse());
      if ((m = /^\/broadcasts\/(\d+)$/.exec(path))) {
        const c = d.get(m[1]);
        if (!c) return json(res, 404, { errors: ['Not Found'] });
        if (req.method === 'GET') return json(res, 200, { broadcast: c });
        if (req.method === 'PUT') { if (!good()) return; Object.assign(c, body); return json(res, 200, { broadcast: c }); }
      }
      return unknown();
    }

    if (service === 'resend') {
      const at = opened(auth, (k) => `Bearer ${k}`);
      if (!at) return denied();
      const d = at.drafts.resend;
      const paged = (list) => { const got = page(list, query.after, Number(query.limit)); return json(res, 200, { object: 'list', data: got.list, has_more: got.more }); };
      if (line === 'GET /segments') return paged(at.resend.segments);
      if (line === 'GET /domains') return paged(at.resend.domains);
      const fields = ['name', 'segment_id', 'from', 'reply_to', 'subject', 'preview_text', 'html', 'text'];
      const good = () => shape(res, service, body, fields) && ((Array.isArray(body.reply_to) && at.resend.segments.some((s) => s.id === body.segment_id)) || (has('bad reply_to or segment'), false));
      if (line === 'POST /broadcasts') {
        if (!good()) return;
        const id = `rb-${next()}`;
        d.set(id, { id, status: 'draft', ...body });
        return json(res, 201, { id });
      }
      if (line === 'GET /broadcasts') return paged([...d.values()].reverse());
      if ((m = /^\/broadcasts\/([\w-]+)$/.exec(path))) {
        const c = d.get(m[1]);
        if (!c) return json(res, 404, { name: 'not_found', message: 'Broadcast not found' });
        if (req.method === 'GET') return json(res, 200, c);
        if (req.method === 'PATCH') { if (!good()) return; Object.assign(c, body); return json(res, 200, { id: c.id }); }
      }
      return unknown();
    }

    if (service === 'ccauth') {
      if (line === 'GET /authorize') {
        if (query.client_id !== KEYS.ccId || query.response_type !== 'code' || !query.state || !/offline_access/.test(query.scope ?? '')) return has('bad authorize request');
        const code = `code-${next()}`;
        state.cc.codes.add(`${code} ${query.redirect_uri}`);
        state.cc.of.set(code, state.cc.signsIn);
        const to = new URL(query.redirect_uri);
        to.searchParams.set('code', code); to.searchParams.set('state', query.state);
        res.writeHead(302, { Location: to.href });
        return res.end();
      }
      if (line === 'POST /token') {
        if (auth !== `Basic ${Buffer.from(`${KEYS.ccId}:${KEYS.ccSecret}`).toString('base64')}`) return json(res, 401, { error: 'invalid_client' });
        const form = Object.fromEntries(new URLSearchParams(body));
        state.cc.tokenCalls.push(form.grant_type);
        const used = form.grant_type === 'authorization_code' ? state.cc.codes.delete(`${form.code} ${form.redirect_uri}`) : form.grant_type === 'refresh_token' && state.cc.refresh.delete(form.refresh_token);
        if (!used) return json(res, 400, { error: 'invalid_grant' });
        const i = ++state.cc.issued;
        state.cc.access.add(`synthetic-access-${i}`); state.cc.refresh.add(`synthetic-refresh-${i}`);
        const who = state.cc.of.get(form.code ?? form.refresh_token);
        state.cc.of.set(`synthetic-access-${i}`, who); state.cc.of.set(`synthetic-refresh-${i}`, who);
        return void setTimeout(() => json(res, 200, { access_token: `synthetic-access-${i}`, refresh_token: `synthetic-refresh-${i}`, expires_in: state.cc.expiresIn, token_type: 'Bearer' }), state.cc.tokenDelay);
      }
      return unknown();
    }

    if (service === 'cc') {
      if (!state.cc.access.has(auth.replace(/^Bearer /, ''))) return denied();
      const at = state.cc.of.get(auth.replace(/^Bearer /, '')) === 'other' ? state.other : state;
      const d = at.drafts.cc;
      const words = ['from_name', 'from_email', 'reply_to_email', 'subject', 'preheader', 'html_content'];
      const summary = (c) => ({ campaign_id: c.campaign_id, name: c.name, current_status: c.current_status, campaign_activities: [{ campaign_activity_id: c.activity.campaign_activity_id, role: 'primary_email' }, { campaign_activity_id: `${c.campaign_id}-preview`, role: 'permalink' }] });
      if (line === 'GET /account/summary') return json(res, 200, { encoded_account_id: at === state ? 'cc-first' : 'cc-other', organization_name: 'Synthetic Org' });
      if (line === 'GET /account/emails') return json(res, 200, at.cc.emails);
      if (line === 'GET /contact_lists') return json(res, 200, { lists: at.cc.lists });
      if (line === 'GET /emails') return json(res, 200, { campaigns: [...d.values()].reverse().slice(0, Number(query.limit ?? 50)).map(({ activity, ...c }) => c) });
      if (line === 'POST /emails') {
        const a = body?.email_campaign_activities?.[0];
        if (!shape(res, service, body, ['name', 'email_campaign_activities']) || !shape(res, service, a, ['format_type', ...words])) return;
        if (a.format_type !== 5) return has('not custom code');
        if ([...d.values()].some((c) => c.name === body.name)) return json(res, 409, [{ error_message: 'Campaign name is not unique' }]);
        const id = `cc-${next()}`;
        d.set(id, { campaign_id: id, name: body.name, current_status: 'Draft', activity: { campaign_activity_id: `${id}-main`, campaign_id: id, role: 'primary_email', current_status: 'DRAFT', ...a, contact_list_ids: [] } });
        return json(res, 200, summary(d.get(id)));
      }
      if ((m = /^\/emails\/activities\/([\w-]+)$/.exec(path))) {
        const c = [...d.values()].find((x) => x.activity.campaign_activity_id === m[1]);
        if (!c) return json(res, 404, [{ error_message: 'Not found' }]);
        if (req.method === 'GET') return json(res, 200, c.activity);
        if (req.method === 'PUT') {
          if (!shape(res, service, body, ['format_type', ...words, 'contact_list_ids'])) return;
          if (!body.contact_list_ids.every((l) => at.cc.lists.some((x) => x.list_id === l))) return has('bad list');
          if (!body.html_content.includes('[[trackingImage]]') || /\[#|\$\{|<@/.test(body.html_content)) return has('custom code not allowed');
          Object.assign(c.activity, body);
          return json(res, 200, c.activity);
        }
      }
      if ((m = /^\/emails\/([\w-]+)$/.exec(path))) {
        const c = d.get(m[1]);
        if (!c) return json(res, 404, [{ error_message: 'Not found' }]);
        if (req.method === 'GET') return json(res, 200, summary(c));
        if (req.method === 'PATCH') { if (!shape(res, service, body, ['name'])) return; c.name = body.name; return json(res, 200, summary(c)); }
      }
      return unknown();
    }
    return unknown();
  }

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const url = new URL(req.url, 'http://localhost');
      const raw = Buffer.concat(chunks).toString('utf8');
      let body;
      try { body = raw ? (url.pathname.startsWith('/ccauth') ? raw : JSON.parse(raw)) : undefined; } catch { body = raw; }
      try { route(req, res, url, body); } catch (err) { state.problems.push(`mock crashed: ${err.stack}`); json(res, 500, { title: 'mock error' }); }
    });
  });

  return {
    state, fail, slow,
    listen: (port) => new Promise((done) => server.listen(port, '127.0.0.1', done)),
    close: () => new Promise((done) => { server.closeAllConnections(); server.close(done); }),
    /** The environment that points the built server at this mock. */
    env: (port) => ({
      NEWSLETTER_MAILCHIMP_API_URL: `http://127.0.0.1:${port}/mc`, NEWSLETTER_BREVO_API_URL: `http://127.0.0.1:${port}/brevo`,
      NEWSLETTER_KIT_API_URL: `http://127.0.0.1:${port}/kit`, NEWSLETTER_RESEND_API_URL: `http://127.0.0.1:${port}/resend`,
      NEWSLETTER_CONSTANTCONTACT_API_URL: `http://127.0.0.1:${port}/cc`,
      NEWSLETTER_CONSTANTCONTACT_AUTH_URL: `http://127.0.0.1:${port}/ccauth/authorize`, NEWSLETTER_CONSTANTCONTACT_TOKEN_URL: `http://127.0.0.1:${port}/ccauth/token`,
    }),
  };
}
