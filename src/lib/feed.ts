import { oneOfEach } from './one-per-story';
import { organization } from './organization';
import type { ContentType, LiveDetails } from './content-types';
import type { Announcement } from './announcement';
// Story feed data shared by /stories.json and /rss.xml.
// URLs are absolute so the items work outside the site (email, feed readers).
import { mapStoryBlocks, mapStoryPhotos, escapeStoryBlocks, type StoryBlock } from './story-blocks';
import { storyUrl } from './stories';
import { getPublicStories } from './public-stories';
import { getSection, areaLabel, inSectionOrder } from './sections';
import { photoLayoutOrDefault } from './photo-layouts';
import { storyDesignOrDefault } from './story-design';
import { stripMediaMarkers } from './story-media';
import { normalizeKeyPoints } from './key-points';

/** How many of the newest stories the feeds include. */
export const FEED_LIMIT = 50;

export interface FeedItem {
  id: string;
  url: string;
  title: string;
  dek?: string;
  section: string;
  additionalSections?: string[];
  /** Additive (issue #98): present only for a story with a newsletter issue. */
  newsletterIssue?: { number: number; date: string; title: string; position: number | null };
  /** Additive (issue #117): up to three plain-text key points; always present, `[]` when none. Escape them like any text. */
  keyPoints: string[];
  sectionLabel: string;
  area?: string;
  areaLabel?: string;
  column?: string;
  author: string;
  authorTitle?: string;
  church?: string;
  /** YYYY-MM-DD */
  date: string;
  image?: string;
  imageAlt?: string;
  photoCredit?: string;
  photos: string[];
  /** Alt text for each of `photos`, same order; entries may be empty */
  photoAlts: string[];
  /** Visible caption of the lead photo (issue #84); omitted when it has none. Plain text: escape it like any text. */
  imageCaption?: string;
  /** Visible caption of each of `photos`, same order; entries may be empty. Plain text. */
  photoCaptions: string[];
  /** How the story page arranges the photos: one, twoUp, heroGrid, mosaic, stack, carousel or threeUp (one = lead photo, others in a row) */
  photoLayout: string;
  /** Additive (issue #193): the chosen page design, standard, feature or photoEssay. Announcements and events are always standard. The page itself may still show Standard when the first photo is not suitable. */
  storyDesign: string;
  storyBlocks?: StoryBlock[];
  announcement?: Announcement | null;
  contentType?: ContentType;
  /** Times are what the clock says in `timeZone`. */
  liveStream?: LiveDetails & { timeZone: string };
  photoFocus?: { focalX: number; focalY: number; zoom?: number; fit?: 'cover' | 'contain'; fitFill?: 'blur' | 'paper' | 'navy' }[];
  /** Additive (issue #191): YYYY-MM-DD of the latest public update; omitted when there is none. `date` never changes. */
  updated?: string;
  /** Additive (issue #191): public corrections, oldest first; omitted when there are none. Plain text: escape it. */
  corrections?: { date: string; text: string }[];
  /** Additive (issue #190): omitted when the story has none. Names are plain text: escape them. */
  topics?: { name: string; url: string }[];
  /** Additive (issue #190): the story's place among the live parts of its series; omitted when it has none. */
  series?: { name: string; url: string; part: number; of: number };
  /** Additive (issue #267): the item's conference or group; only while the feature is on and one is set. */
  group?: { key: string; name: string };
  /** Additive (issue #271): the story's language code; only for a story that is not in the main language or has other versions. */
  language?: string;
  /** Additive (issue #271): the other live versions of this story. */
  translations?: { language: string; url: string }[];
  featured: boolean;
}

/** What feedItem reads from a story: a content-collection entry, or the same fields built from a dashboard draft. */
export interface FeedSource {
  id: string;
  data: {
    title: string;
    dek?: string;
    section: string;
  additionalSections?: string[];
    newsletterIssue?: { number: number; date: string; title: string; position: number | null } | null;
    keyPoints?: string[];
    area?: string;
    column?: string;
    author: string;
    authorTitle?: string;
    church?: string;
    date: Date;
    image?: string;
    imageAlt?: string;
    photoCredit?: string;
    photos: string[];
    photoAlts: string[];
    photoLayout?: string;
    storyDesign?: string;
    storyBlocks?: StoryBlock[];
    contentType?: ContentType;
    liveStream?: LiveDetails;
    announcement?: Announcement | null;
    photoFocus?: { focalX: number; focalY: number; zoom?: number; fit?: 'cover' | 'contain'; fitFill?: 'blur' | 'paper' | 'navy'; caption?: string }[];
    updated?: string;
    corrections?: { date: string; text: string }[];
    topics?: { slug: string; name: string }[];
    series?: { slug: string; name: string; part: number; total: number };
    group?: { key: string; name: string };
    lang?: string;
    translations?: { slug: string; code: string }[];
    featured: boolean;
  };
}

