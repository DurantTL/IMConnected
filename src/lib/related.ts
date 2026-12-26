// The "Related stories" under a story (issue #190): the same series first, then shared topics, then the section. Never the
// story itself, never one twice, and only what is live (`all`). A story with no topic or series gets exactly the newest of
// its section, as before. No database.
import { bySection, onePerSet, type PublicStory } from './stories.ts';

export const RELATED_MAX = 3;

export function relatedStories<T extends PublicStory>(story: T, all: T[]): { related: T[]; tagged: boolean } {
  const { series, topics = [] } = story.data;
  // Issue #271: not another version of this story, and one per set.
  const others = onePerSet(all.filter((s) => s.id !== story.id && (!story.data.versionSet || s.data.versionSet !== story.data.versionSet)));
  // The parts after this one first, then the earlier ones, nearest first.
  const parts = series ? others.filter((s) => s.data.series?.slug === series.slug) : [];
  const distance = (s: T) => { const d = s.data.series!.part - series!.part; return d > 0 ? d : all.length - d; };
  parts.sort((a, b) => distance(a) - distance(b));
  const mine = new Set(topics.map((t) => t.slug));
  const shared = (s: T) => (s.data.topics ?? []).filter((t) => mine.has(t.slug)).length;
  const alike = mine.size ? others.filter((s) => shared(s) > 0).sort((a, b) => shared(b) - shared(a)) : [];
  const picked = [...new Set([...parts, ...alike])];
  const related = [...new Set([...picked, ...bySection(others, story.data.section)])].slice(0, RELATED_MAX);
  return { related, tagged: picked.length > 0 };
}
