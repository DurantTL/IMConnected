// Who changed a draft last, and when, in words (issue #182): for the "not saved" answer after a version conflict. Ask only
// for someone who may open the draft. It names people as the editor already does ("Last saved ... by <name>"), never an
// email address. Nothing here is stored: it is read from the draft row and, for the steps that move the version without
// being a save, from their audit entries or, for IMConnected Studio, from studio_overwrote_at.
import { centralTime } from './central-time';
import { getDb } from './db';

/** A person's name for the page, or a stand-in when it is missing or is really an email address. */
export const shownName = (name: unknown): string => {
  const text = typeof name === 'string' ? name.replace(/\s+/g, ' ').trim() : '';
  return text && !text.includes('@') ? text : 'Another editor';
};

/** Steps that move the draft's version but are not a save of its text. */
const STEPS: Record<string, string> = {
  'draft.submit': 'sent this for review',
  'draft.withdraw': 'took this back from review',
  'draft.request_changes': 'asked for changes to this',
  'draft.approve': 'approved this',
  'draft.schedule': 'set a time to publish this',
  'draft.unschedule': 'removed the publish time from this',
  // Issue #274: Studio's design that opens the story is part of the story.
  'draft.opening': 'changed in Studio which design opens this story',
  'draft.opening_change': 'changed, in Studio, the design that opens this story',
  'draft.opening_delete': 'deleted, in Studio, the design that opened this story',
};

interface Row { status: string; source: string; slug: string | null; updated_at: number; updated_by: number | null; published_at: number | null; published_by: number | null; published_via_studio: number; rejected_at: number | null; studio_overwrote_at: number | null }

/** For a person's own save: it may be another tab, or a save whose answer never arrived. It says both. */
export const OWN_SAVE = 'You saved this in another tab, or your last save did go through. Open the latest version to check.';

/** One sentence, or '' when the draft is gone. `viewerId` turns their own name into "You". */
export function lastChangeSentence(draftId: number, viewerId: number): string {
  const db = getDb();
  const d = db.prepare('SELECT status, source, slug, updated_at, updated_by, published_at, published_by, published_via_studio, rejected_at, studio_overwrote_at FROM drafts WHERE id = ?').get(draftId) as Row | undefined;
  if (!d) return '';
  const name = (id: number | null) => (id === null ? 'Someone' : id === viewerId ? 'You' : shownName((db.prepare('SELECT name FROM users WHERE id = ?').get(id) as { name: string } | undefined)?.name));
  const say = (who: string, did: string, at: number) => `${who} ${did} on ${centralTime(at)}.`;
  // An entry written in the same moment as the version it set.
  const entry = (target: string, actions: string[]) =>
    db.prepare(`SELECT action, user_id, detail, at FROM audit_log WHERE target = ? AND action IN (${actions.map(() => '?').join(', ')}) AND at BETWEEN ? AND ? ORDER BY id DESC LIMIT 1`)
      .get(target, ...actions, d.updated_at - 5, d.updated_at + 2000) as { action: string; user_id: number | null; detail: string | null; at: number } | undefined;

  if (d.status === 'published') {
    const at = d.published_at ?? d.updated_at;
    if (d.published_via_studio) return say('IMConnected Studio', 'published this', at);
    const published = db.prepare("SELECT detail FROM audit_log WHERE target = ? AND action = 'draft.publish' ORDER BY id DESC LIMIT 1").get(`draft:${draftId}`) as { detail: string | null } | undefined;
    if (published?.detail?.includes('"scheduled":true')) return say('A scheduled publish', `set by ${name(d.published_by).replace(/^You$/, 'you')} went out`, at);
    return say(name(d.published_by), 'published this', at);
  }
  if (d.status === 'rejected') return say(name(d.updated_by), 'rejected this', d.rejected_at ?? d.updated_at);
  // Studio publishing over an open draft moves its version and leaves updated_by alone (recordStudioPublish).
  if (d.studio_overwrote_at === d.updated_at) return say('IMConnected Studio', 'published over this story', d.updated_at);

  // Unpublishing first: it also clears a pending schedule, which has its own audit entry.
  if (d.slug) {
    const off = entry(`story:${d.slug}`, ['draft.unpublish']);
    if (off) return say(name(off.user_id), 'took this off the site', d.updated_at);
  }
  const step = entry(`draft:${draftId}`, Object.keys(STEPS));
  // A schedule cleared along the way (it carries a reason) or by no person is not what moved the version.
  if (step && step.user_id !== null && !(step.action === 'draft.unschedule' && step.detail?.includes('"reason"'))) return say(name(step.user_id), STEPS[step.action], d.updated_at);
  // The AI agent reopening a published story into its draft leaves updated_by empty, whoever started the draft.
  if (d.updated_by === null && entry(`draft:${draftId}`, ['agent.reopen'])) return say('The AI agent', 'reopened this', d.updated_at);
  if (d.updated_by === viewerId) return OWN_SAVE;
  if (d.updated_by !== null) return say(name(d.updated_by), 'saved this', d.updated_at);
  // The AI agent only ever updates a draft that no person has changed, and leaves updated_by empty.
  if (d.source === 'agent') return say('The AI agent', 'updated this', d.updated_at);
  return say('Someone', 'changed this', d.updated_at);
}
