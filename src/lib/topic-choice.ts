// Which of the topic and series choices a save kept out (issue #190), from what the form posted and what the editor now
// offers this person. Pure apart from resolving merged ids.
import { resolveTopics } from './topics';
import { tagIds } from './topic-rules';
import type { TagPickerState } from './drafts';

export function droppedTags(form: FormData, state: TagPickerState): ('topics' | 'series')[] {
  const out: ('topics' | 'series')[] = [];
  if (form.has('topicsWas')) {
    const posted = tagIds(form.getAll('topic').map(String)), was = tagIds(String(form.get('topicsWas')));
    // Only what the person changed: a tick that was added and is not stored, or removed and still is.
    const added = resolveTopics(posted.filter((id) => !was.includes(id))), removed = resolveTopics(was.filter((id) => !posted.includes(id)));
    const gone = posted.some((id) => !was.includes(id) && !resolveTopics([id]).length);
    const kept = resolveTopics(posted);
    if (gone || added.some((id) => !state.topics.includes(id)) || removed.some((id) => !kept.includes(id) && state.topics.includes(id))) out.push('topics');
  }
  if (form.has('seriesWas')) {
    const series = String(form.get('series') ?? form.get('seriesWas')), part = String(form.get('seriesPart') ?? '').trim();
    const partWas = String(form.get('seriesPartWas') ?? ''), changed = series !== String(form.get('seriesWas')) || part !== partWas;
    const lost = series === ''
      // "No series" was not stored, or a part number was typed with no series. The old number still in the box after someone
      // takes the story out of its series is not a lost choice.
      ? state.series !== '' || (part !== '' && part !== partWas)
      : series !== state.series || (part !== '' && part !== state.part);
    if (changed && lost) out.push('series');
  }
  return out;
}
