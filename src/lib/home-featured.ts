// Home page featured panel and statline (issue #119). Pure array work on the live stories the page already loaded.
import type { PublicStory } from './stories';
import { oneOfEach, storyKey } from './one-per-story.ts';

/** The newest live story marked featured, announcements and events excluded (they have the spotlight). Input is newest first. */
export function featuredPanelStory(stories: PublicStory[]): PublicStory | undefined {
  return oneOfEach(stories, (s) => s.data.featured && !s.data.announcement)[0];
}

/**
 * What the featured panel and the Top stories block show, from the recent stories: other featured stories first, then the
 * newest, never the panel's own. When the panel is hidden, its story is an ordinary story again.
 */
export function topStories(recent: PublicStory[], on: (block: string) => boolean): { panel?: PublicStory; lead?: PublicStory; side: PublicStory[] } {
  const panel = on('featured') ? featuredPanelStory(recent) : undefined;
  const others = oneOfEach(recent, (s) => !panel || storyKey(s) !== storyKey(panel));
  const [lead, ...rest] = [...others.filter((s) => s.data.featured), ...others.filter((s) => !s.data.featured)];
  return on('hero') ? { panel, lead, side: rest.slice(0, 3) } : { panel, side: [] };
}

/**
 * A comparison key for a church value, or '' when it should not be counted: whitespace collapsed, curly quotes straightened,
 * case folded, "Seventh-day Adventist" and "SDA" the same token, and anything naming the conference office itself left out.
 */
export function churchKey(raw: string | undefined): string {
  const t = (raw ?? '').replace(/[‘’‛′]/g, "'").replace(/[“”″]/g, '"').replace(/\s+/g, ' ').trim().toLowerCase();
  if (!t || t.includes('conference')) return '';
  return t.replace(/\bseventh[- ]day adventist\b/g, 'sda').replace(/\s+/g, ' ');
}

/** Live stories and distinct non-empty church values among them (trimmed, case-insensitive). Never an estimate. */
export function siteCounts(stories: PublicStory[]): { stories: number; churches: number } {
  const churches = new Set<string>();
  for (const s of stories) {
    const c = churchKey(s.data.church);
    if (c) churches.add(c);
  }
  return { stories: oneOfEach(stories, () => true).length, churches: churches.size };
}

/** One line from the counts, or '' when there are no stories. With no church named it states the story count alone. */
export function statline(stories: PublicStory[], region: string, say: (own: string) => string = (t) => t): string {
  const { stories: n, churches } = siteCounts(stories);
  if (n === 0) return '';
  const head = `${n} ${n === 1 ? 'story' : 'stories'}`;
  // `say` words the site's own part only; the area is what an administrator typed (empty: no "across" at all).
  const own = churches === 0 ? head : `${head} from ${churches} ${say(churches === 1 ? 'church, school or club' : 'churches, schools and clubs')}`;
  return region ? `${own} across ${region}` : own;
}
