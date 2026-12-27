// A stand-in for Meta's Graph API, written after Meta's published documentation as read on 2026-12-27
// (docs/SOCIAL-POSTING.md lists the pages). It is not Meta: what it assumes is listed below, and none of it has been
// checked against the real service.
//
// Assumptions:
//  A1  Answers to a failed call are {"error":{message,type,code,error_subcode,is_transient,fbtrace_id}} with a 4xx or 5xx
//      status. The error guide does not list is_transient; the site reads it when present.
//  A2  appsecret_proof is required on every call that carries a token (the app setting "Require App Secret" is on).
//  A3  A login code is used once; a long-lived user token comes from fb_exchange_token; Page tokens come from
//      /{user}/accounts and are refused once the person's permissions are deleted.
//  A4  A photo uploaded with published=false shows nowhere until a post attaches it.
//  A5  An Instagram picture address is fetched by Meta when the container is made (the documentation says Meta "cURLs" the
//      media; it does not say exactly when). A JPEG that can't be fetched makes the container call fail with 9004/2207052.
//  A6  A carousel's children and the carousel report status_code IN_PROGRESS, then FINISHED; ERROR and EXPIRED are final.
//  A7  Publishing the same container twice is refused, and a published one reports status_code PUBLISHED.
// Behaviors for tests: mock.next(op, what) applies to the next call of that op: {error:{code,subcode,status,transient,message}},
// {error:{..., done:true}} (do it, then answer with that error), 'lost' (do it, then drop the connection), 'hang' (never answer), {hang:true, done:true} (do it, never answer),
// 'html' (a proxy's 502 page), 'garbage' (200 that is not JSON), {delay:ms}, {status:'IN_PROGRESS'|'ERROR'|'EXPIRED'}.
import http from 'node:http';
import { createHmac, randomBytes } from 'node:crypto';

export const APP_ID = '123456789012345';
export const APP_SECRET = 'mockappsecret0123456789abcdef';

