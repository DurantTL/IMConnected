// Confirmation email (Resend HTTP API, no SDK) and the signed confirm token.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { answerText, withDeadline } from './db/deadline.mjs';
import { SITE } from './site';
import { serviceValue } from './service-secrets';

const RESEND_URL = 'https://api.resend.com/emails';
const TOKEN_TTL_SECONDS = 14 * 24 * 60 * 60;
const b64u = (b: Buffer | string) => Buffer.from(b).toString('base64url');

export function confirmSecret(env = process.env): string | null {
  const s = env.EMAIL_CONFIRM_SECRET;
  return s && s.length >= 32 ? s : null;
}

const sign = (secret: string, payload: string) => createHmac('sha256', secret).update(payload).digest();

/**
 * base64url(payload).base64url(HMAC-SHA256(secret, payload)). The payload is `d:<draft id>.<expiryUnix>` for
 * a dashboard submission, or the older `<pr number>.<expiryUnix>` that emails sent while submissions opened
 * pull requests still carry (kind 'pr'; no longer honoured: /api/confirm answers that the link isn't valid).
 */
export function makeConfirmToken(id: number, secret: string, nowMs = Date.now(), kind: 'draft' | 'pr' = 'draft'): string {
  const payload = `${kind === 'draft' ? 'd:' : ''}${id}.${Math.floor(nowMs / 1000) + TOKEN_TTL_SECONDS}`;
  return `${b64u(payload)}.${b64u(sign(secret, payload))}`;
}

export type TokenCheck = { ok: true; kind: 'draft' | 'pr'; id: number } | { ok: false; reason: 'invalid' | 'expired' };

export function verifyConfirmToken(token: string, secret: string, nowMs = Date.now()): TokenCheck {
  const parts = String(token).split('.');
  if (parts.length !== 2 || !/^[A-Za-z0-9_-]+$/.test(parts[0]) || !/^[A-Za-z0-9_-]+$/.test(parts[1])) return { ok: false, reason: 'invalid' };
  const payload = Buffer.from(parts[0], 'base64url').toString('utf8');
  const given = Buffer.from(parts[1], 'base64url');
  const expected = sign(secret, payload);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return { ok: false, reason: 'invalid' };
  const m = /^(d:)?(\d{1,9})\.(\d{1,12})$/.exec(payload);
  if (!m) return { ok: false, reason: 'invalid' };
  if (Number(m[3]) * 1000 < nowMs) return { ok: false, reason: 'expired' };
  return { ok: true, kind: m[1] ? 'draft' : 'pr', id: Number(m[2]) };
}

const escHtml = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const oneLine = (v: string) => v.replace(/\s+/g, ' ').trim();

export function buildConfirmEmail(title: string, confirmUrl: string) {
  const t = oneLine(title);
  const text = [
    `Thank you for sending "${t}" to ${SITE.name}.`,
    '',
    'Please confirm that this is your email address by opening the link below. Your story is already with our editors, and confirming simply helps us trust that we can reach you.',
    '',
    confirmUrl,
    '',
    `If you didn't send a story, you can ignore this message. Questions? Reply to this email or write to ${SITE.contactEmail}.`,
    '',
    `The ${SITE.name} team`,
  ].join('\n');
  const html = `<!doctype html><html><body style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#1d2433;max-width:560px;margin:0 auto;padding:24px;line-height:1.5">
<p>Thank you for sending &ldquo;${escHtml(t)}&rdquo; to ${escHtml(SITE.name)}.</p>
<p>Please confirm that this is your email address. Your story is already with our editors, and confirming simply helps us trust that we can reach you.</p>
<p style="margin:28px 0"><a href="${escHtml(confirmUrl)}" style="background:#1f4e79;color:#ffffff;text-decoration:none;padding:12px 22px;border-radius:6px;display:inline-block;font-weight:600">Confirm my story</a></p>
<p style="font-size:14px;color:#555">Or paste this link into your browser:<br>${escHtml(confirmUrl)}</p>
<p style="font-size:14px;color:#555">If you didn't send a story, you can ignore this message. Questions? Reply to this email or write to ${escHtml(SITE.contactEmail)}.</p>
<p>The ${escHtml(SITE.name)} team</p>
</body></html>`;
  return { subject: 'Please confirm your IMConnected story', text, html };
}

