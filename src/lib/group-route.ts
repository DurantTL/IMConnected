// What the group pages and the section pages' group filter do (issue #268). The group pages are answered by the section
// routes (/groups/ is read as a section address nobody has), so a section added earlier under that address keeps it.
// Unknown, removed, empty and malformed addresses get the same 404, never kept. A retired group with live stories keeps
// its page: retiring only stops new choices (issue #267).
import { asUnavailable, getPublicStories, StoriesUnavailable } from './public-stories';
import { groupPagesOn, groupSettings, groupsOn, listGroups, type Group } from './groups';
import { upcomingFirst } from './church-route';
import type { PublicStory } from './stories';
import { oneOfEach } from './one-per-story';

const notFound = () => new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });

/** The live stories and the listed groups, in their order, and the site's word for them. */
async function read(): Promise<{ stories: PublicStory[]; groups: Group[]; words: ReturnType<typeof groupSettings> }> {
  const stories = await getPublicStories();
  try {
    return { stories, groups: listGroups(), words: groupSettings() };
  } catch (err) {
    throw new StoriesUnavailable(err);
  }
}

/** /groups/: every group with a live story, with its count. */
export async function groupIndex() {
  try {
    const { stories, groups, words } = await read();
    const counts = new Map<string, number>();
    for (const k of groups) { const n = oneOfEach(stories, (s) => s.data.group?.key === k.key).length; if (n) counts.set(k.key, n); }
    const entries = groups.filter((g) => counts.has(g.key)).map((g) => ({ key: g.key, name: g.name, count: counts.get(g.key)! }));
    return entries.length ? { kind: 'index' as const, words, entries } : notFound();
  } catch (err) {
    return asUnavailable(err);
  }
}

/** /groups/<key>/ and its page `n`. */
export async function groupPage(key: string | undefined, n: number) {
  try {
    const { stories, groups, words } = await read();
    const group = groups.find((g) => g.key === key);
    const list = group && upcomingFirst(oneOfEach(stories, (s) => s.data.group?.key === key), n);
    if (!group || !list || !(list.upcoming.length + list.stories.length)) return notFound();
    return { kind: 'group' as const, words, group, ...list };
  } catch (err) {
    return asUnavailable(err);
  }
}

/** Is this section address the group pages'? Only asked when no section has it. */
export const isGroupAddress = (first: string | undefined): boolean => first === 'groups' && groupPagesOn();

export interface GroupChoices { label: string; all: string; options: { key: string; name: string }[]; selected: string }

/**
 * A section's or area's stories narrowed by `?group=<key>`, when an administrator turned the filter on. Only a group
 * with a story in this list can be chosen; any other value shows the whole list. `matching` holds every version of a story
 * (inSection()), because a version may be in another group; the list shows each story once.
 */
export function groupFiltered(matching: PublicStory[], url: URL): { list: PublicStory[]; filter?: GroupChoices } {
  let words, all;
  const list = (key = '') => oneOfEach(matching, (s) => !key || s.data.group?.key === key);
  try {
    if (!groupsOn() || !(words = groupSettings()).sectionFilter) return { list: list() };
    all = listGroups();
  } catch (err) {
    throw new StoriesUnavailable(err);
  }
  const here = new Set(matching.map((s) => s.data.group?.key));
  const options = all.filter((g) => here.has(g.key)).map((g) => ({ key: g.key, name: g.shortName || g.name }));
  if (!options.length) return { list: list() };
  const selected = options.find((g) => g.key === url.searchParams.get('group'))?.key ?? '';
  return {
    list: list(selected),
    filter: { label: words.plural, all: `All ${words.plural.toLowerCase()}`, options, selected },
  };
}
