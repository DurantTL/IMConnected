// Structured data for a story page (issue #264). Only stored facts are said: a type that would need a guess is left out.
// Google's documented requirements (read December 2026): Event needs a name, a start date and a place with an address;
// VideoObject needs a name, a thumbnail and the day it was uploaded.
import { getDb } from './db';
import { organization } from './organization';
import { walkStoryBlocks } from './story-blocks';
import { isMainMedia } from './content-types';
import type { PublicStory } from './stories';

/** Safe inside a <script> element: no "<" survives, so nothing can close it or open a comment. */
export const jsonLd = (value: unknown): string => JSON.stringify(value).replace(/</g, '\\u003c');

const absolute = (path: string, site: URL | undefined) => new URL(path, site).href;
const plain = (text: string) => text.replace(/&lt;/g, '<');

/** A place that is only on a screen, or not known yet, is not somewhere to go, so no event is described there. */
const NOT_A_PLACE = /\b(online|virtual|virtually|zoom|webinar|live ?stream(?:s|ed|ing)?|facebook|youtube|google meet|microsoft teams|tba|tbd)\b|\b(?:details|location|place|venue) to (?:come|follow)\b|\bto be (announced|decided|determined|confirmed)\b|https?:|\bwww\./i;

/** The Event for an event announcement with a date and a place, else null. */
export function eventData(story: PublicStory, site: URL | undefined): Record<string, unknown> | null {
  const d = story.data;
  const a = d.announcement;
  const place = a?.location?.trim() ?? '';
  if (a?.kind !== 'event' || !a.eventDate || !place || NOT_A_PLACE.test(place)) return null;
  return {
    '@context': 'https://schema.org',
    '@type': 'Event',
    name: d.title,
    description: d.searchDescription || d.dek,
    startDate: a.eventDate,
    location: { '@type': 'Place', name: place, address: place },
    image: d.image ? absolute(d.image, site) : undefined,
    url: absolute(`/stories/${story.id}/`, site),
  };
}

/** When a video file was uploaded here; null when that was not recorded, and then no video is described. */
function uploadedAt(file: string): number | null {
  try {
    const row = getDb().prepare('SELECT MIN(created_at) AS t FROM draft_video WHERE file = ?').get(file) as { t: number | null } | undefined;
    return row?.t ? Number(row.t) : null;
  } catch {
    return null;
  }
}

/**
 * The VideoObject for a story whose main thing is an uploaded video: its own main photo is the picture readers see before
 * Play. A linked YouTube or Vimeo video, and a live stream, have no stored picture and upload day of their own.
 */
export function videoData(story: PublicStory, site: URL | undefined): Record<string, unknown> | null {
  const d = story.data;
  if (d.announcement || !d.image || !d.storyBlocks) return null;
  const clips = walkStoryBlocks(d.storyBlocks).filter((b) => b.type === 'clip' && b.file);
  const clip = d.contentType === 'video' ? clips.find((b) => isMainMedia('video', b)) : clips.find((b) => b.top);
  if (!clip) return null;
  const uploaded = uploadedAt(clip.file!);
  if (!uploaded) return null;
  return {
    '@context': 'https://schema.org',
    '@type': 'VideoObject',
    name: plain(clip.label?.trim() || d.title),
    description: plain(clip.caption?.trim() || d.searchDescription || d.dek || '') || undefined,
    thumbnailUrl: absolute(d.image, site),
    uploadDate: new Date(uploaded).toISOString(),
    contentUrl: absolute(`/media/stories/${story.id}/${clip.file}`, site),
    duration: clip.seconds ? `PT${clip.seconds}S` : undefined,
  };
}

/** Matches the links shown above the headline: Home, then the section. */
export function breadcrumbData(section: { key: string; label: string } | undefined, site: URL | undefined): Record<string, unknown> | null {
  if (!section) return null;
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'Home', item: absolute('/', site) },
      { '@type': 'ListItem', position: 2, name: section.label, item: absolute(`/${section.key}/`, site) },
    ],
  };
}

/** The publisher, said once on the home page. */
export function organizationData(site: URL | undefined): Record<string, unknown> {
  const org = organization();
  return { '@context': 'https://schema.org', '@type': 'Organization', name: org.publisher, url: org.publisherUrl || absolute('/', site) };
}