type Env = Record<string, string | undefined>;

/**
 * The environment with Resend's key and sender filled in from Connections (issue #247) where the server does not set them.
 * The server's own values always win, so an installation that sets them behaves as before.
 */
export function emailEnv(env: Env = process.env): Env {
  return {
    ...env,
    RESEND_API_KEY: serviceValue('resend', 'api_key', env),
    EMAIL_FROM: serviceValue('resend', 'from', env),
    EMAIL_REPLY_TO: serviceValue('resend', 'reply_to', env),
  };
}

/** Is there a key and a sender to send with? */
export function emailConfigured(env: Env = process.env): boolean {
  return !!serviceValue('resend', 'api_key', env) && !!serviceValue('resend', 'from', env);
}

export type SendResult = { sent: true } | { sent: false; reason: string };

const SEND_BUDGET_MS = 8000; // for one message, a retry included
const RETRY_WAIT_MAX_MS = 2000;
const sleepMs = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** One POST, at most `ms` in all. The status decides; an answer whose body never ends is dropped, not waited for. */
async function post(url: string, key: string, body: string, ms: number): Promise<Response> {
  let res: Response | undefined;
  try {
    await withDeadline(ms, async (signal) => {
      res = await fetch(url, {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body,
        signal,
      });
      await answerText(res, signal);
    });
  } catch (err) {
    if (!res) throw err;
  }
  return res!;
}

/**
 * Posts one message through the Resend HTTP API. Never throws; never logs the address. "Too many requests" (429: not
 * accepted) is tried once more, after its Retry-After (1 s without one, 2 s at most) and only within the same 8 seconds, so
 * no caller can wait longer than before. A timeout, a 5xx or anything else is never sent again: it may have been accepted.
 */
export async function postEmail(msg: { to: string; subject: string; text: string; html: string }, settings: Env = process.env): Promise<SendResult> {
  const env = emailEnv(settings);
  if (!env.RESEND_API_KEY) return { sent: false, reason: 'email sending is not configured' };
  if (!env.EMAIL_FROM) return { sent: false, reason: 'sender address is not configured' };
  const end = Date.now() + SEND_BUDGET_MS;
  const body = JSON.stringify({
    from: env.EMAIL_FROM,
    to: [msg.to],
    reply_to: env.EMAIL_REPLY_TO || SITE.contactEmail,
    subject: msg.subject,
    text: msg.text,
    html: msg.html,
  });
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await post(env.EMAIL_API_URL || RESEND_URL, env.RESEND_API_KEY, body, Math.max(1, end - Date.now()));
      if (res.ok) return { sent: true };
      const after = Number(res.headers.get('retry-after'));
      const wait = Math.min(RETRY_WAIT_MAX_MS, after > 0 ? after * 1000 : 1000);
      if (res.status !== 429 || attempt > 0 || Date.now() + wait + 500 > end) return { sent: false, reason: `the email service answered ${res.status}` };
      await sleepMs(wait);
    } catch (err) {
      return { sent: false, reason: err instanceof Error && err.name === 'TimeoutError' ? 'the email service timed out' : 'the email service could not be reached' };
    }
  }
}

const BATCH_MAX = 100; // Resend's limit per batch request
/**
 * Sends one message per recipient through Resend's batch endpoint (POST <emails URL>/batch, a JSON array), 100 at a
 * time. A 429 is retried once after its retry-after (capped at 5 s). Never throws; never logs addresses.
 */
export async function postEmailBatch(msgs: { to: string; subject: string; text: string; html: string }[], settings: Env = process.env): Promise<{ sent: number; failed: number }> {
  if (!msgs.length) return { sent: 0, failed: 0 };
  const env = emailEnv(settings);
  if (!env.RESEND_API_KEY || !env.EMAIL_FROM) return { sent: 0, failed: msgs.length };
  const url = (env.EMAIL_API_URL || RESEND_URL).replace(/\/+$/, '') + '/batch';
  let sent = 0;
  let failed = 0;
  for (let i = 0; i < msgs.length; i += BATCH_MAX) {
    const chunk = msgs.slice(i, i + BATCH_MAX);
    const body = JSON.stringify(
      chunk.map((m) => ({ from: env.EMAIL_FROM, to: [m.to], reply_to: env.EMAIL_REPLY_TO || SITE.contactEmail, subject: m.subject, text: m.text, html: m.html })),
    );
    let ok = false;
    for (let attempt = 0; attempt < 2 && !ok; attempt++) {
      try {
        const res = await post(url, env.RESEND_API_KEY, body, 8000);
        if (res.ok) ok = true;
        else if (res.status === 429 && attempt === 0) {
          const wait = Number(res.headers.get('retry-after'));
          await sleepMs(Math.min(5000, Number.isFinite(wait) && wait > 0 ? wait * 1000 : 1000));
        } else break;
      } catch {
        break;
      }
    }
    if (ok) sent += chunk.length;
    else failed += chunk.length;
  }
  return { sent, failed };
}

