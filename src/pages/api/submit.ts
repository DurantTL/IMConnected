import { featureOn, kindOn } from '../../lib/features';
import type { APIRoute } from 'astro';
import { organization } from '../../lib/organization';
import { clientIp, originAllowed } from '../../lib/request';
import { checkEmail, EmailCheckError } from '../../lib/email-check';
import { verifyTurnstile } from '../../lib/turnstile';
import { sendConfirmationEmail } from '../../lib/email';
import { parseSubmission, textToMarkdown, sniffImage, ValidationError } from '../../lib/submission';
import { intakeImage } from '../../lib/photo-identity';
import { getDb } from '../../lib/db';
import { createSubmissionDraft } from '../../lib/drafts';
import { notifyEditorsOfSubmission } from '../../lib/notify';
import { audit } from '../../lib/auth/audit';
import { getSection } from '../../lib/sections';
import { answerText, withDeadline } from '../../lib/db/deadline.mjs';

export const prerender = false;

// ---- simple in-memory rate limit (per container) ----
const WINDOW_MS = 60 * 60 * 1000;
const MAX_PER_WINDOW = Number(process.env.SUBMIT_RATE_LIMIT || 10);
if (process.env.NODE_ENV === 'production' && !process.env.TURNSTILE_SECRET_KEY) {
  console.warn('[submit] TURNSTILE_SECRET_KEY is not set: the Turnstile check is off');
}

for (const v of ['TURNSTILE_VERIFY_URL', 'EMAIL_API_URL', 'SES_API_URL']) {
  if (process.env.NODE_ENV === 'production' && process.env[v]) console.warn(`[submit] ${v} is set: it is for local testing only`);
}

const hits = new Map<string, number[]>();
function rateLimited(ip: string): boolean {
  const now = Date.now();
  const list = (hits.get(ip) ?? []).filter((t) => now - t < WINDOW_MS);
  list.push(now);
  hits.set(ip, list);
  if (hits.size > 5000) hits.clear();
  return list.length > MAX_PER_WINDOW;
}

function respond(request: Request, status: number, payload: { ok: boolean; error?: string }, kind = 'story') {
  const wantsJson = (request.headers.get('accept') || '').includes('application/json');
  if (wantsJson) {
    return new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json' } });
  }
  // No-JS fallback
  if (payload.ok) return new Response(null, { status: 303, headers: { Location: kind === 'announcement' || kind === 'event' ? `/submit/thanks/?type=${kind}` : '/submit/thanks/' } });
  const msg = (payload.error || 'Something went wrong.').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return new Response(
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Submission problem</title><body style="font-family:system-ui;max-width:640px;margin:48px auto;padding:0 16px"><h1>We couldn’t send your submission</h1><p>${msg}</p>${status === 404 ? '' : '<p>Use your browser’s Back button to return to the form and try again. What you typed should still be there; choose any photos again if they are gone.</p>'}</body>`,
    { status, headers: { 'Content-Type': 'text/html; charset=utf-8' } },
  );
}

const UNAVAILABLE = 'Submissions are temporarily unavailable. Please email us your story.';
const siteUrl = () => (process.env.SITE_URL || 'https://stories.imadventist.org').replace(/\/+$/, '');

/** Neutralise Discord Markdown so a title can't format or link the ping. */
const discordEsc = (v: string) => v.replace(/[\\*_~`|<>\[\]()#-]/g, (m) => '\\' + m).replace(/\s+/g, ' ');

async function notifyDiscord(text: string) {
  const url = process.env.DISCORD_WEBHOOK_URL;
  if (!url) return;
  // The 5 seconds cover the whole answer (see db/deadline.mjs): a timer of our own is not enough either.
  await withDeadline(5000, async (signal) => {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: text.slice(0, 1900), allowed_mentions: { parse: [] } }),
      signal,
    });
    await answerText(res, signal, 10_000);
  }).catch((e) => console.error('[submit] discord notify failed', e instanceof Error ? e.name : 'error'));
}

