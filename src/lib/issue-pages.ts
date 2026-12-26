// The /issues/ browser (issue #99): live stories grouped by the newsletter issue they first appeared in (issue #98).
// Pure array and string work, shared by the two routes and the page cache key. The issue's own date and title travel with each
// public story (newsletterIssue.date / .title, joined from newsletter_issues), so no extra database read is needed here.
import type { PublicStory } from './stories';
import { oneOfEach } from './one-per-story';
import type { Section } from './site';
import { sections } from './sections';

/** Stories shown per issue on the /issues/ list. */
export const PREVIEW_COUNT = 3;

/** A canonical issue number ("12", never "0", "012", "+12", "1e1" or a number above 9999), or null. Bounded so a cache key can't be absurd. */
export function parseIssueNumber(raw: string | undefined): number | null {
  return raw !== undefined && /^[1-9]\d{0,3}$/.test(raw) ? Number(raw) : null;
}

export const issueHref = (n: number): string => `/issues/${n}/`;

export interface IssueGroup {
  number: number;
  /** The day it was sent, YYYY-MM-DD. */
  date: string;
  title: string;
  /** Live stories: newsletter order (position ascending), then stories without a position in the input (newest first) order. */
  stories: PublicStory[];
}

/**
 * Group live stories by issue number, newest issue (highest number) first. Issues with no story do not appear at all. A story
 * in several languages is listed once per issue, by a version that is in that issue; `everyVersion` keeps them all.
 */
export function groupByIssue(stories: PublicStory[], everyVersion = false): IssueGroup[] {
  const groups = new Map<number, IssueGroup>();
  for (const s of stories) {
    const ref = s.data.newsletterIssue;
    if (!ref || !ref.date) continue;
    const g = groups.get(ref.number) ?? { number: ref.number, date: ref.date, title: ref.title ?? '', stories: [] };
    g.stories.push(s);
    groups.set(ref.number, g);
  }
  const pos = (s: PublicStory) => s.data.newsletterIssue?.position ?? Infinity;
  for (const g of groups.values()) g.stories = (everyVersion ? g.stories : oneOfEach(g.stories, () => true)).map((s, i) => ({ s, i })).sort((a, b) => pos(a.s) - pos(b.s) || a.i - b.i).map((x) => x.s);
  return [...groups.values()].sort((a, b) => b.number - a.number);
}

/** The contents list (issue #194): primary sections in the site's order, stories within each in the issue's order. */
export function bySectionOfIssue(stories: PublicStory[]): { section: Pick<Section, 'label'>; stories: PublicStory[] }[] {
  const known = sections();
  const groups: { section: Pick<Section, 'label'>; stories: PublicStory[] }[] = known.map((section) => ({ section, stories: stories.filter((s) => s.data.section === section.key) }));
  // A story in a section this version does not know is still listed, without a section name.
  groups.push({ section: { label: 'More stories' }, stories: stories.filter((s) => !known.some((k) => k.key === s.data.section)) });
  return groups.filter((g) => g.stories.length);
}

/** The editor's note as paragraphs: every line break starts a new one. */
export const noteParagraphs = (note: string): string[] => note.split(/\n+/).map((p) => p.trim()).filter(Boolean);

/** The latest issue (home page, issue #115): the highest-numbered issue with at least one live story, or null. */
export function latestIssue(stories: PublicStory[]): IssueGroup | null {
  return groupByIssue(stories)[0] ?? null;
}

/** The neighbours of issue `n` among the listed issues: `older` has the next lower number, `newer` the next higher. */
export function neighbours(groups: IssueGroup[], n: number): { older: IssueGroup | null; newer: IssueGroup | null } {
  const i = groups.findIndex((g) => g.number === n); // newest first
  return { newer: i > 0 ? groups[i - 1] : null, older: i >= 0 && i < groups.length - 1 ? groups[i + 1] : null };
}
