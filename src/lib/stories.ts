import type { ContentType, LiveDetails } from './content-types';
import { belongsToSection } from './site';
import type { Announcement } from './announcement';
import type { StoryBlock } from './story-blocks';
import { getCollection, type CollectionEntry } from 'astro:content';

export type Story = CollectionEntry<'stories'>;

/** Published stories, newest first. */
export async function getStories(): Promise<Story[]> {
  const all = await getCollection('stories', ({ data }) => !data.draft);
  return all.sort((a, b) => b.data.date.getTime() - a.data.date.getTime());
}

export function storyUrl(story: { id: string }): string {
  return `/stories/${story.id}/`;
}

/** What the public pages need from a story. A content-collection entry fits, and so does a row from the stories table (public-stories.ts). */
export interface PublicStory {
  id: string;
  /** The Markdown source */
  body?: string;
  data: {
    title: string;
    dek?: string;
    section: string;
    additionalSections?: string[];
    /** The newsletter issue this story first appeared in (date = the day it was sent). */
    newsletterIssue?: { number: number; date: string; title: string; position: number | null } | null;
    /** Up to three plain-text key points (issue #117); escaped on output. */
    keyPoints?: string[];
    /** Search and sharing (issue #264): present only when a person wrote one. Focus words are never here. */
    searchTitle?: string;
    searchDescription?: string;
    area?: string;
    column?: string;
    author: string;
    authorTitle?: string;
    church?: string;
    /** Its conference or group (issue #267), only while that feature is on, and the group's page (issue #268). */
    group?: { key: string; name: string };
    groupPage?: string;
    date: Date;
    image?: string;
    imageAlt?: string;
    photoCredit?: string;
    /** The day (YYYY-MM-DD, America/Chicago) of the latest public "Updated" note (issue #191). */
    updated?: string;
    /** Public corrections, oldest first; plain text, escaped on output. */
    corrections?: { date: string; text: string }[];
    photos: string[];
    photoAlts: string[];
    /** How the photos are arranged on the page (src/lib/photo-layouts.ts). Missing means 'one', the original look. */
    photoLayout?: string;
    /** The page design (src/lib/story-design.ts). Missing means 'standard'. */
    storyDesign?: string;
    /** Set only when the byline links to a visible author profile (issue #184): its address. Not part of any feed. */
    authorPage?: string;
    /** Set only when the typed church links to a visible church or school entry (issue #185): its address. Not part of any feed. */
    churchPage?: string;
    /** Topics a reader can follow (issue #190), by name; present only when there is one that is not hidden. */
    topics?: { slug: string; name: string }[];
    /** The story's place among the live parts of its series (issue #190). */
    series?: { slug: string; name: string; part: number; total: number; prev?: { slug: string; title: string }; next?: { slug: string; title: string } };
    dropCap?: boolean;
    storyBlocks?: StoryBlock[];
    announcement?: Announcement | null;
    /** Issue #259: present only for a video, audio, gallery or live item. */
    contentType?: ContentType;
    liveStream?: LiveDetails;
    /** Issue #310: where a document item's PDF is read and how large it is. */
    documentLink?: { href: string; bytes: number };
    photoFocus?: { focalX: number; focalY: number; zoom?: number; fit?: 'cover' | 'contain'; fitFill?: 'blur' | 'paper' | 'navy'; caption?: string }[];
    featured: boolean;
    /** Issue #271, only while languages are on: the story's language code, when it is not the site's main one. */
    lang?: string;
    /** The live versions of this story, this one included, when there is more than one; `versionRank` 0 is what lists show. */
    translations?: { slug: string; code: string }[];
    versionSet?: string;
    versionRank?: number;
  };
}

/** `lang` for an element that holds a story's own words; nothing when the story is in the site's main language. */
export const langAttrs = (d: { lang?: string }): { lang?: string } => (d.lang ? { lang: d.lang } : {});

/**
 * One story per set of versions (issue #271), in the order given: the lowest rank present stands for its set. Stories with
 * no other version pass through, so with languages off this changes nothing.
 */
export function onePerSet<T extends PublicStory>(stories: T[]): T[] {
  const best = new Map<string, number>();
  for (const s of stories) if (s.data.versionSet) best.set(s.data.versionSet, Math.min(best.get(s.data.versionSet) ?? Infinity, s.data.versionRank ?? 0));
  return best.size ? stories.filter((s) => !s.data.versionSet || (s.data.versionRank ?? 0) === best.get(s.data.versionSet)) : stories;
}

export function bySection<T extends PublicStory>(stories: T[], section: string, area?: string): T[] {
  return onePerSet(stories.filter(
    (s) => belongsToSection(s.data, section) && (!area || s.data.section === section && s.data.area === area),
  ));
}
