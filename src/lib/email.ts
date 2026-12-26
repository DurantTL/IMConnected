// The words of the site's emails and the signed confirm token. Sending is in src/lib/mail/ (issue #248): which service,
// as whom, and what is safe to try again.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { organization } from './organization';
import { configProblem, deliver, deliverBatch, type Mail, type SendResult } from './mail/send';
import type { Purpose } from './mail/types';
import { noticeSettings, withWords } from './notice-settings';

export { emailEnv } from './mail/resend';
export type { Purpose, SendResult };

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
  const org = organization();
  const t = oneLine(title);
  const text = [
    `Thank you for sending "${t}" to ${org.name}.`,
    '',
    'Please confirm that this is your email address by opening the link below. Your story is already with our editors, and confirming simply helps us trust that we can reach you.',
    '',
    confirmUrl,
    '',
    `If you didn't send a story, you can ignore this message. Questions? Reply to this email or write to ${org.contactEmail}.`,
    '',
    `The ${org.name} team`,
  ].join('\n');
  const html = `<!doctype html><html><body style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#1d2433;max-width:560px;margin:0 auto;padding:24px;line-height:1.5">
<p>Thank you for sending &ldquo;${escHtml(t)}&rdquo; to ${escHtml(org.name)}.</p>
<p>Please confirm that this is your email address. Your story is already with our editors, and confirming simply helps us trust that we can reach you.</p>
<p style="margin:28px 0"><a href="${escHtml(confirmUrl)}" style="background:#1f4e79;color:#ffffff;text-decoration:none;padding:12px 22px;border-radius:6px;display:inline-block;font-weight:600">Confirm my story</a></p>
<p style="font-size:14px;color:#555">Or paste this link into your browser:<br>${escHtml(confirmUrl)}</p>
<p style="font-size:14px;color:#555">If you didn't send a story, you can ignore this message. Questions? Reply to this email or write to ${escHtml(org.contactEmail)}.</p>
<p>The ${escHtml(org.name)} team</p>
</body></html>`;
  return { subject: `Please confirm your ${org.name} story`, text, html };
}

type Env = Record<string, string | undefined>;

/** Is there a service and a sender to send this kind of message with? */
export function emailConfigured(env: Env = process.env, purpose: Purpose = 'editorial'): boolean {
  return configProblem(purpose, env) === null;
}

/** One message, for the given purpose. Never throws; never logs the address. */
export const postEmail = (msg: Mail & { purpose: Purpose }, settings: Env = process.env): Promise<SendResult> => deliver(msg, settings);

/** One message per recipient. Never throws; never logs addresses. */
export const postEmailBatch = (msgs: Mail[], settings: Env, purpose: Purpose): Promise<{ sent: number; failed: number }> => deliverBatch(msgs, purpose, settings);

/** Sends the confirmation email for a draft (kind 'pr': for the old pull-request path). Never throws; never logs the address. */
export async function sendConfirmationEmail(opts: { to: string; title: string; id: number; kind?: 'draft' | 'pr' }, settings: Env = process.env): Promise<SendResult> {
  const env = settings;
  const notice = noticeSettings().confirm;
  if (notice.off) return { sent: false, reason: 'turned off under Email notices' };
  const problem = configProblem('people', env);
  if (problem) return { sent: false, reason: problem };
  const secret = confirmSecret(env);
  if (!secret) return { sent: false, reason: 'confirmation secret is not configured' };

  const site = (env.SITE_URL || 'https://stories.imadventist.org').replace(/\/+$/, '');
  const url = `${site}/confirm/?t=${makeConfirmToken(opts.id, secret, Date.now(), opts.kind ?? 'draft')}`;
  return postEmail({ to: opts.to, purpose: 'people', ...withWords(buildConfirmEmail(opts.title, url), notice) }, env);
}

/** The "new story" email to an editor: only the title and church (escaped in the HTML), plus a link. `fromAgent` says the AI agent sent it. */
export function buildSubmissionNotice(title: string, church: string, link: string, fromAgent = false, kind: 'story' | 'announcement' | 'event' = 'story') {
  const org = organization();
  const t = oneLine(title);
  const c = oneLine(church);
  const what = fromAgent ? `A new story from the AI agent was added to ${org.name}.` : `A new ${kind} was submitted to ${org.name}.`;
  const text = [what, '', `Title: ${t}`, ...(c ? [`${organization().placeOne}: ${c}`] : []), '', `Open it in the dashboard: ${link}`, '', 'You get this email because "Email me when a story is submitted" is on in My account.'].join('\n');
  const html = `<!doctype html><html><body style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#1d2433;max-width:560px;margin:0 auto;padding:24px;line-height:1.5">
<p>${escHtml(what)}</p>
<p><strong>${escHtml(t)}</strong>${c ? `<br>${escHtml(c)}` : ''}</p>
<p style="margin:28px 0"><a href="${escHtml(link)}" style="background:#1f4e79;color:#ffffff;text-decoration:none;padding:12px 22px;border-radius:6px;display:inline-block;font-weight:600">Open in the dashboard</a></p>
<p style="font-size:14px;color:#555">You get this email because &ldquo;Email me when a story is submitted&rdquo; is on in My account.</p>
</body></html>`;
  return { subject: fromAgent ? `New story from the AI agent: ${t}` : `New ${kind} submission: ${t}`, text, html };
}