/** Sends the confirmation email for a draft (kind 'pr': for the old pull-request path). Never throws; never logs the address. */
export async function sendConfirmationEmail(opts: { to: string; title: string; id: number; kind?: 'draft' | 'pr' }, settings: Env = process.env): Promise<SendResult> {
  const env = emailEnv(settings);
  if (!env.RESEND_API_KEY) return { sent: false, reason: 'email sending is not configured' };
  if (!env.EMAIL_FROM) return { sent: false, reason: 'sender address is not configured' };
  const secret = confirmSecret(env);
  if (!secret) return { sent: false, reason: 'confirmation secret is not configured' };

  const site = (env.SITE_URL || 'https://stories.imadventist.org').replace(/\/+$/, '');
  const url = `${site}/confirm/?t=${makeConfirmToken(opts.id, secret, Date.now(), opts.kind ?? 'draft')}`;
  return postEmail({ to: opts.to, ...buildConfirmEmail(opts.title, url) }, env);
}

/** The "new story" email to an editor: only the title and church (escaped in the HTML), plus a link. `fromAgent` says the AI agent sent it. */
export function buildSubmissionNotice(title: string, church: string, link: string, fromAgent = false, kind: 'story' | 'announcement' | 'event' = 'story') {
  const t = oneLine(title);
  const c = oneLine(church);
  const what = fromAgent ? `A new story from the AI agent was added to ${SITE.name}.` : `A new ${kind} was submitted to ${SITE.name}.`;
  const text = [what, '', `Title: ${t}`, ...(c ? [`Church: ${c}`] : []), '', `Open it in the dashboard: ${link}`, '', 'You get this email because "Email me when a story is submitted" is on in My account.'].join('\n');
  const html = `<!doctype html><html><body style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#1d2433;max-width:560px;margin:0 auto;padding:24px;line-height:1.5">
<p>${escHtml(what)}</p>
<p><strong>${escHtml(t)}</strong>${c ? `<br>${escHtml(c)}` : ''}</p>
<p style="margin:28px 0"><a href="${escHtml(link)}" style="background:#1f4e79;color:#ffffff;text-decoration:none;padding:12px 22px;border-radius:6px;display:inline-block;font-weight:600">Open in the dashboard</a></p>
<p style="font-size:14px;color:#555">You get this email because &ldquo;Email me when a story is submitted&rdquo; is on in My account.</p>
</body></html>`;
  return { subject: fromAgent ? `New story from the AI agent: ${t}` : `New ${kind} submission: ${t}`, text, html };
}

/** One summary email for a bulk submit from the AI agent: only escaped titles and dashboard links, never contacts or story text. */
export function buildBatchNotice(items: { id: number; title: string }[], site: string) {
  const n = items.length;
  const shown = items.slice(0, 20);
  const what = `${n} new draft${n === 1 ? '' : 's'} from the AI agent ${n === 1 ? 'was' : 'were'} added to ${SITE.name}.`;
  const link = (id: number) => `${site}/admin/drafts/${id}`;
  const text = [what, '', ...shown.map((i) => `- ${oneLine(i.title)}: ${link(i.id)}`), ...(n > shown.length ? [`...and ${n - shown.length} more.`] : []), '', 'You get this email because "Email me when a story is submitted" is on in My account.'].join('\n');
  const html = `<!doctype html><html><body style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#1d2433;max-width:560px;margin:0 auto;padding:24px;line-height:1.5">
<p>${escHtml(what)}</p>
<ul>${shown.map((i) => `<li><a href="${escHtml(link(i.id))}">${escHtml(oneLine(i.title))}</a></li>`).join('')}</ul>${n > shown.length ? `<p>&hellip;and ${n - shown.length} more.</p>` : ''}
<p style="font-size:14px;color:#555">You get this email because &ldquo;Email me when a story is submitted&rdquo; is on in My account.</p>
</body></html>`;
  return { subject: `${n} new draft${n === 1 ? '' : 's'} from the AI agent`, text, html };
}

