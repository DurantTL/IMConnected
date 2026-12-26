// A story in several languages appears once in a list (issue #271). Pure, no imports at run time.
// A list is filtered FIRST and reduced to one version per story after: the version that would stand for a story may be the
// one the filter drops (only the Spanish one is in this issue, is recent, is an event), and the story would be lost. So the
// one helper takes the filter with it; a list that shows everything says so with `() => true`.
import type { PublicStory } from './stories.ts';

/** The same for every version of one story, different for any other story. */
export const storyKey = (s: PublicStory): string => s.data.versionSet ?? s.id;

/**
 * The stories `keep` accepts, one version of each, in the order given: the main-language version if it is among them, else
 * the oldest. Stories with no other version pass through, so with languages off this is the filter and nothing more.
 */
export function oneOfEach<T extends PublicStory>(stories: readonly T[], keep: (story: T) => boolean): T[] {
  const kept = stories.filter(keep);
  const best = new Map<string, number>();
  for (const { data: d } of kept) if (d.versionSet) best.set(d.versionSet, Math.min(best.get(d.versionSet) ?? Infinity, d.versionRank ?? 0));
  return best.size ? kept.filter(({ data: d }) => !d.versionSet || (d.versionRank ?? 0) === best.get(d.versionSet)) : kept;
}

/** Featured is the story's, not one version's: when any live version is featured, all of them are. */
export function shareFeatured<T extends PublicStory>(stories: T[]): T[] {
  const sets = new Set(stories.flatMap((s) => (s.data.featured && s.data.versionSet ? [s.data.versionSet] : [])));
  return sets.size ? stories.map((s) => (!s.data.featured && s.data.versionSet && sets.has(s.data.versionSet) ? { ...s, data: { ...s.data, featured: true } } : s)) : stories;
}