/** A family notice is waiting (issue #270): the kind and a link only. */
export function buildFamilyNotice(kindName: string, link: string) {
  const org = organization();
  const what = `A new family notice (${kindName.toLowerCase()}) is waiting in ${org.name}.`;
  const why = 'You get this email because you look after family notices and “Email me when a story is submitted” is on in My account.';
  const text = [what, '', `Open it in the dashboard: ${link}`, '', why.replace(/[“”]/g, '"')].join('\n');
  const html = `<!doctype html><html><body style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#1d2433;max-width:560px;margin:0 auto;padding:24px;line-height:1.5">
<p>${escHtml(what)}</p>
<p style="margin:28px 0"><a href="${escHtml(link)}" style="background:#1f4e79;color:#ffffff;text-decoration:none;padding:12px 22px;border-radius:6px;display:inline-block;font-weight:600">Open in the dashboard</a></p>
<p style="font-size:14px;color:#555">${escHtml(why)}</p>
</body></html>`;
  return { subject: `New family notice: ${kindName.toLowerCase()}`, text, html };
}

/** One summary email for a bulk submit from the AI agent: only escaped titles and dashboard links, never contacts or story text. */
export function buildBatchNotice(items: { id: number; title: string }[], site: string) {
  const org = organization();
  const n = items.length;
  const shown = items.slice(0, 20);
  const what = `${n} new draft${n === 1 ? '' : 's'} from the AI agent ${n === 1 ? 'was' : 'were'} added to ${org.name}.`;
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
  const org = organization();
  const t = oneLine(title);
  const text = [
    `Thank you for sharing "${t}" with ${org.name}.`,
    '',
    'Good news: our editors have reviewed your story and it is now published. You can read it here:',
    '',
    storyUrl,
    '',
    'We are grateful you took the time to share it with the community. Please pass the link along to anyone who might enjoy it.',
    '',
    `Questions? Reply to this email or write to ${org.contactEmail}.`,
    '',
    `The ${org.name} team`,
  ].join('\n');
  const html = `<!doctype html><html><body style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#1d2433;max-width:560px;margin:0 auto;padding:24px;line-height:1.5">
<p>Thank you for sharing &ldquo;${escHtml(t)}&rdquo; with ${escHtml(org.name)}.</p>
<p>Good news: our editors have reviewed your story and it is now published.</p>
<p style="margin:28px 0"><a href="${escHtml(storyUrl)}" style="background:#1f4e79;color:#ffffff;text-decoration:none;padding:12px 22px;border-radius:6px;display:inline-block;font-weight:600">Read your story</a></p>
<p style="font-size:14px;color:#555">Or paste this link into your browser:<br>${escHtml(storyUrl)}</p>
<p>We are grateful you took the time to share it with the community. Please pass the link along to anyone who might enjoy it.</p>
<p style="font-size:14px;color:#555">Questions? Reply to this email or write to ${escHtml(org.contactEmail)}.</p>
<p>The ${escHtml(org.name)} team</p>
</body></html>`;
  return { subject: `Your story is now on ${org.name}`, text, html };
}