/** The "your story is published" email to a form submitter: the escaped title, a thank-you and the story link. Nothing else. */
export function buildPublishedEmail(title: string, storyUrl: string) {
  const t = oneLine(title);
  const text = [
    `Thank you for sharing "${t}" with ${SITE.name}.`,
    '',
    'Good news: our editors have reviewed your story and it is now published. You can read it here:',
    '',
    storyUrl,
    '',
    'We are grateful you took the time to share it with the community. Please pass the link along to anyone who might enjoy it.',
    '',
    `Questions? Reply to this email or write to ${SITE.contactEmail}.`,
    '',
    `The ${SITE.name} team`,
  ].join('\n');
  const html = `<!doctype html><html><body style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#1d2433;max-width:560px;margin:0 auto;padding:24px;line-height:1.5">
<p>Thank you for sharing &ldquo;${escHtml(t)}&rdquo; with ${escHtml(SITE.name)}.</p>
<p>Good news: our editors have reviewed your story and it is now published.</p>
<p style="margin:28px 0"><a href="${escHtml(storyUrl)}" style="background:#1f4e79;color:#ffffff;text-decoration:none;padding:12px 22px;border-radius:6px;display:inline-block;font-weight:600">Read your story</a></p>
<p style="font-size:14px;color:#555">Or paste this link into your browser:<br>${escHtml(storyUrl)}</p>
<p>We are grateful you took the time to share it with the community. Please pass the link along to anyone who might enjoy it.</p>
<p style="font-size:14px;color:#555">Questions? Reply to this email or write to ${escHtml(SITE.contactEmail)}.</p>
<p>The ${escHtml(SITE.name)} team</p>
</body></html>`;
  return { subject: `Your story is now on ${SITE.name}`, text, html };
}

/** The invite email to a new editor: only the inviter's name, the site name and the link (all escaped in the HTML). */
export function buildInviteEmail(inviterName: string, link: string) {
  const who = oneLine(inviterName) || 'An administrator';
  const text = [
    `${who} invited you to help edit stories on ${SITE.name}.`,
    '',
    'Open the link below to choose a password and set up two-step sign-in. The link works for 7 days.',
    '',
    link,
    '',
    `If you weren't expecting this, you can ignore this message.`,
  ].join('\n');
  const html = `<!doctype html><html><body style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#1d2433;max-width:560px;margin:0 auto;padding:24px;line-height:1.5">
<p>${escHtml(who)} invited you to help edit stories on ${escHtml(SITE.name)}.</p>
<p>Open the link to choose a password and set up two-step sign-in. The link works for 7 days.</p>
<p style="margin:28px 0"><a href="${escHtml(link)}" style="background:#1f4e79;color:#ffffff;text-decoration:none;padding:12px 22px;border-radius:6px;display:inline-block;font-weight:600">Accept the invite</a></p>
<p style="font-size:14px;color:#555">Or paste this link into your browser:<br>${escHtml(link)}</p>
<p style="font-size:14px;color:#555">If you weren&rsquo;t expecting this, you can ignore this message.</p>
</body></html>`;
  return { subject: `You're invited to the ${SITE.name} editors`, text, html };
}

