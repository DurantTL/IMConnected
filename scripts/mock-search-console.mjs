#!/usr/bin/env node
// A local stand-in for Google's sign-in and the Search Console API (issue #281), for tests only. No real Google.
// Written from Google's documentation, read on 2026-12-27:
//   https://developers.google.com/identity/protocols/oauth2/web-server   (authorize, token, refresh, revoke, invalid_grant)
//   https://developers.google.com/identity/protocols/oauth2/native-app   (PKCE S256)
//   https://developers.google.com/webmaster-tools/v1/sites/list          and .../v1/sites (property forms, permission levels)
//   https://developers.google.com/webmaster-tools/v1/searchanalytics/query
//   https://developers.google.com/webmaster-tools/v1/errors              (error body and reasons)
// Assumptions the documentation does not settle: the exact status and words of a token error (400 `invalid_grant`, 401
// `invalid_client` are the usual OAuth ones); that a property the account can't read answers 403 `forbidden`; that
// `rows` is left out when there are none. Rows come sorted by clicks, most first, and are cut at rowLimit (1,000 when it
// is not said, 25,000 at most) after startRow, as the query page says; the order of equal clicks is Google's own (state.shuffle: another one each time).
//   node scripts/mock-search-console.mjs <port> <site address>
import http from 'node:http';
import { createHash, randomBytes } from 'node:crypto';

export const APP = { client_id: 'synthetic-app.apps.googleusercontent.com', client_secret: 'synthetic-gsc-secret-1234' };
export const SCOPE = 'https://www.googleapis.com/auth/webmasters.readonly';
const day = (d) => d.toISOString().slice(0, 10);
const addDays = (s, n) => day(new Date(Date.parse(`${s}T00:00:00Z`) + n * 86400000));