/** Issue #271: nothing at all for a story in the main language with no other version. */
function languageFields(id: string, d: FeedSource['data'], abs: (path: string) => string): Pick<FeedItem, 'language' | 'translations'> {
  const language = d.lang ?? d.translations?.find((t) => t.slug === id)?.code;
  const others = d.translations?.filter((t) => t.slug !== id) ?? [];
  return { ...(language ? { language } : {}), ...(others.length ? { translations: others.map((t) => ({ language: t.code, url: abs(storyUrl({ id: t.slug })) })) } : {}) };
}

export function feedItem(story: FeedSource, site: URL): FeedItem {
  const d = story.data;
  const abs = (path: string) => new URL(path, site).href;
  const leadCaption = d.image ? d.photoFocus?.[0]?.caption ?? '' : '';
  return {
    id: story.id,
    url: abs(storyUrl(story)),
    title: d.title,
    dek: d.dek ? stripMediaMarkers(d.dek) : undefined,
    section: d.section,
    // Only sections this version knows: a reader of the feed could make nothing of another key.
    additionalSections: inSectionOrder(d.additionalSections ?? []).filter((k) => k !== d.section),
    ...(d.newsletterIssue ? { newsletterIssue: d.newsletterIssue } : {}),
    keyPoints: normalizeKeyPoints(d.keyPoints),
    sectionLabel: getSection(d.section)?.label ?? (d.section ? 'Stories' : ''), // a draft may have no section yet
    area: d.area,
    areaLabel: areaLabel(d.section, d.area),
    column: d.column,
    author: d.author,
    authorTitle: d.authorTitle,
    church: d.church,
    date: d.date.toISOString().slice(0, 10),
    image: d.image ? abs(d.image) : undefined,
    imageAlt: d.imageAlt,
    photoCredit: d.photoCredit,
    photos: d.photos.map(abs),
    photoAlts: d.photos.map((_, i) => d.photoAlts[i] ?? ''),
    photoLayout: photoLayoutOrDefault(d.photoLayout),
    storyDesign: d.announcement || d.contentType ? 'standard' : storyDesignOrDefault(d.storyDesign),
    ...(leadCaption ? { imageCaption: leadCaption } : {}),
    photoCaptions: d.photos.map((_, i) => d.photoFocus?.[i + (d.image ? 1 : 0)]?.caption ?? ''),
    ...(d.storyBlocks?.length ? { storyBlocks: mapStoryBlocks(mapStoryPhotos(escapeStoryBlocks(d.storyBlocks), (b) => b.url ? { ...b, url: abs(b.url) } : b), (b) => (b.type === 'audio' || b.type === 'clip') && b.file ? { ...b, src: abs(`/media/stories/${story.id}/${b.file}`), ...(b.captions ? { captionsSrc: abs(`/media/stories/${story.id}/${b.captions}`) } : {}) } : b) } : {}),
    ...(d.photoFocus?.some((p) => p.focalX !== 50 || p.focalY !== 50 || (p.zoom ?? 1) !== 1 || (p.fit ?? 'cover') !== 'cover') ? { photoFocus: d.photoFocus.map(({ caption: _caption, ...crop }) => crop) } : {}),
    ...(d.announcement ? { announcement: d.announcement } : {}),
    // Issue #259: additive, present only when set.
    ...(d.contentType ? { contentType: d.contentType, ...(d.liveStream ? { liveStream: { ...d.liveStream, timeZone: organization().timeZone } } : {}) } : {}),
    ...(d.updated ? { updated: d.updated } : {}),
    ...(d.corrections?.length ? { corrections: d.corrections } : {}),
    ...(d.topics?.length ? { topics: d.topics.map((t) => ({ name: t.name, url: abs(`/topics/${t.slug}/`) })) } : {}),
    ...(d.series ? { series: { name: d.series.name, url: abs(`/series/${d.series.slug}/`), part: d.series.part, of: d.series.total } } : {}),
    ...(d.group ? { group: d.group } : {}),
    ...languageFields(story.id, d, abs),
    featured: d.featured,
  };
}

/** `onePerStory`: a story with versions in several languages appears once (RSS). The JSON feed keeps every version. */
export async function getFeedItems(site: URL, onePerStory = false): Promise<FeedItem[]> {
  const all = await getPublicStories();
  const stories = onePerStory ? oneOfEach(all, () => true) : all;
  return stories.slice(0, FEED_LIMIT).map((s) => feedItem(s, site));
}
