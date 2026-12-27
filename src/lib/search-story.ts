// "Write a story" from words people searched (issue #281): an ordinary new draft, as "New story" makes it, with the words
// in a private note to the writer. Both or neither. A form can be sent twice (a double press), so each one has an id and
// makes one draft; the ids are held in memory in the one server process, like upload-receipts.ts.
import { audit } from './auth/audit';
import type { Actor } from './permissions';
import { groupsOf, sectionsOf } from './permissions';
import { createDraft, tx } from './drafts';
import { addNoteInside } from './draft-work';
import { loadDraftItem } from './draft-access';
import { defaultArea, getSection, inSectionOrder } from './sections';

const KEEP_MS = 60 * 60_000;
const MOST_EACH = 100;
const people = new Map<number, Map<string, { at: number; draft: number }>>();
export const isFormId = (id: string): boolean => /^[0-9a-f-]{36}$/.test(id);

/** The draft's id, or null when it could not be made (then nothing was). */
export function storyFromWords(words: string, form: string, user: Actor, ip: string): number | null {
  const own = people.get(user.id) ?? new Map<string, { at: number; draft: number }>();
  people.set(user.id, own);
  const had = own.get(form);
  // Published or rejected meanwhile: pressing again on purpose starts another.
  if (had && Date.now() - had.at < KEEP_MS && ['new', 'in_review'].includes(loadDraftItem(had.draft)?.status ?? '')) return had.draft;
  const mine = getSection(inSectionOrder(sectionsOf(user))[0] ?? '');
  const groups = groupsOf(user);
  try {
    const draft = tx(() => {
      const id = createDraft({ source: 'editor', userId: user.id, fields: { ...(groups.length === 1 ? { groupKey: groups[0] } : {}), ...(mine ? { section: mine.key, area: defaultArea(mine.key) } : {}) } });
      audit('draft.create', { userId: user.id, target: `draft:${id}`, detail: { source: 'editor', kind: 'story' }, ip });
      if (!addNoteInside(id, user.id, `People searched Google for these words: “${words}”. Write a story that answers them. This note is private.`, ip).ok) throw new Error('note refused');
      return id;
    });
    own.delete(form);
    if (own.size >= MOST_EACH) own.delete(own.keys().next().value!);
    own.set(form, { at: Date.now(), draft });
    return draft;
  } catch {
    // Never the words, and never what a database error quotes.
    console.error('[searchconsole] a story could not be started');
    return null;
  }
}