export function createMock(site) {
  const host = new URL(site).host;
  const lastDay = addDays(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(Date.now()), -3);
  const state = {
    requests: [], problems: [], codes: new Map(), access: new Set(), refresh: new Set(), revoked: [], issued: 0,
    deny: false, grantScope: SCOPE, noRefresh: false, expiresIn: 3600,
    sites: [
      { siteUrl: `${site}/`, permissionLevel: 'siteOwner' },
      { siteUrl: `sc-domain:${new URL(site).hostname}`, permissionLevel: 'siteFullUser' },
      { siteUrl: 'https://other-synthetic.example/', permissionLevel: 'siteOwner' },
      { siteUrl: `${site}/only-part/`, permissionLevel: 'siteOwner' },
      { siteUrl: 'sc-domain:elsewhere.example', permissionLevel: 'siteUnverifiedUser' },
    ],
    // words: [query, clicks, impressions, position, page path]
    words: [
      ['synthetic church picnic', 40, 500, 2.4, '/stories/synthetic-one'],
      ['youth retreat iowa synthetic', 6, 900, 11.6, '/stories/synthetic-one'],
      ['made up food pantry', 3, 300, 9.2, '/stories/synthetic-two'],
      ['synthetic camp meeting dates', 1, 250, 14.8, '/'],
      ['too few to matter', 0, 4, 12, '/stories/synthetic-two'],
      ['<script>window.pwned=1</script> synthetic', 2, 80, 10, '/stories/synthetic-one'],
      ['=HYPERLINK("x") synthetic formula', 1, 30, 30, '/'],
      ['كنيسة اصطناعية قريبة مني', 2, 60, 8.5, '/stories/synthetic-two'],
      [`synthetic${'longword'.repeat(20)}`, 1, 45, 13, '/stories/synthetic-two'],
      ['jane.synthetic@example.org bulletin', 1, 25, 12, '/'],
      ['jane synthetic at example dot org', 1, 25, 12, '/'],
      ['call 515 555 0142 synthetic', 1, 25, 12, '/'],
      [`far too long ${'x '.repeat(120)}`, 1, 25, 12, '/'],
    ],
    rules: [], delay: 0, empty: false, running: 0, most: 0,
    /** For tests: 429 from the token address, a slow revoke, a slow list of properties, a slow renewal, and rows of the test's own. */
    token429: false, revokeDelay: 0, sitesDelay: 0, renewDelay: 0, hostile: null,
  };
  const json = (res, status, body, headers = {}) => { res.writeHead(status, { 'Content-Type': 'application/json', ...headers }); res.end(JSON.stringify(body)); };
  const fail = (res, code, reason, headers) => json(res, code, { error: { errors: [{ domain: 'global', reason, message: 'Synthetic error' }], code, message: 'Synthetic error' } }, headers);

  function token(res, form) {
    if (state.token429) return json(res, 429, { error: 'rate_limit_exceeded' });
    if (form.get('client_id') !== APP.client_id || form.get('client_secret') !== APP.client_secret) return json(res, 401, { error: 'invalid_client' });
    const give = (refresh) => {
      const access = `synthetic-gsc-access-${++state.issued}`;
      state.access.add(access);
      json(res, 200, { access_token: access, expires_in: state.expiresIn, scope: state.grantScope, token_type: 'Bearer', ...(refresh ? { refresh_token: refresh } : {}) });
    };
    if (form.get('grant_type') === 'authorization_code') {
      const flow = state.codes.get(form.get('code'));
      state.codes.delete(form.get('code'));
      const challenge = createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url');
      if (!flow || flow.redirect !== form.get('redirect_uri') || flow.challenge !== challenge) return json(res, 400, { error: 'invalid_grant' });
      if (state.noRefresh) return give(null);
      const refresh = `synthetic-gsc-refresh-${++state.issued}`;
      state.refresh.add(refresh);
      return give(refresh);
    }
    if (form.get('grant_type') === 'refresh_token') {
      const ok = state.refresh.has(form.get('refresh_token'));
      return void setTimeout(() => (ok ? give(null) : json(res, 400, { error: 'invalid_grant' })), state.renewDelay);
    }
    return json(res, 400, { error: 'unsupported_grant_type' });
  }

  function rowsFor(body, property) {
    if (state.empty) return [];
    const dims = body.dimensions ?? [];
    const now = body.endDate >= lastDay;
    const filter = body.dimensionFilterGroups?.[0]?.filters?.[0];
    if (state.hostile) return state.hostile(body);
    if (dims[0] === 'date') {
      const out = [];
      for (let d = body.startDate; d <= body.endDate && d <= lastDay; d = addDays(d, 1)) out.push({ keys: [d], clicks: 1, impressions: 10, ctr: 0.1, position: 9 });
      return out;
    }
    const scale = now ? 1 : 0.5;
    const address = (p) => `${site}${p}`;
    let words = state.words.map(([q, clicks, impressions, position, page]) => ({ q, page: address(page), clicks: Math.round(clicks * scale), impressions: Math.round(impressions * scale), position: now ? position : position + 2 }));
    // A domain property also holds another website on the domain, which the page filter must leave out.
    words.push({ q: 'synthetic other subdomain', page: `https://blog.${host}/post`, clicks: 9, impressions: 90, position: 3 });
    if (!property.startsWith('sc-domain:')) words = words.filter((w) => w.page.startsWith(property));
    if (filter) words = words.filter((w) => w.page.includes(filter.expression));
    const row = (keys, r) => ({ keys, clicks: r.clicks, impressions: r.impressions, ctr: r.impressions ? r.clicks / r.impressions : 0, position: r.position });
    if (!dims.length) {
      const sum = words.reduce((a, w) => ({ clicks: a.clicks + w.clicks, impressions: a.impressions + w.impressions }), { clicks: 0, impressions: 0 });
      return [{ clicks: sum.clicks, impressions: sum.impressions, ctr: sum.clicks / (sum.impressions || 1), position: now ? 10.4 : 12.1 }];
    }
    if (dims.join() === 'query') return words.map((w) => row([w.q], w));
    if (dims.join() === 'query,page') return words.map((w) => row([w.q, w.page], w));
    if (dims.join() === 'page') {
      const pages = new Map();
      for (const w of words) {
        const p = pages.get(w.page) ?? { clicks: 0, impressions: 0, position: w.position };
        p.clicks += w.clicks; p.impressions += w.impressions; pages.set(w.page, p);
      }
      return [...pages].map(([page, p]) => row([page], p));
    }
    state.problems.push(`unexpected dimensions ${dims}`);
    return [];
  }

  function api(req, res, url, raw) {
    const bearer = (req.headers.authorization ?? '').replace(/^Bearer /, '');
    const rule = state.rules.find((r) => r.left > 0 && r.match.test(url.pathname));
    if (rule) {
      rule.left--;
      if (rule.kind === 'broken') { res.writeHead(200, { 'Content-Type': 'application/json' }); return void res.end('{"rows": [ {"keys'); }
      if (rule.kind === 'huge') { res.writeHead(200, { 'Content-Type': 'application/json' }); return void res.end(`{"rows":[],"pad":"${'x'.repeat(6 * 1024 * 1024)}"}`); }
      if (rule.kind === 'drop') return void req.socket.destroy();
      if (rule.kind === 'redirect') { res.writeHead(302, { Location: '/elsewhere' }); return void res.end(); }
      return fail(res, rule.status, rule.reason, rule.headers);
    }
    if (!state.access.has(bearer)) return fail(res, 401, 'authError');
    if (req.method === 'GET' && url.pathname === '/webmasters/v3/sites') return json(res, 200, { siteEntry: state.sites });
    const m = /^\/webmasters\/v3\/sites\/([^/]+)\/searchAnalytics\/query$/.exec(url.pathname);
    if (req.method === 'POST' && m) {
      const property = decodeURIComponent(m[1]);
      if (!state.sites.some((s) => s.siteUrl === property && s.permissionLevel !== 'siteUnverifiedUser')) return fail(res, 403, 'forbidden');
      let body;
      try { body = JSON.parse(raw); } catch { return fail(res, 400, 'parseError'); }
      const known = ['startDate', 'endDate', 'dimensions', 'type', 'dataState', 'rowLimit', 'startRow', 'dimensionFilterGroups'];
      if (Object.keys(body).some((k) => !known.includes(k)) || !/^\d{4}-\d\d-\d\d$/.test(body.startDate) || !/^\d{4}-\d\d-\d\d$/.test(body.endDate) || body.startDate > body.endDate || (body.rowLimit ?? 1) > 25000) {
        state.problems.push(`bad query ${raw.slice(0, 200)}`);
        return fail(res, 400, 'invalidParameter');
      }
      let rows = rowsFor(body, property);
      if (body.dimensions?.length && body.dimensions[0] !== 'date') rows = rows.map((r) => [r, state.shuffle ? Math.random() : 0]).sort(([a, x], [b, y]) => (b.clicks ?? 0) - (a.clicks ?? 0) || x - y).map(([r]) => r);
      rows = rows.slice(body.startRow ?? 0, (body.startRow ?? 0) + (body.rowLimit ?? 1000));
      return json(res, 200, { ...(rows.length ? { rows } : {}), responseAggregationType: 'byProperty' });
    }
    state.problems.push(`unknown ${req.method} ${url.pathname}`);
    return fail(res, 404, 'notFound');
  }

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const url = new URL(req.url, 'http://localhost');
      const raw = Buffer.concat(chunks).toString('utf8');
      state.requests.push({ method: req.method, path: url.pathname, search: url.search, raw, auth: req.headers.authorization ?? '' });
      try {
        if (url.pathname === '/auth') {
          const q = url.searchParams;
          if (q.get('client_id') !== APP.client_id || q.get('response_type') !== 'code' || q.get('access_type') !== 'offline' || q.get('code_challenge_method') !== 'S256' || !q.get('code_challenge') || !q.get('state') || q.get('scope') !== SCOPE) {
            state.problems.push(`bad authorization request ${url.search}`);
            return json(res, 400, { error: 'invalid_request' });
          }
          const to = new URL(q.get('redirect_uri'));
          to.searchParams.set('state', q.get('state'));
          if (state.deny) to.searchParams.set('error', 'access_denied');
          else {
            const code = `synthetic-gsc-code-${randomBytes(8).toString('hex')}`;
            state.codes.set(code, { challenge: q.get('code_challenge'), redirect: q.get('redirect_uri') });
            to.searchParams.set('code', code);
          }
          res.writeHead(302, { Location: to.toString() });
          return res.end();
        }
        if (url.pathname === '/token' && req.method === 'POST') return token(res, new URLSearchParams(raw));
        if (url.pathname === '/revoke' && req.method === 'POST') {
          const t = new URLSearchParams(raw).get('token');
          state.revoked.push(t);
          return void setTimeout(() => (state.refresh.delete(t) || state.access.delete(t) ? json(res, 200, {}) : json(res, 400, { error: 'invalid_token' })), state.revokeDelay);
        }
        state.most = Math.max(state.most, ++state.running);
        setTimeout(() => { state.running--; api(req, res, url, raw); }, url.pathname.endsWith('/sites') && state.sitesDelay ? state.sitesDelay : state.delay);
      } catch (err) {
        state.problems.push(`mock crashed: ${err.stack}`);
        json(res, 500, { error: { code: 500 } });
      }
    });
  });

  return {
    state, lastDay,
    /** Make the next `left` API calls fail: kind 'status' (default), 'broken', 'huge', 'drop' or 'redirect'. */
    failNext: (rule) => state.rules.push({ match: /./, left: 1, kind: 'status', status: 500, reason: 'backendError', ...rule }),
    listen: (port) => new Promise((done) => server.listen(port, '127.0.0.1', done)),
    close: () => new Promise((done) => { server.closeAllConnections(); server.close(done); }),
    env: (port) => ({
      SEARCH_CONSOLE_AUTH_URL: `http://127.0.0.1:${port}/auth`, SEARCH_CONSOLE_TOKEN_URL: `http://127.0.0.1:${port}/token`,
      SEARCH_CONSOLE_REVOKE_URL: `http://127.0.0.1:${port}/revoke`, SEARCH_CONSOLE_API_URL: `http://127.0.0.1:${port}`,
    }),
  };
}

if (process.argv[1]?.endsWith('mock-search-console.mjs')) {
  const port = Number(process.argv[2] || 4681);
  const mock = createMock(process.argv[3] || 'http://localhost:4321');
  await mock.listen(port);
  console.log(`mock Search Console on ${port}`, mock.env(port));
}