/** The invite email to a new editor: only the inviter's name, the site name and the link (all escaped in the HTML). */
export function buildInviteEmail(inviterName: string, link: string, { days = 7, password = true }: { days?: number; password?: boolean } = {}) {
  const org = organization();
  const lasts = `${days} day${days === 1 ? '' : 's'}`;
  const how = password ? 'choose a password' : 'sign in with your work account';
  const who = oneLine(inviterName) || 'An administrator';
  const text = [
    `${who} invited you to help edit stories on ${org.name}.`,
    '',
    `Open the link below to ${how} and set up two-step sign-in. The link works for ${lasts}.`,
    '',
    link,
    '',
    `If you weren't expecting this, you can ignore this message.`,
  ].join('\n');
  const html = `<!doctype html><html><body style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#1d2433;max-width:560px;margin:0 auto;padding:24px;line-height:1.5">
<p>${escHtml(who)} invited you to help edit stories on ${escHtml(org.name)}.</p>
<p>Open the link to ${how} and set up two-step sign-in. The link works for ${lasts}.</p>
<p style="margin:28px 0"><a href="${escHtml(link)}" style="background:#1f4e79;color:#ffffff;text-decoration:none;padding:12px 22px;border-radius:6px;display:inline-block;font-weight:600">Accept the invite</a></p>
<p style="font-size:14px;color:#555">Or paste this link into your browser:<br>${escHtml(link)}</p>
<p style="font-size:14px;color:#555">If you weren&rsquo;t expecting this, you can ignore this message.</p>
</body></html>`;
  return { subject: `You're invited to the ${org.name} editors`, text, html };
}

/** The "no backup for a while" email to the administrators: hours, a short secret-free error and a link. */
export function buildBackupAlert(hours: number | null, lastError: string | null, link: string) {
  const org = organization();
  const when = hours === null ? 'There has not been a successful backup yet.' : `There has been no successful backup for about ${hours} hours.`;
  const err = lastError ? oneLine(lastError).slice(0, 300) : '';
  const text = [
    `${when} Nightly backups protect the stories, photos and editor accounts of ${org.name}.`,
    ...(err ? ['', `Last error: ${err}`] : []),
    '',
    `See the backup status: ${link}`,
    '',
    'You get this email once a day while backups keep failing, because you are an administrator.',
  ].join('\n');
  const html = `<!doctype html><html><body style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#1d2433;max-width:560px;margin:0 auto;padding:24px;line-height:1.5">
<p>${escHtml(when)} Nightly backups protect the stories, photos and editor accounts of ${escHtml(org.name)}.</p>
${err ? `<p>Last error: <code>${escHtml(err)}</code></p>` : ''}
<p style="margin:28px 0"><a href="${escHtml(link)}" style="background:#1f4e79;color:#ffffff;text-decoration:none;padding:12px 22px;border-radius:6px;display:inline-block;font-weight:600">See the backup status</a></p>
<p style="font-size:14px;color:#555">You get this email once a day while backups keep failing, because you are an administrator.</p>
</body></html>`;
  return { subject: `${org.name}: backups need attention`, text, html };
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

/** The most drafts a summary names; the rest are only counted. */
export const SUMMARY_LINES = 30;

/**
 * One message for several notices (issue #249): the daily summary, or what waited for quiet hours to end. Grouped by
 * kind; each line is a title and a dashboard link, nothing else.
 */
export function buildSummaryEmail(groups: { name: string; lines: { title: string; link: string }[] }[], daily: boolean, moreLink: string) {
  const org = organization();
  const total = groups.reduce((n, g) => n + g.lines.length, 0);
  let left = SUMMARY_LINES;
  const shown = groups.flatMap((g) => {
    const lines = g.lines.slice(0, left).map((l) => ({ title: mailTitle(l.title), link: l.link }));
    left -= lines.length;
    return lines.length ? [{ name: g.name, lines }] : [];
  });
  const more = total - Math.min(total, SUMMARY_LINES);
  const count = `${total} notice${total === 1 ? '' : 's'}`;
  const what = daily ? `Your daily summary from ${org.name}: ${count}.` : `Held for you: ${count} from ${org.name}.`;
  const why = 'You get this email because you chose a daily summary or quiet hours on My account.';
  const text = [what, '', ...shown.flatMap((g) => [g.name, ...g.lines.map((l) => `- ${l.title}: ${l.link}`), '']), ...(more ? [`...and ${more} more: ${moreLink}`, ''] : []), why].join('\n');
  const html = `<!doctype html><html><body style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#1d2433;max-width:560px;margin:0 auto;padding:24px;line-height:1.5">
<p>${escHtml(what)}</p>
${shown.map((g) => `<h2 style="font-size:16px;margin:20px 0 8px">${escHtml(g.name)}</h2>\n<ul>${g.lines.map((l) => `<li style="overflow-wrap:anywhere;margin-bottom:8px"><a href="${escHtml(l.link)}">${escHtml(l.title)}</a></li>`).join('')}</ul>`).join('\n')}
${more ? `<p><a href="${escHtml(moreLink)}">&hellip;and ${more} more</a></p>\n` : ''}<p style="font-size:14px;color:#555">${escHtml(why)}</p>
</body></html>`;
  return { subject: `${org.name}: ${daily ? 'your daily summary' : 'notices held for you'} (${total})`, text, html };
}
