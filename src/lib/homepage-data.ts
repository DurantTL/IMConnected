// What the newer home page designs and page parts show (issue #282, part two), looked up on the server for one render.
// A part with nothing to show is left out of the map, so the page draws nothing for it.
import { listAuthors } from './authors';
import { listVisibleChurches } from './churches';
import { STATES } from './church-fields';
import { hasProfilePhoto } from './profile-photo';
import { byEventDate, conferenceDay, isUpcomingEvent } from './event-spotlight';
import { featureOn } from './features';
import { latestIssue } from './issue-pages';
import { coverUrl } from './issue-covers';
import { libraryFile } from './media-library';
import { getIssue, readIssuesForPublic } from './newsletter-issues';
import { deadPageLinks } from './page-links';
import { oneOfEach } from './one-per-story';
import { storyUrl, type PublicStory } from './stories';
import { pollClosed, pollId, pollTotals } from './poll';
import { homepageStories } from './public-stories';
import type { HomepageBlock, HomepageDesign } from './homepage-layout';
import type { HomePart } from './homepage-parts';

export interface ShownPhoto { src: string; alt: string }
export interface ShownPerson { name: string; title: string; href: string; photo?: ShownPhoto }
export interface ShownPart {
  part: HomePart;
  photos: ShownPhoto[];
  people: ShownPerson[];
  countdown?: { days: number; title: string; href: string; date: string; lang?: string };
  /** Story slider and page-turn magazine (issue #283). */
  slides?: ShownSlide[];
  book?: { title: string; line: string; cover?: ShownPhoto; href?: string };
  /** Story map: places with their newest stories. */
  places?: { name: string; count: number; stories: ShownSlide[] }[];
  /** Reader poll; totals only once it is closed. */
  poll?: { id: string; closed: boolean; totals?: number[]; preview: boolean };
}
export interface ShownSlide { title: string; dek: string; href: string; lang?: string; photo?: ShownPhoto }
export interface ShownIssue { number: number; date: string; title: string; count: number; cover?: ShownPhoto & { credit: string } }
export interface HomeExtras { parts: Map<string, ShownPart>; issue?: ShownIssue; /** Something could not be read: do not cache the page. */ failed: boolean }

const slide = (s: PublicStory): ShownSlide => ({ title: s.data.title, dek: s.data.dek ?? '', href: storyUrl(s), lang: s.data.lang, ...(s.data.image ? { photo: { src: s.data.image, alt: s.data.imageAlt && s.data.imageAlt.trim() !== s.data.title.trim() ? s.data.imageAlt : '' } } : {}) });

/** Stories by conference or group (only while that feature is on) or by the state of their church page. */
function places(stories: PublicStory[], by: 'state' | 'group'): NonNullable<ShownPart['places']> {
  const state = by === 'state' ? new Map(listVisibleChurches().map((c) => [c.slug, STATES[c.state] ?? ''])) : null;
  const found = new Map<string, PublicStory[]>();
  for (const s of stories) {
    const name = state ? state.get(s.data.churchPage ?? '') : s.data.group?.name;
    if (!name) continue;
    let list = found.get(name);
    if (!list) found.set(name, (list = []));
    list.push(s);
  }
  return [...found].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0])).slice(0, 24).map(([name, list]) => ({ name, count: list.length, stories: list.slice(0, 6).map(slide) }));
}

const dayNumber = (day: string) => Date.parse(`${day}T00:00:00Z`) / 86_400_000;

/**
 * `preview` is the administrator preview: photos are read through the signed-in library address, because a part that is
 * not saved yet is not on the public site.
 */