/** The "no backup for a while" email to the administrators: hours, a short secret-free error and a link. */
export function buildBackupAlert(hours: number | null, lastError: string | null, link: string) {
  const when = hours === null ? 'There has not been a successful backup yet.' : `There has been no successful backup for about ${hours} hours.`;
  const err = lastError ? oneLine(lastError).slice(0, 300) : '';
  const text = [
    `${when} Nightly backups protect the stories, photos and editor accounts of ${SITE.name}.`,
    ...(err ? ['', `Last error: ${err}`] : []),
    '',
    `See the backup status: ${link}`,
    '',
    'You get this email once a day while backups keep failing, because you are an administrator.',
  ].join('\n');
  const html = `<!doctype html><html><body style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#1d2433;max-width:560px;margin:0 auto;padding:24px;line-height:1.5">
<p>${escHtml(when)} Nightly backups protect the stories, photos and editor accounts of ${escHtml(SITE.name)}.</p>
${err ? `<p>Last error: <code>${escHtml(err)}</code></p>` : ''}
<p style="margin:28px 0"><a href="${escHtml(link)}" style="background:#1f4e79;color:#ffffff;text-decoration:none;padding:12px 22px;border-radius:6px;display:inline-block;font-weight:600">See the backup status</a></p>
<p style="font-size:14px;color:#555">You get this email once a day while backups keep failing, because you are an administrator.</p>
</body></html>`;
  return { subject: `${SITE.name}: backups need attention`, text, html };
}

export type WorkflowKind = 'review' | 'changes' | 'approved' | 'assigned';

/** The setting's label on My account, also named at the foot of its email. */
export const WORKFLOW_LABEL: Record<WorkflowKind, string> = {
  review: 'Email me when a draft is sent for review',
  changes: 'Email me when changes are requested on my draft',
  approved: 'Email me when my draft is approved',
  assigned: 'Email me when a draft is assigned to me',
};

const WORKFLOW_TEXT: Record<WorkflowKind, { subject: string; what: string }> = {
  review: { subject: 'Ready for review', what: 'A draft was sent for review.' },
  changes: { subject: 'Changes requested', what: 'An editor asked for changes to your draft. Their note is waiting for you in the dashboard.' },
  approved: { subject: 'Approved', what: 'Your draft was approved. Approving does not publish it.' },
  assigned: { subject: 'Assigned to you', what: 'A draft was assigned to you.' },
};

// Invisible format characters are removed, but not the ones real text needs: the joiners (U+200D for emoji, U+200C for
// Persian and Indic words), the visible Arabic and Syriac number marks, and the tags of the regional flag emoji.
const KEPT_FORMAT = /(\u{1F3F4}[\u{E0020}-\u{E007E}]+\u{E007F}|[\u200C\u200D\u0600-\u0605\u06DD\u070F\u0890\u0891\u08E2])|\p{Cf}/gu;

/** Text as one well-formed line: no line breaks, control, text-direction or other invisible characters (also used for author names, #184). */
export const plainLine = (v: string): string =>
  oneLine(String(v).toWellFormed().replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ').replace(KEPT_FORMAT, (_, kept: string | undefined) => kept ?? ''));
/** Is anything left that a reader could see? */
export const hasVisibleText = (v: string): boolean => !!v.replace(/[\s\p{Default_Ignorable_Code_Point}\p{M}]/gu, '');

/**
 * A title as one safe line: well-formed, no line breaks, control, text-direction or other invisible characters (no header
 * tricks), at most 150 characters. A title with nothing visible left is "Untitled story".
 */
export function mailTitle(title: string): string {
  const t = plainLine(title);
  if (!hasVisibleText(t)) return 'Untitled story';
  const chars = [...t];
  return chars.length > 150 ? chars.slice(0, 149).join('') + '\u2026' : t;
}

/** A workflow email (issue #181): what happened, the escaped title and a dashboard link. Never story or note text, names or contacts. */
export function buildWorkflowEmail(kind: WorkflowKind, title: string, link: string) {
  const t = mailTitle(title);
  const { subject, what } = WORKFLOW_TEXT[kind];
  const why = `You get this email because "${WORKFLOW_LABEL[kind]}" is on in My account.`;
  const text = [what, '', `Title: ${t}`, '', `Open it in the dashboard: ${link}`, '', why].join('\n');
  const html = `<!doctype html><html><body style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#1d2433;max-width:560px;margin:0 auto;padding:24px;line-height:1.5">
<p>${escHtml(what)}</p>
<p style="overflow-wrap:anywhere"><strong>${escHtml(t)}</strong></p>
<p style="margin:28px 0"><a href="${escHtml(link)}" style="background:#1f4e79;color:#ffffff;text-decoration:none;padding:12px 22px;border-radius:6px;display:inline-block;font-weight:600">Open in the dashboard</a></p>
<p style="font-size:14px;color:#555">${escHtml(why)}</p>
</body></html>`;
  return { subject: `${subject}: ${t}`, text, html };
}
