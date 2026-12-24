// What a "link existing stories" page does with a posted form (issues #184 and #185): link the ticked stories, or undo a step.
import { readFormLimited } from './draft-http';
import { clientIp } from './request';
import type { profileLinks, SkipReason } from './profile-links';

export interface LinkPostResult {
  status?: number;
  error: string;
  success: string;
  refused: { slug: string; reason: SkipReason }[];
  /** After a submit the list keeps the person's ticks: one they unticked (or that was refused) stays unticked. */
  ticks: { shown: Set<string>; picked: Set<string> } | null;
}

const stories = (n: number) => `${n} ${n === 1 ? 'story' : 'stories'}`;

export async function handleLinkPost(links: Pick<ReturnType<typeof profileLinks>, 'apply' | 'undo'>, userId: number, id: number, request: Request, address: string, noLink: string): Promise<LinkPostResult> {
  const out: LinkPostResult = { error: '', success: '', refused: [], ticks: null };
  const form = await readFormLimited(request, 64 * 1024);
  const ip = clientIp(request, address);
  if (!form || form === 'too_big') return { ...out, status: 400, error: 'The form could not be read.' };
  if (form.get('action') === 'undo') {
    const r = links.undo(userId, id, Number(form.get('batch')), ip);
    if (!r.ok) return { ...out, status: 409, error: r.message };
    out.success = `Unlinked ${stories(r.unlinked)}.`;
    if (r.open) out.success += ` ${r.open} ${r.open === 1 ? 'has' : 'have'} an open draft and ${r.open === 1 ? 'was' : 'were'} left linked; finish or reject the draft, then undo again.`;
    if (r.changed) out.success += ` ${r.changed} ${r.changed === 1 ? 'story was' : 'stories were'} changed since that step and ${r.changed === 1 ? 'was' : 'were'} left linked; to remove ${r.changed === 1 ? 'its link' : 'their links'}, edit the story and choose ${noLink}.`;
    return out;
  }
  const picked = form.getAll('story').flatMap((v) => {
    const m = typeof v === 'string' ? /^(\d{1,12}):([A-Za-z0-9][A-Za-z0-9._-]{0,159})$/.exec(v) : null;
    return m ? [{ rev: Number(m[1]), slug: m[2] }] : [];
  });
  out.ticks = { shown: new Set(form.getAll('shown').map(String)), picked: new Set(picked.map((p) => p.slug)) };
  const r = links.apply(userId, id, Number(form.get('version')), picked, ip);
  if (!r.ok) return { ...out, status: 409, error: r.message };
  out.success = `Linked ${stories(r.linked)}.`;
  out.refused = r.skipped;
  for (const s of r.skipped) out.ticks.picked.delete(s.slug);
  return out;
}
