// The requests the site makes to Resend with its default settings. scripts/fixtures/resend-requests.json was captured
// by running these against the code from before issue #248; scripts/test-email-services.mjs runs them again and
// compares byte for byte. `purpose` is ignored by the old code.
import http from 'node:http';

export const NOW = 1_800_000_000_000;
export const ENV = {
  RESEND_API_KEY: 're_madeUpKeyForCapture_000000000000',
  EMAIL_FROM: 'Synthetic News <news@example.org>',
  EMAIL_CONFIRM_SECRET: 'synthetic-confirm-secret-' + 'c'.repeat(32),
  SITE_URL: 'https://stories.example.org',
};
const msg = (E, purpose, mail) => ({ to: 'reader@example.org', purpose, ...mail });

export const CASES = [
  ['confirmation', (E, env) => E.sendConfirmationEmail({ to: 'reader@example.org', title: 'A "quoted" <title> & more', id: 7 }, env)],
  ['invite', (E, env) => E.postEmail(msg(E, 'security', E.buildInviteEmail('Synthetic Admin', 'https://stories.example.org/admin/invite/abc')), env)],
  ['published', (E, env) => E.postEmail(msg(E, 'people', E.buildPublishedEmail('Café 日本語', 'https://stories.example.org/stories/x/')), env)],
  ['workflow', (E, env) => E.postEmail(msg(E, 'editorial', E.buildWorkflowEmail('review', 'A title', 'https://stories.example.org/admin/drafts/3')), env)],
  ['reply-to', (E, env) => E.postEmail(msg(E, 'editorial', E.buildWorkflowEmail('approved', 'A title', 'https://stories.example.org/admin/drafts/3')), { ...env, EMAIL_REPLY_TO: 'reply@example.org' })],
  ['submission-batch', (E, env) => E.postEmailBatch(['a@example.org', 'b@example.org'].map((to) => ({ to, ...E.buildSubmissionNotice('T', 'C', 'https://stories.example.org/admin/drafts/1') })), env, 'editorial')],
  ['agent-batch', (E, env) => E.postEmailBatch([{ to: 'a@example.org', ...E.buildBatchNotice([{ id: 1, title: 'One' }, { id: 2, title: 'Two' }], 'https://stories.example.org') }], env, 'editorial')],
  ['backup-alert', (E, env) => E.postEmailBatch([{ to: 'a@example.org', ...E.buildBackupAlert(50, 'synthetic error', 'https://stories.example.org/admin/backups') }], env, 'security')],
];

/** Runs every case against a local server and returns what arrived. */
export async function capture(E, port) {
  const got = [];
  let name = '';
  const server = http.createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const headers = { ...req.headers };
      delete headers.host;
      got.push({ name, method: req.method, path: req.url, headers, body });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"id":"mock"}');
    });
  });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  const realNow = Date.now;
  Date.now = () => NOW;
  try {
    for (const [n, run] of CASES) {
      name = n;
      await run(E, { ...ENV, EMAIL_API_URL: `http://127.0.0.1:${port}/emails` });
    }
  } finally {
    Date.now = realNow;
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
  return got;
}
