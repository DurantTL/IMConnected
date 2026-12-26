// The "Related stories" under a story (issue #190): the same series first, then shared topics, then the section. Never the
// story itself, never one twice, and only what is live (`all`). A story with no topic or series gets exactly the newest of
// its section, as before. No database.
import { bySection, type PublicStory } from './stories.ts';
import { oneOfEach, storyKey } from './one-per-story.ts';

export const RELATED_MAX = 3;

export function relatedStories<T extends PublicStory>(story: T, all: T[]): { related: T[]; tagged: boolean } {
  const { series, topics = [] } = story.data;
  // Issue #271: not another version of this story, and each other story once, whichever way it is related.
  const others = all.filter((s) => storyKey(s) !== storyKey(story));
  // The parts after this one first, then the earlier ones, nearest first.
  const parts = series ? oneOfEach(others, (s) => s.data.series?.slug === series.slug) : [];
  const distance = (s: T) => { const d = s.data.series!.part - series!.part; return d > 0 ? d : all.length - d; };
  parts.sort((a, b) => distance(a) - distance(b));
  const mine = new Set(topics.map((t) => t.slug));
  const shared = (s: T) => (s.data.topics ?? []).filter((t) => mine.has(t.slug)).length;
  const alike = mine.size ? oneOfEach(others, (s) => shared(s) > 0).sort((a, b) => shared(b) - shared(a)) : [];
  const once = new Map<string, T>();
  const add = (list: T[]) => { for (const s of list) if (!once.has(storyKey(s))) once.set(storyKey(s), s); };
  add(parts);
  add(alike);
  const tagged = once.size > 0;
  add(bySection(others, story.data.section));
  return { related: [...once.values()].slice(0, RELATED_MAX), tagged };
}
