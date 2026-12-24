// The pixel size of a story's or draft's photo, from the files we hold (issue #193). An address on another site is never
// fetched: its size is unknown. Server only.
import { imageSize, type ImageSize } from './image-size';
import { resolveMediaFile } from './media';
import { uploadFile } from './drafts';
import { getStoryBySlug } from './story-store';

/** A public page's photo address: only /media/ files are ours to read. */
export function mediaPhotoSize(url: string | undefined): ImageSize | undefined {
  if (!url?.startsWith('/media/')) return undefined;
  const found = resolveMediaFile(url.slice('/media/'.length));
  return (found && imageSize(found.file)) || undefined;
}

/** A draft photo: an upload, or (for a story opened for editing) the story's own copy. */
export function draftPhotoSize(photo: { path?: string | null; url?: string | null }, slug?: string | null): ImageSize | undefined {
  if (photo.path) {
    const file = uploadFile(photo.path);
    return (file && imageSize(file)) || undefined;
  }
  if (!photo.url) return undefined;
  if (photo.url.startsWith('/media/')) return mediaPhotoSize(photo.url);
  const story = slug ? getStoryBySlug(slug, { includeUnpublished: true }) : undefined;
  if (!story) return undefined;
  const position = [...(story.image ? [story.image] : []), ...story.photos].indexOf(photo.url);
  const path = story.photoRows.find((row) => row.position === position)?.path;
  return path ? mediaPhotoSize(`/media/${path}`) : undefined;
}