export function createMock() {
  const mock = {
    calls: [], posts: [], media: [], photos: new Map(), containers: new Map(), fetched: [], codes: new Map(), tokens: new Map(), revoked: false, scope: '',
    granted: null, // permissions granted; null = all that were asked
    pages: [{ id: '1001', name: 'Grace Valley Test Page', tasks: ['CREATE_CONTENT', 'MANAGE'], ig: { id: '2001', username: 'gracevalleytest' } }, { id: '1002', name: 'Second Page (no Instagram)', tasks: ['CREATE_CONTENT'], ig: null }],
    accessEnds: Math.floor(Date.now() / 1000) + 60 * 24 * 3600,
    afterPublish: null, // what the container's status answers once publishing was tried: 'lost' or a status_code
    queue: new Map(),
    next(op, what) { (this.queue.get(op) ?? this.queue.set(op, []).get(op)).push(what); },
    reset() { this.calls.length = 0; this.posts.length = 0; this.media.length = 0; this.photos.clear(); this.containers.clear(); this.fetched.length = 0; this.queue.clear(); this.afterPublish = null; this.revoked = false; },
    count(op) { return this.calls.filter((c) => c.op === op).length; },
  };
  const id = () => String(10_000_000_000 + Math.floor(Math.random() * 9_000_000_000));
  const proof = (token) => createHmac('sha256', APP_SECRET).update(token).digest('hex');

  async function params(req, url) {
    const out = Object.fromEntries(url.searchParams);
    if (req.method !== 'POST') return { out, file: null };
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks), type = req.headers['content-type'] ?? '';
    if (type.startsWith('multipart/')) {
      const form = await new Response(raw, { headers: { 'content-type': type } }).formData();
      let file = null;
      for (const [k, v] of form) if (typeof v === 'string') out[k] = v; else file = Buffer.from(await v.arrayBuffer());
      return { out, file };
    }
    for (const [k, v] of new URLSearchParams(raw.toString())) out[k] = v;
    return { out, file: null };
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://mock');
      const send = (status, body) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
      const fail = (status, code, message, extra = {}) => send(status, { error: { message, type: 'OAuthException', code, fbtrace_id: 'mock', ...extra } });

      if (url.pathname === '/dialog/oauth') {
        const code = randomBytes(9).toString('hex');
        mock.scope = url.searchParams.get('scope') ?? '';
        mock.configId = url.searchParams.get('config_id') ?? '';
        mock.codes.set(code, url.searchParams.get('redirect_uri'));
        const back = new URL(url.searchParams.get('redirect_uri'));
        back.searchParams.set('code', code);
        back.searchParams.set('state', url.searchParams.get('state') ?? '');
        mock.lastRedirect = back.href;
        res.writeHead(302, { Location: back.href });
        return res.end();
      }
      const m = /^\/(v\d+\.\d+)\/(.+)$/.exec(url.pathname);
      if (!m) return fail(404, 803, 'Unknown path');
      mock.version = m[1];
      const path = m[2];
      const { out: p, file } = await params(req, url);
      const parts = path.split('/');
      const op = path === 'oauth/access_token' ? (p.grant_type ? 'exchange' : 'token')
        : path === 'me' ? 'me' : path === 'debug_token' ? 'debug'
          : parts[1] === 'permissions' ? (req.method === 'DELETE' ? 'revoke' : 'permissions')
            : parts[1] === 'accounts' ? 'accounts' : parts[1] === 'photos' ? 'photo' : parts[1] === 'feed' ? 'feed'
              : parts[1] === 'media' ? (p.media_type === 'CAROUSEL' ? 'carousel' : 'media') : parts[1] === 'media_publish' ? 'publish'
                : p.fields === 'status_code' ? 'status' : p.fields === 'permalink' || p.fields === 'permalink_url' ? 'permalink' : 'name';
      mock.calls.push({ op, method: req.method, path, params: p, size: file?.length ?? 0, at: Date.now() });
      const what = mock.queue.get(op)?.shift();
      if (what === 'hang' && !what.done) return;
      if (what === 'html') { res.writeHead(502, { 'Content-Type': 'text/html' }); return res.end('<h1>Bad gateway</h1>'); }
      if (what === 'garbage') { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end('<p>hello</p>'); }
      const wrong = () => fail(what.error.status ?? 400, what.error.code, what.error.message ?? `Mock error ${what.error.code}`, { error_subcode: what.error.subcode, is_transient: what.error.transient });
      if (what?.error && !what.error.done) { if (op === 'publish' && mock.containers.has(p.creation_id)) mock.containers.get(p.creation_id).tried = true; return wrong(); }
      if (what?.delay) await new Promise((r) => setTimeout(r, what.delay));
      const answer = (body) => {
        if (what === 'lost') return req.socket.destroy();
        if (what?.error) return wrong();
        if (what?.done) return;
        send(200, body);
      };

      if (op === 'token') {
        if (p.client_id !== APP_ID || p.client_secret !== APP_SECRET) return fail(400, 101, 'Error validating client secret.');
        if (mock.codes.get(p.code) !== p.redirect_uri) return fail(400, 100, 'This authorization code has been used or is invalid.');
        mock.codes.delete(p.code);
        const t = `SHORT${randomBytes(12).toString('hex')}`; mock.tokens.set(t, 'short');
        return answer({ access_token: t, token_type: 'bearer', expires_in: 3600 });
      }
      if (op === 'exchange') {
        if (p.client_secret !== APP_SECRET || mock.tokens.get(p.fb_exchange_token) !== 'short') return fail(400, 190, 'Invalid token');
        const t = `LONG${randomBytes(12).toString('hex')}`; mock.tokens.set(t, 'user'); mock.userToken = t; mock.revoked = false;
        return answer({ access_token: t, token_type: 'bearer', expires_in: 5_184_000 });
      }
      // Everything else carries a token and its proof.
      const token = p.access_token ?? '';
      const appToken = token === `${APP_ID}|${APP_SECRET}`;
      if (p.appsecret_proof !== proof(token)) return fail(400, 100, 'Invalid appsecret_proof provided in the API argument');
      if (!appToken && (!mock.tokens.has(token) || mock.revoked)) return fail(400, 190, 'Error validating access token: the session has been invalidated.', { error_subcode: 467 });

      if (op === 'me') return answer({ id: '555' });
      if (op === 'permissions') {
        const asked = (mock.granted ?? (mock.scope ? mock.scope.split(',') : ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts', 'instagram_basic', 'instagram_content_publish']));
        return answer({ data: asked.map((permission) => ({ permission, status: 'granted' })) });
      }
      if (op === 'revoke') { if (!appToken) return fail(403, 200, 'Permissions error'); mock.revoked = true; return answer({ success: true }); }
      if (op === 'accounts') {
        return answer({ data: mock.pages.map((pg) => {
          const t = `PAGE${pg.id}${randomBytes(8).toString('hex')}`; mock.tokens.set(t, `page:${pg.id}`);
          return { id: pg.id, name: pg.name, tasks: pg.tasks, access_token: t, ...(pg.ig ? { instagram_business_account: pg.ig } : {}) };
        }), paging: {} });
      }
      if (op === 'debug') return answer({ data: { app_id: APP_ID, is_valid: true, expires_at: 0, data_access_expires_at: mock.accessEnds } });
      const owner = mock.tokens.get(token) ?? '';
      if (op === 'name') {
        const pg = mock.pages.find((x) => x.id === path || x.ig?.id === path);
        return pg ? answer(pg.id === path ? { id: path, name: pg.name } : { id: path, username: pg.ig.username }) : fail(400, 100, 'Unsupported get request.');
      }
      if (op === 'status') {
        const c = mock.containers.get(path);
        if (!c) return fail(400, 100, 'No such container');
        if (c.tried && mock.afterPublish === 'lost') return req.socket.destroy();
        if (c.tried && mock.afterPublish) return answer({ status_code: mock.afterPublish, id: path });
        if (what?.status) return answer({ status_code: what.status, id: path });
        return answer({ status_code: c.published ? 'PUBLISHED' : 'FINISHED', id: path });
      }
      if (op === 'permalink') {
        const post = mock.posts.find((x) => x.id === path) ?? mock.media.find((x) => x.id === path);
        if (!post) return fail(400, 100, 'No such post');
        return answer(p.fields === 'permalink' ? { permalink: `https://www.instagram.com/p/${path}/`, id: path } : { permalink_url: `https://www.facebook.com/${path}`, id: path });
      }
      const target = parts[0];
      if (op === 'photo' || op === 'feed') {
        if (owner !== `page:${target}`) return fail(403, 200, 'Permissions error');
        if (op === 'photo') {
          if (!file || file[0] !== 0xff || file[1] !== 0xd8) return fail(400, 100, 'Invalid parameter');
          const pid = id(); mock.photos.set(pid, { bytes: file, published: p.published !== 'false' });
          return answer({ id: pid });
        }
        const attached = [];
        for (let i = 0; p[`attached_media[${i}]`]; i++) {
          const fbid = JSON.parse(p[`attached_media[${i}]`]).media_fbid;
          if (!mock.photos.has(fbid)) return fail(400, 100, 'Invalid attached media');
          attached.push(fbid);
        }
        const post = { id: `${target}_${id()}`, message: p.message ?? '', attached };
        mock.posts.push(post);
        return answer({ id: post.id });
      }
      const page = mock.pages.find((x) => x.ig?.id === target);
      if (!page || owner !== `page:${page.id}`) return fail(403, 10, 'Application does not have permission for this action');
      if (op === 'media') {
        let bytes;
        try {
          const got = await fetch(p.image_url, { redirect: 'manual' });
          bytes = Buffer.from(await got.arrayBuffer());
          mock.fetched.push({ url: p.image_url, status: got.status, type: got.headers.get('content-type'), robots: got.headers.get('x-robots-tag'), bytes });
          if (got.status !== 200 || bytes[0] !== 0xff) throw new Error('not a jpeg');
        } catch {
          return fail(400, 9004, `The media could not be fetched from this uri: ${p.image_url}`, { error_subcode: 2207052 });
        }
        const cid = id(); mock.containers.set(cid, { kind: 'image', bytes, caption: p.caption ?? '', child: p.is_carousel_item === 'true' });
        return answer({ id: cid });
      }
      if (op === 'carousel') {
        const children = String(p.children ?? '').split(',');
        if (children.length < 2 || children.length > 10 || !children.every((c) => mock.containers.get(c)?.child)) return fail(400, 100, 'Invalid children');
        const cid = id(); mock.containers.set(cid, { kind: 'carousel', children, caption: p.caption ?? '' });
        return answer({ id: cid });
      }
      if (op === 'publish') {
        const c = mock.containers.get(p.creation_id);
        if (!c || c.published) return fail(400, 9007, 'Media is not available for publishing');
        c.published = true; c.tried = true;
        const post = { id: id(), caption: c.caption, pictures: c.kind === 'carousel' ? c.children.length : 1 };
        mock.media.push(post);
        return answer({ id: post.id });
      }
      return fail(400, 100, 'Unsupported request');
    } catch (err) {
      res.writeHead(500); res.end(String(err));
    }
  });

  mock.listen = (port) => new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  mock.close = () => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); });
  mock.env = (port) => ({ META_TEST_ENDPOINTS: '1', META_GRAPH_URL: `http://127.0.0.1:${port}`, META_DIALOG_URL: `http://127.0.0.1:${port}/dialog/oauth` });
  return mock;
}