export function homeExtras(blocks: readonly HomepageBlock[], design: HomepageDesign, stories: PublicStory[], preview = false): HomeExtras {
  const out: HomeExtras = { parts: new Map(), failed: false };
  if (design === 'issue' && featureOn('newsletter')) {
    const latest = latestIssue(stories);
    if (latest) {
      const read = readIssuesForPublic(() => getIssue(latest.number));
      out.failed ||= read.failed;
      const row = read.value;
      out.issue = { number: latest.number, date: latest.date, title: latest.title, count: latest.stories.length, ...(row?.coverFile ? { cover: { src: coverUrl(row.coverFile), alt: row.coverAlt, credit: row.coverCredit } } : {}) };
    }
  }
  let authors: ReturnType<typeof listAuthors> | undefined;
  // A link to a page of this site that is not live is left out, as in the menu and the footer (the editor says so).
  let dead: ReturnType<typeof deadPageLinks> | undefined;
  const live = (part: HomePart): HomePart => {
    if (part.links) return { ...part, links: part.links.filter((l) => !(dead ??= deadPageLinks())(l.href)) };
    return part.href && (dead ??= deadPageLinks())(part.href) ? { ...part, href: undefined } : part;
  };
  for (const block of blocks) {
    const part = block.part && live(block.part);
    if (!block.visible || !part) continue;
    const shown: ShownPart = { part, photos: [], people: [] };
    try {
      for (const p of part.photos ?? []) {
        // The library's own visibility rule: a hidden, deleted or unpublished photo is not shown (and /home-media refuses it).
        if (libraryFile(p.sha)) shown.photos.push({ src: preview ? `/api/admin/media/${p.sha}` : `/home-media/${p.sha}`, alt: p.alt });
      }
      if (part.people?.length) {
        // Only profiles a reader can already open: visible, and linked from a live story.
        const open = new Set(stories.map((s) => s.data.authorPage).filter(Boolean));
        authors ??= listAuthors();
        for (const id of part.people) {
          const a = authors.find((x) => x.id === id);
          if (!a || !a.visible || !open.has(a.slug)) continue;
          shown.people.push({ name: a.name, title: a.title, href: `/authors/${a.slug}/`, ...(hasProfilePhoto('authors', a.photoFile) ? { photo: { src: `/authors/${a.slug}/photo?v=${a.photoFile.slice(0, 8)}`, alt: a.photoAlt } } : {}) });
        }
      }
    } catch (err) {
      out.failed = true;
      console.error('[homepage-parts] a part could not be read:', err instanceof Error ? err.message.slice(0, 200) : 'unknown error');
    }
    try { interactive(shown, block.key, stories, preview); } catch (err) {
      out.failed = true;
      console.error('[homepage-parts] a part could not be read:', err instanceof Error ? err.message.slice(0, 200) : 'unknown error');
    }
    if (part.type === 'countdown' && featureOn('events')) {
      const today = conferenceDay();
      const next = oneOfEach(stories, (s) => isUpcomingEvent(s, today) && !!s.data.announcement?.eventDate).sort(byEventDate)[0];
      if (next) shown.countdown = { days: Math.round(dayNumber(next.data.announcement!.eventDate!) - dayNumber(today)), title: next.data.title, href: storyUrl(next), date: next.data.announcement!.eventDate!, lang: next.data.lang };
    }
    if (hasContent(shown)) out.parts.set(block.key, shown);
  }
  return out;
}

/** What the interactive parts of issue #283 show. */
function interactive(shown: ShownPart, key: string, stories: PublicStory[], preview: boolean) {
  const { part, photos } = shown;
  if (part.type === 'slider') shown.slides = homepageStories(stories).filter((s) => !!s.data.image).slice(0, 10).map(slide);
  if (part.type === 'map') shown.places = places(stories, part.mapBy ?? 'state');
  if (part.type === 'flipbook') {
    if (photos.length) shown.book = { title: part.heading || 'Photo album', line: '' };
    else {
      const latest = featureOn('newsletter') ? latestIssue(stories) : null;
      if (latest) {
        const row = readIssuesForPublic(() => getIssue(latest.number)).value;
        shown.slides = latest.stories.slice(0, 6).map(slide);
        shown.book = { title: latest.title || `Issue ${latest.number}`, line: `Issue ${latest.number}`, href: `/issues/${latest.number}/`, ...(row?.coverFile ? { cover: { src: coverUrl(row.coverFile), alt: row.coverAlt } } : {}) };
      }
    }
  }
  if (part.type === 'poll' && part.question && (part.choices?.length ?? 0) >= 2) {
    const closed = pollClosed(part.closes);
    shown.poll = { id: pollId(part.question, part.choices!), closed, preview, ...(closed ? { totals: pollTotals(key, part) } : {}) };
  }
}

function hasContent({ part, photos, people, countdown, slides, book, places, poll }: ShownPart): boolean {
  switch (part.type) {
    case 'quote': return !!part.text;
    case 'links': return !!part.links?.length;
    case 'phototext': return !!part.text || photos.length > 0;
    case 'gallery': return photos.length > 0;
    case 'faq': return !!part.questions?.length;
    case 'countdown': return !!countdown;
    case 'button': return !!part.href && !!part.label;
    case 'people': return people.length > 0;
    case 'slider': return (slides?.length ?? 0) > 1;
    case 'flipbook': return !!book && (photos.length > 1 || !!slides?.length);
    case 'map': return !!places?.length;
    case 'compare': return photos.length === 2;
    case 'timeline': return !!part.entries?.length;
    case 'poll': return !!poll;
    case 'quiz': return !!part.quiz?.length;
    default: return false;
  }
}
