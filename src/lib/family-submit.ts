// The public family notice form's POST (issue #270), built like /api/submit: same-origin, rate limit, hidden-field and
// timing traps, size cap, Turnstile, and the photo through intakeImage(). Nothing is emailed to the sender, and the log
// carries the notice's id only.
import { organization } from './organization';
import { clientIp, originAllowed } from './request';
import { readFormLimited } from './draft-http';
import { checkEmail, EmailCheckError } from './email-check';
import { verifyTurnstile } from './turnstile';
import { sniffImage } from './submission';
import { intakeImage } from './photo-identity';
import { LIMITS } from './limits';
import { conferenceDay } from './event-spotlight';
import { currentGroups, groupsOn } from './groups';
import { createNotice, familySettings } from './family-notices';
import { notifyFamilyNotice } from './family-mail';
import { belowMinimum, checkNotice, checkSender, needsGuardian, readFields, readSender, type Fields, type Kind, type Sender } from './family-rules';

/** What the form shows again after a refusal. */
export interface Typed { fields: Fields; sender: Sender; minor: boolean; permission: boolean; guardian: boolean }
export type Outcome = { sent: true } | { sent: false; status: number; errors: string[]; typed: Typed };

export const MAX_FORM_BYTES = LIMITS.maxPhotoMB * 1024 * 1024 + 200 * 1024;
const WINDOW_MS = 60 * 60 * 1000;
const hits = new Map<string, number[]>();
function rateLimited(ip: string): boolean {
  const max = Number(process.env.SUBMIT_RATE_LIMIT || 10), now = Date.now();
  const list = (hits.get(ip) ?? []).filter((t) => now - t < WINDOW_MS);
  list.push(now);
  if (hits.size > 5000) hits.clear();
  hits.set(ip, list);
  return list.length > max;
}

const AGAIN = 'If you added a photo, please choose it again.';

export async function takeNotice(request: Request, address: string, kind: Kind): Promise<Outcome> {
  let typed: Typed = { fields: readFields(new FormData(), kind), sender: readSender(new FormData()), minor: false, permission: false, guardian: false };
  const refuse = (status: number, ...errors: string[]): Outcome => ({ sent: false, status, errors, typed });

  if (!originAllowed(request)) return refuse(403, `This form must be sent from the ${organization().name} website.`);
  const ip = clientIp(request, address);
  if (rateLimited(ip)) return refuse(429, 'Too many notices have been sent from here. Please try again later.');
  const form = await readFormLimited(request, MAX_FORM_BYTES);
  if (form === 'too_big') return refuse(413, `That is too much to send. The photo can be at most ${LIMITS.maxPhotoMB} MB.`);
  if (!form) return refuse(400, 'We couldn’t read the form. Please try again.');

  typed = { fields: readFields(form, kind), sender: readSender(form), minor: form.get('minor') === 'yes', permission: form.get('permission') === 'yes', guardian: form.get('guardian') === 'yes' };
  // Bot traps: the hidden field filled in, or the form sent faster than a person could type. They are told it worked.
  const started = Number(form.get('t') || 0);
  if (String(form.get('website') || '') !== '' || (started && Date.now() - started < 4000)) {
    console.warn('[family] bot trap triggered', ip);
    return { sent: true };
  }

  const settings = familySettings();
  if (settings.off.includes(kind)) return refuse(403, `${organization().name} isn’t taking this kind of notice right now.`);
  const notice = checkNotice(typed.fields, conferenceDay());
  const sender = checkSender(typed.sender);
  const errors = [...(notice.ok ? [] : notice.errors), ...(sender.ok ? [] : sender.errors)];
  if (notice.ok) {
    const tooFew = belowMinimum(kind, notice.value.years, settings);
    if (tooFew) errors.push(tooFew);
    if (needsGuardian(kind, notice.value.years, typed.minor) && !typed.guardian) errors.push('Please tick “I am a parent or guardian, or have their permission”.');
    if (notice.value.group && !(groupsOn() && currentGroups().some((g) => g.key === notice.value.group))) errors.push('Please choose from the list.');
  }
  if (!typed.permission) errors.push('Please tick “I have the family’s permission to share this”.');
  const file = form.get('photo');
  const photo = file instanceof File && file.size > 0 ? file : null;
  if (photo && photo.size > LIMITS.maxPhotoMB * 1024 * 1024) errors.push(`The photo is larger than ${LIMITS.maxPhotoMB} MB.`);
  if (photo && !typed.fields.photoAlt.trim()) errors.push('Please describe the photo, for people who can’t see it.');
  if (errors.length || !notice.ok || !sender.ok) return refuse(400, ...errors, ...(photo ? [AGAIN] : []));

  try {
    const bytes = photo ? new Uint8Array(await photo.arrayBuffer()) : null;
    if (bytes && !sniffImage(bytes)) return refuse(400, 'That file isn’t a JPG, PNG, WebP or AVIF image.', AGAIN);
    // Email first: a refusal here doesn't use up the Turnstile token.
    await checkEmail(sender.value.email);
    const security = await verifyTurnstile(String(form.get('cf-turnstile-response') || ''), ip);
    if (security === 'fail') return refuse(400, 'Please complete the security check and try again.');
    if (security === 'unreachable') return refuse(503, 'Please try again in a minute.');
    // Removing hidden information is the costly step, so only a form that passed the security check gets that far.
    let cleaned: { bytes: Uint8Array; ext: string } | null = null;
    if (bytes) {
      const clean = intakeImage(bytes);
      if (!clean.ok) return refuse(400, 'We couldn’t remove the hidden information (such as where it was taken) from the photo, so nothing was sent. Save a new copy of it and try that.');
      cleaned = { bytes: clean.bytes, ext: clean.ext };
    }
    const id = createNotice(notice.value, { ...sender.value, guardian: needsGuardian(kind, notice.value.years, typed.minor) }, cleaned, { source: 'form', userId: null, ip });
    console.log(`[family] saved notice #${id}`);
    void notifyFamilyNotice(id, kind)
      .then((n) => console.log(`[family] notice #${id}: editor notifications sent ${n.sent}, failed ${n.failed}`))
      .catch(() => console.warn(`[family] notice #${id}: editor notifications failed`));
    return { sent: true };
  } catch (err) {
    if (err instanceof EmailCheckError) return refuse(400, err.message);
    console.error('[family] could not save a notice:', err instanceof Error ? err.message.slice(0, 200) : 'unknown error');
    return refuse(503, 'We couldn’t save your notice right now. Please try again in a few minutes.');
  }
}
