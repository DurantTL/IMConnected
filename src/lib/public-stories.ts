import { GROUPS_SLUG, groupHref, publicGroup, publicGroupNames } from './groups';
import { addressFree } from './sections';
import { featureOn, kindOn } from './features';
import { storyBlockPhotos, mapStoryPhotos, walkStoryBlocks, withoutBlock, type StoryBlock } from './story-blocks';
import { isMainMedia } from './content-types';
// Where the public pages get their stories (epic #25, step 4). Server-side only.
//
// One source: the stories table. The built content collection is NOT a fallback any more: after the one-time adoption
// (story-adopt.ts) the database is the truth, and an empty table is a real empty site. If the table can't be read,
// pages answer 503 (StoriesUnavailable / unavailableResponse) instead of showing stale built content.
// Photo addresses on these pages are the row's /media copy when we hold the file, else the photo's own address.
import type { PublicStory } from './stories';
import { oneOfEach } from './one-per-story';
import { effective, languagesOn } from './translations';
import { languageLinks, type LanguageLinks } from './public-languages';
import { getStoryBySlug, listStories, LIST_MAX, type Story } from './story-store';
import { allCorrections, listCorrections, type Correction } from './story-notes';
import { bylineSlug, publicLinks, visibleAuthor, type Author } from './authors';
import { publicChurchLinks, visibleChurch, type Church } from './churches';
import { publicTagLinks, visibleTag, type Tag, type TagKind } from './topics';
import { adoptionDone, adoptionInFlight } from './story-adopt';
import { getDb } from './db';
import { cacheGeneration, TTL_MS } from './public-cache';
import { conferenceDay } from './event-spotlight';
import { organization } from './organization';
import { renderStoryBlocksSafe } from './story-block-render';
import { renderMediaMarkdown } from './story-media-render';

/** The /media address of a photo we hold, else the photo's own address. */
function photoUrl(s: Story, index: number, original: string): string {
  const row = s.photoRows.find((p) => p.position === index);
  return row?.path ? `/media/${row.path}` : original;
}

/** The visible authors and churches a story may link to, and the group names (read once for a whole list, issue #268). */
// Issue #271: with languages off nothing is read and nothing is added to a story.
const profileTargets = (languages = languagesOn() ? languageLinks() : null) => ({ authors: publicLinks(), churches: publicChurchLinks(), tags: publicTagLinks(), groups: publicGroupNames(), groupPages: addressFree(GROUPS_SLUG), languages });

function versionData(s: Story, languages: LanguageLinks | null) {
  if (!languages) return {};
  const code = effective(s.language ?? '', languages.main);
  const v = languages.bySlug.get(s.slug);
  return {
    ...(code === languages.main ? {} : { lang: code }),
    ...(v ? { translations: v.translations, versionSet: v.set, versionRank: v.rank } : {}),
  };
}