export const POST: APIRoute = async ({ request, clientAddress }) => {
  if (!originAllowed(request)) return respond(request, 403, { ok: false, error: `Submissions must come from the ${organization().name} website.` });

  // Issue #296: the form is turned off.
  if (!featureOn('form')) return respond(request, 404, { ok: false, error: `${organization().name} is not taking submissions through the website right now.` });

  const ip = clientIp(request, clientAddress);
  if (rateLimited(ip)) return respond(request, 429, { ok: false, error: 'Too many submissions. Please try again later.' });

  // The story must never be lost: with no database, say so before the visitor spends time on the form.
  try {
    getDb();
  } catch (err) {
    console.error('[submit] the database is unavailable:', err instanceof Error ? err.message.slice(0, 200) : 'unknown error');
    return respond(request, 503, { ok: false, error: UNAVAILABLE });
  }

  let fd: FormData;
  try {
    fd = await request.formData();
  } catch {
    return respond(request, 400, { ok: false, error: 'We couldn’t read the form. Your photos may be too large.' });
  }

  // Bot traps: hidden field filled in, or form sent faster than a human could type
  const started = Number(fd.get('t') || 0);
  if (String(fd.get('website') || '') !== '' || (started && Date.now() - started < 4000)) {
    console.warn('[submit] bot trap triggered', ip);
    return respond(request, 200, { ok: true }); // pretend success
  }

  // Before anything is checked or stored: a type that is turned off is not accepted (issue #296).
  const asked = String(fd.get('kind') || 'story');
  if (!kindOn(asked)) return respond(request, 403, { ok: false, error: `${asked === 'event' ? 'Events' : 'Announcements'} can’t be sent in right now. ${asked === 'event' ? 'Your event' : 'Your announcement'} was not sent.` });

  try {
    const sub = parseSubmission(fd);
    // Photos are checked by file signature, never by the browser's MIME type.
    const sent: { bytes: Uint8Array; name: string }[] = [];
    for (const p of sub.photos) {
      const bytes = new Uint8Array(await p.arrayBuffer());
      if (!sniffImage(bytes)) throw new ValidationError(`"${p.name}" isn't a JPG, PNG, WebP or AVIF image.`);
      sent.push({ bytes, name: p.name });
    }

    // Email first: a refusal here doesn't use up the Turnstile token.
    await checkEmail(sub.email);
    const security = await verifyTurnstile(String(fd.get('cf-turnstile-response') || ''), ip);
    if (security === 'fail') return respond(request, 400, { ok: false, error: 'Please complete the security check and try again.' });
    if (security === 'unreachable') return respond(request, 503, { ok: false, error: 'Please try again in a minute.' });

    // Removing hidden information is the costly step, so it comes after the security check: only a passed one gets that far.
    const photos: { bytes: Uint8Array; ext: string }[] = [];
    for (const { bytes, name } of sent) {
      await new Promise((resolve) => setImmediate(resolve)); // other requests are served between photos
      const clean = intakeImage(bytes);
      if (!clean.ok) throw new ValidationError(`We couldn’t remove the hidden information (such as where it was taken) from "${name}", so nothing was sent. The file may be damaged. Open it, save a new copy, and try that.`);
      photos.push({ bytes: clean.bytes, ext: clean.ext });
    }

    const section = getSection(sub.section)?.label;
    let draftId: number;
    try {
      draftId = createSubmissionDraft({
        title: sub.title,
        dek: sub.dek,
        section: sub.section,
        area: sub.area,
        body: textToMarkdown(sub.body),
        church: sub.church,
        photoCredit: sub.photoCredit,
        announcement: sub.announcement,
        submitter: { name: sub.name, email: sub.email, phone: sub.phone, church: sub.church },
        photos: photos.map((p, i) => ({ ...p, ...sub.photoTexts[i] })),
      });
    } catch (err) {
      console.error('[submit] could not save the draft', err instanceof Error ? err.message.slice(0, 200) : 'unknown error');
      return respond(request, 503, { ok: false, error: UNAVAILABLE });
    }
    console.log(`[submit] saved draft #${draftId}`);
    try {
      audit('submission.received', { target: `draft:${draftId}`, ip });
    } catch {
      /* the audit entry is a convenience */
    }

    const mail = await sendConfirmationEmail({ to: sub.email, title: sub.title, id: draftId });
    if (mail.sent) console.log(`[submit] draft #${draftId}: confirmation email sent`);
    else console.warn(`[submit] draft #${draftId}: confirmation email not sent (${mail.reason})`);
    // Editors who opted in, and the Discord channel, hear about it in the background: the visitor's response
    // doesn't wait on them, and nothing here can fail the submission.
    void notifyEditorsOfSubmission({ id: draftId, title: sub.title, church: sub.church, kind: sub.kind })
      .then((n) => console.log(`[submit] draft #${draftId}: editor notifications sent ${n.sent}, failed ${n.failed}`))
      .catch(() => console.warn(`[submit] draft #${draftId}: editor notifications failed`));
    void notifyDiscord(`📰 **New ${discordEsc(organization().name)} ${sub.kind} submission**\n**${discordEsc(sub.title)}**\n${discordEsc(sub.church)} · ${discordEsc(section ?? '')}\n${siteUrl()}/admin/drafts/${draftId}`).catch(() => {});
    return respond(request, 200, { ok: true }, sub.kind);
  } catch (err) {
    if (err instanceof ValidationError || err instanceof EmailCheckError) return respond(request, 400, { ok: false, error: err.message });
    console.error('[submit] failed', err);
    return respond(request, 502, { ok: false, error: 'We couldn’t save your story right now. Please try again in a few minutes.' });
  }
};

export const ALL: APIRoute = () => new Response('Method not allowed', { status: 405, headers: { Allow: 'POST' } });
