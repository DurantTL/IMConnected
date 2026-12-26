// Every button and menu that puts an item in a month of the magazine (issue #269): the Magazine screen, the editor, Review and
// the Content list. A plain form post that comes back to where it was sent from; the rules are magazine.ts's and
// permissions.ts's. It changes planning information only, never a draft or story. The middleware has checked the session,
// two-step sign-in, Origin and the permission to see the magazine.
import type { APIRoute } from 'astro';
import { can } from '../../../../lib/permissions';
import { MAGAZINE_PATH, monthFilter, move, nextMonth, place, placementToken, placing, workKey, type Placed } from '../../../../lib/magazine';
import { magazinePlaceBack } from '../../../../lib/admin-back';
import { readFormLimited, redirectTo } from '../../../../lib/draft-http';
import { ERRORS, type ErrorCode } from '../../../../lib/messages';
import { OTHER_USER, otherUser } from '../../../../lib/page-user';
import { clientIp } from '../../../../lib/request';
import { BULK_MAX } from '../../../../lib/bulk-actions';

export const prerender = false;

const say = (status: number, text: string) => new Response(text, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
const PROBLEM: Partial<Record<Placed, ErrorCode>> = { conflict: 'magazine_conflict', refused: 'not_allowed', bad: 'magazine_bad' };

export const POST: APIRoute = async ({ request, locals, clientAddress }) => {
  const user = locals.user!;
  const form = await readFormLimited(request, 64 * 1024);
  if (!form || form === 'too_big') return say(400, 'The form could not be read.');
  const json = (request.headers.get('accept') ?? '').startsWith('application/json');
  if (otherUser(form.get('page_user'), user.id)) return json ? Response.json({ ok: false, error: OTHER_USER }, { status: 409, headers: { 'Cache-Control': 'no-store' } }) : say(409, OTHER_USER);
  if (!can(user, 'magazine.view')) return say(403, ERRORS.not_allowed);
  const read = (name: string) => String(form.get(name) ?? '').slice(0, 300);
  const back = magazinePlaceBack(form.get('back'));
  const ip = clientIp(request, clientAddress);
  const doing = read('do');

  // "Add to <month> magazine" on the Content list: every ticked row ("12.1700000000000:a-slug", as BulkBar posts it).
  if (doing === 'bulk') {
    const month = read('month') || nextMonth();
    const picks = [...new Set(form.getAll('pick').filter((v): v is string => typeof v === 'string'))];
    if (!picks.length) return redirectTo(back, { e: 'magazine_none' });
    if (picks.length > BULK_MAX || !monthFilter(month)) return redirectTo(back, { e: 'magazine_bad' });
    let missed = 0, elsewhere = 0;
    for (const pick of picks) {
      const m = /^(?:(\d{1,12})\.\d{1,16})?:([a-z0-9-]*)$/.exec(pick);
      const done = m && (m[1] || m[2]) ? place(user.id, workKey(m[1] ? Number(m[1]) : null, m[2] || null), { month }, ip, undefined, true) : 'bad';
      if (done === 'elsewhere') elsewhere++;
      else if (done !== 'saved' && done !== 'unchanged') missed++;
    }
    return redirectTo(back, missed ? { e: 'magazine_some' } : elsewhere ? { e: 'magazine_elsewhere' } : { n: 'magazine_added' });
  }

  const work = read('work'), was = form.has('was') ? read('was') : undefined;
  const done: Placed = doing === 'up' || doing === 'down' ? move(user.id, work, doing, ip, was)
    : place(user.id, work, { month: doing === 'remove' ? '' : read('month'), ...(form.has('section') && doing !== 'remove' ? { section: read('section') } : {}) }, ip, was);
  // The editor and Review save a changed choice before another button leaves the page (magazine-choice.ts).
  if (json) {
    const now = placing(user, work);
    const ok = done === 'saved' || done === 'unchanged';
    return Response.json({ ok, was: now ? placementToken(now.placement) : '', error: ok ? '' : done === 'hidden' ? 'Not found.' : done === 'conflict' ? 'Someone else changed the magazine choice since you opened this page. Press the button again to save yours, or reload to see theirs.' : ERRORS[PROBLEM[done]!] },
      { status: ok ? 200 : done === 'hidden' ? 404 : done === 'conflict' ? 409 : done === 'refused' ? 403 : 400, headers: { 'Cache-Control': 'no-store' } });
  }
  if (done === 'hidden') return say(404, 'Not found.');
  const error = PROBLEM[done];
  // After a step in the list the page comes back to that row, not to its top.
  const row = back.startsWith(MAGAZINE_PATH) && (doing === 'up' || doing === 'down' || (doing === 'set' && was !== '|')) ? work.replace(':', '-') : undefined;
  return redirectTo(back, error ? { e: error, row } : { n: 'magazine_saved', row });
};