export function toPublicStory(s: Story, links: ReturnType<typeof profileTargets> = profileTargets(), corrections: Correction[] = listCorrections(s.id)): PublicStory {
  const lead = s.image ? 1 : 0;
  const topics = (s.topics ?? []).flatMap((id) => links.tags.topics.get(id) ?? []).sort((a, b) => a.name.localeCompare(b.name, 'en'));
  const series = links.tags.series.get(s.slug);
  const group = publicGroup(s.groupKey, links.groups); // issue #267
  return {
    id: s.slug,
    body: s.body,
    data: {
      title: s.title,
      dek: s.dek,
      section: s.section,
      additionalSections: s.additionalSections,
      keyPoints: s.keyPoints ?? [],
      ...(s.searchTitle ? { searchTitle: s.searchTitle } : {}),
      ...(s.searchDescription ? { searchDescription: s.searchDescription } : {}),
      newsletterIssue: s.newsletterIssue?.date === undefined || !featureOn('newsletter') ? undefined : { number: s.newsletterIssue.number, date: s.newsletterIssue.date, title: s.newsletterIssue.title ?? '', position: s.newsletterIssue.position },
      area: s.area,
      column: s.column,
      author: s.author,
      authorTitle: s.authorTitle,
      authorPage: bylineSlug(links.authors, s.authorId, s.author),
      church: s.church,
      churchPage: bylineSlug(links.churches, s.churchId, s.church ?? ''),
      // Issue #190: present only for a story with a topic or series, so every other story reads exactly as before.
      ...(topics.length ? { topics } : {}),
      ...(series ? { series } : {}),
      ...(group ? { group, ...(links.groupPages ? { groupPage: groupHref(group.key) } : {}) } : {}),
      date: new Date(`${s.date}T00:00:00.000Z`),
      image: s.image ? photoUrl(s, 0, s.image) : undefined,
      imageAlt: s.imageAlt,
      photoCredit: s.photoCredit,
      photos: s.photos.map((p, i) => photoUrl(s, lead + i, p)),
      photoAlts: s.photoAlts,
      photoLayout: s.photoLayout,
      storyDesign: s.storyDesign,
      opening: s.opening,
      dropCap: s.dropCap,
      announcement: s.announcement,
      // Issue #259: present only for a typed item, so every other story reads exactly as before.
      ...(s.contentType ? { contentType: s.contentType, ...(s.liveDetails ? { liveStream: s.liveDetails } : {}) } : {}),
      ...(s.contentType === 'document' && s.document ? { documentLink: { href: `/media/stories/${s.slug}/${s.document.file}`, bytes: s.document.bytes } } : {}),
      storyBlocks: s.storyBlocks && mapStoryPhotos(s.storyBlocks, (block) => {
        if (!block.url) return block;
        const sources = [...(s.image ? [s.image] : []), ...s.photos];
        const index = block.photoIndex !== undefined && sources[block.photoIndex] === block.url ? block.photoIndex : sources.indexOf(block.url);
        return index < 0 ? block : { ...block, url: photoUrl(s, index, block.url) };
      }),
      photoFocus: s.photoRows.map((p) => ({ focalX: p.focalX ?? 50, focalY: p.focalY ?? 50, zoom: p.zoom ?? 1, fit: p.fit ?? 'cover', fitFill: p.fitFill ?? 'blur', caption: p.caption ?? '' })),
      featured: s.featured,
      ...versionData(s, links.languages),
      // Issue #191: present only for a story with a public note, so every other story reads exactly as before.
      ...(s.publicUpdatedOn ? { updated: s.publicUpdatedOn } : {}),
      ...(corrections.length ? { corrections: corrections.map(({ date, text }) => ({ date, text })) } : {}),
    },
  };
}

/** Every live story straight from the table, newest first. Not cached: callers that need the freshest answer (the Studio list) use it. */
export function listLiveFromDb(): PublicStory[] {
  const out: PublicStory[] = [];
  const links = profileTargets();
  const corrections = allCorrections();
  for (let offset = 0; ; offset += LIST_MAX) {
    const page = listStories({ limit: LIST_MAX, offset });
    for (const s of page) if (!s.draft && kindOn(s.announcement?.kind) && kindOn(s.contentType)) out.push(toPublicStory(s, links, corrections.get(s.id) ?? []));
    if (page.length < LIST_MAX) return out;
  }
}

/**
 * The database cannot be read. Pages and feeds answer 503 (unavailableResponse) rather than show anything else: the
 * build is no longer a source of content, and an old copy of the site would hide a real problem.
 */
export class StoriesUnavailable extends Error {
  constructor(cause?: unknown) {
    super('The stories could not be read.');
    if (cause !== undefined) console.error('[stories] could not read the stories table:', cause instanceof Error ? cause.message.slice(0, 200) : 'unknown error');
  }
}

/** A 503 that says to try again; never cached (only 200 responses are) and marked no-store. */
export function unavailableResponse(): Response {
  return new Response(
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Back in a moment</title><body style="font-family:system-ui;max-width:640px;margin:48px auto;padding:0 16px"><h1>We’ll be right back</h1><p>${organization().name.replace(/&/g, '&amp;').replace(/</g, '&lt;')} can’t load its stories right now. Please try again in a minute.</p></body>`,
    { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Retry-After': '30' } },
  );
}

/** The 503 response for a StoriesUnavailable; any other error is rethrown. */
export function asUnavailable(err: unknown): Response {
  if (err instanceof StoriesUnavailable) return unavailableResponse();
  throw err;
}

/** Wait (up to 60 s) for the one-time adoption only when the table is still empty, i.e. a brand new database. */
export async function ready(): Promise<void> {
  const db = getDb(); // starts the adoption on the first use after a start
  if (adoptionDone()) return;
  const running = adoptionInFlight();
  if (!running) return;
  let empty = false;
  try {
    empty = Number((db.prepare('SELECT COUNT(*) AS n FROM stories').get() as { n: number }).n) === 0;
  } catch { /* the read below reports it */ }
  if (empty) await Promise.race([running, new Promise((r) => setTimeout(r, 60_000).unref?.())]);
}

// The whole list is kept for reuse by the home page, the section pages and the feeds; it goes with every invalidation.
let listed: { generation: number; at: number; stories: PublicStory[] } | undefined;

/** Published stories, newest first (date, then published_at, then slug). Throws StoriesUnavailable when the table can't be read. */
export async function getPublicStories(): Promise<PublicStory[]> {
  try {
    await ready();
    const generation = cacheGeneration();
    if (listed && listed.generation === generation && Date.now() - listed.at < TTL_MS) return listed.stories;
    const stories = listLiveFromDb();
    listed = { generation, at: Date.now(), stories };
    return stories;
  } catch (err) {
    throw new StoriesUnavailable(err);
  }
}

/** One published story, or undefined for an unknown or unpublished slug. Throws StoriesUnavailable when the table can't be read. */
export async function getPublicStory(slug: string): Promise<PublicStory | undefined> {
  try {
    await ready();
    const s = getStoryBySlug(slug);
    if (!s || s.draft || !kindOn(s.announcement?.kind) || !kindOn(s.contentType)) return undefined;
    // One story asks only about its own set.
    return toPublicStory(s, profileTargets(languagesOn() ? languageLinks([s.translationSet || `s:${s.id}`]) : null));
  } catch (err) {
    throw new StoriesUnavailable(err);
  }
}

/**
 * A visible profile with its live stories, newest first, or null: hidden, unknown and empty profiles are alike (issue #184).
 * Throws StoriesUnavailable when the tables can't be read.
 */
export async function getPublicAuthor(slug: string | undefined): Promise<{ author: Author; stories: PublicStory[] } | null> {
  const all = await getPublicStories();
  try {
    const author = visibleAuthor(slug);
    if (!author) return null;
    const stories = oneOfEach(all, (s) => s.data.authorPage === author.slug);
    return stories.length ? { author, stories } : null;
  } catch (err) {
    throw new StoriesUnavailable(err);
  }
}

/**
 * A visible church or school with its live stories, newest first, or null: hidden, unknown and empty entries are alike
 * (issue #185). Throws StoriesUnavailable when the tables can't be read.
 */
export async function getPublicChurch(slug: string | undefined): Promise<{ church: Church; stories: PublicStory[] } | null> {
  const all = await getPublicStories();
  try {
    const church = visibleChurch(slug);
    if (!church) return null;
    const stories = oneOfEach(all, (s) => s.data.churchPage === church.slug);
    return stories.length ? { church, stories } : null;
  } catch (err) {
    throw new StoriesUnavailable(err);
  }
}

/**
 * A topic or series that is not hidden with its live stories (a topic newest first, a series in part order), or null:
 * hidden, unknown and empty ones are alike (issue #190). Throws StoriesUnavailable when the tables can't be read.
 */
export async function getPublicTag(kind: TagKind, slug: string | undefined): Promise<{ tag: Tag; stories: PublicStory[] } | null> {
  const all = await getPublicStories();
  try {
    const tag = visibleTag(kind, slug);
    if (!tag) return null;
    const stories = kind === 'topic'
      ? oneOfEach(all, (s) => !!s.data.topics?.some((t) => t.slug === tag.slug))
      : oneOfEach(all, (s) => s.data.series?.slug === tag.slug).sort((a, b) => a.data.series!.part - b.data.series!.part);
    return stories.length ? { tag, stories } : null;
  } catch (err) {
    throw new StoriesUnavailable(err);
  }
}

/** A story's body as HTML. Raw HTML in the Markdown is neutralised, and links with a script scheme become "#". */
export async function renderStoryBody(story: PublicStory): Promise<string> {
  return (await renderStoryContent(story)).html;
}

/** What stands under the headline (recordings, a clip instead of the main photo, a typed item's own media) and what is left
 * in the text. The story page and the editor's preview share it. */
export function splitTopMedia(stored: StoryBlock[], type: NonNullable<PublicStory['data']['contentType']> | '', announcement: boolean) {
  // Issue #259: a video or audio item's own media stands under the headline, and only there.
  const main = type ? walkStoryBlocks(stored).find((b) => isMainMedia(type, b)) : undefined;
  const all = main ? withoutBlock(stored, main.id) : stored;
  const atTop = (b: StoryBlock) => b.type === 'audio' && !!b.top;
  const instead = (b: StoryBlock) => b.type === 'clip' && !!b.top && !!b.file && !announcement;
  const blocks = all.filter((b) => !atTop(b) && !instead(b));
  const mainTop = main ? [main.type === 'video' ? main : { ...main, top: true }] : [];
  const audioParts = [...mainTop.filter((b) => b.type === 'audio'), ...all.filter(atTop)];
  const videoParts = [...mainTop.filter((b) => b.type !== 'audio'), ...all.filter(instead)];
  return { main, blocks, audioParts, videoParts };
}

export async function renderStoryContent(story: PublicStory): Promise<{ html: string; used: Set<string>; usedPhotoIndices?: Set<number>; /** Recordings shown under the headline (issue #257). */ audioTop?: string; /** A clip shown instead of the main photo (issue #258). */ videoTop?: string }> {
  if (story.data.storyBlocks?.length) {
    const { main, blocks, audioParts, videoParts } = splitTopMedia(story.data.storyBlocks, story.data.contentType ?? '', !!story.data.announcement);
    const audioSrc = (file: string) => `/media/stories/${story.id}/${file}`;
    const videoSrc = audioSrc;
    const audioTop = audioParts.length ? await renderStoryBlocksSafe(audioParts, { audioSrc }) : '';
    const videoHtml = videoParts.length ? await renderStoryBlocksSafe(videoParts, { videoSrc, mainPoster: story.data.image ? { url: story.data.image, alt: story.data.imageAlt } : undefined }) : '';
    // A video item's linked video keeps the width of the words under it.
    const videoTop = videoHtml && main?.type === 'video' ? `<div class="type-main">${videoHtml}</div>` : videoHtml;
    const photos = storyBlockPhotos(story.data.storyBlocks).filter((p) => p.url);
    const sources = [...(story.data.image ? [story.data.image] : []), ...story.data.photos];
    const resolveCaption = (b: StoryBlock) => { const i = b.photoIndex !== undefined && sources[b.photoIndex] === b.url ? b.photoIndex : sources.indexOf(b.url ?? ''); return i < 0 ? undefined : story.data.photoFocus?.[i]?.caption; };
    const indices = new Set(photos.filter((p) => p.photoIndex !== undefined).map((p) => p.photoIndex!));
    if (videoParts.some((b) => b.type === 'clip') && story.data.image) indices.add(0); // the clip stands where the main photo was
    return { ...(audioTop ? { audioTop } : {}), ...(videoTop ? { videoTop } : {}), html: await renderStoryBlocksSafe(blocks, { audioSrc, videoSrc, flyerUrl: story.data.announcement ? story.data.image : undefined, resolveCaption }), used: new Set(photos.filter((p) => p.photoIndex === undefined).map((p) => p.url!)), usedPhotoIndices: indices };
  }
  const d = story.data;
  const photos = [...(d.image ? [{ src: d.image, alt: d.imageAlt ?? '' }] : []), ...d.photos.map((src, i) => ({ src, alt: d.photoAlts[i] ?? '' }))].map((photo, i) => ({ ...photo, ...d.photoFocus?.[i] }));
  const rendered = await renderMediaMarkdown(story.body ?? '', photos, false, d.announcement ? 0 : undefined);
  return { html: rendered.html, used: new Set(), usedPhotoIndices: rendered.used };
}

/**
 * How many days back the home page reaches (issue #97). Every home page block (hero, latest rail, section blocks and
 * the news areas) draws only from stories dated within this many days of today's America/Chicago day, plus any story
 * marked featured whatever its date. Section pages, search and the feeds are not affected and still list everything.
 *
 * Caching: the window moves with the calendar, not with a publish. The home page is held in the in-memory page cache
 * for at most one TTL (10 minutes, public-cache.ts) and invalidateStories() clears it on every write, so a story may
 * stay up to one TTL (plus the up to 6 minute Cloudflare/browser window) past its 90th day. That is acceptable.
 */
export const HOMEPAGE_RECENT_DAYS = 90;

/** The home page pool: stories dated in the last HOMEPAGE_RECENT_DAYS days (inclusive) or featured. Keeps the input order, and every
 * version of a story: each block reduces what it shows with oneOfEach(), after its own filter. */
export function homepageStories<T extends PublicStory>(stories: T[], today = conferenceDay()): T[] {
  const [y, m, d] = today.split('-').map(Number);
  const cutoff = new Date(Date.UTC(y, m - 1, d - HOMEPAGE_RECENT_DAYS)).toISOString().slice(0, 10);
  return stories.filter((s) => s.data.featured || s.data.date.toISOString().slice(0, 10) >= cutoff);
}
