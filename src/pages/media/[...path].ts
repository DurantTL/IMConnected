import { featureOn, sitePathOff } from '../../lib/features';
import { PICTURE_FILE, podcastView } from '../../lib/podcast';
import type { APIRoute } from 'astro';
import fs from 'node:fs';
import path from 'node:path';
import { mediaDir, resolveMediaFile } from '../../lib/media';
import { audioType } from '../../lib/audio-files';
import { videoType } from '../../lib/video-files';
import { sendAudio } from '../../lib/audio-send';
import { AUDIO_KEY, VIDEO_KEY, CAPTIONS_KEY } from '../../lib/story-blocks';
import { DOCUMENT_KEY } from '../../lib/content-types';
import { documentHeaders } from '../../lib/document-send';
import { CLEAN_VERSION, etagMatches, openCleanPhoto } from '../../lib/clean-send';
import { pictureMentioned } from '../../lib/newsletter-store';
import { documentVisible, mediaPhotoVisible, PHOTO_CACHE_CONTROL } from '../../lib/photo-visibility';

// GET /media/<path>: photos from DATA_DIR/media. Not under /admin, so the middleware returns immediately.
//   stories/<slug>/<file>  only while that story is on the site (photo-visibility.ts); kept for minutes, then revalidated
//   issues/<number>/<file> newsletter covers; a new cover is a new address, so these are kept for a year
//   newsletters/<file>     pictures copied for email (issue #275), while an edition mentions them; a year, because a
//                          sent email goes on asking for them whatever happens to the story they came from
// Nothing else is served. Hidden, unknown and malformed addresses answer the same 404. Photos are sent without hidden
// information (clean-send.ts); signed-in people see photos of unpublished stories through /api/admin/photos.
export const prerender = false;

const plain = (status: number, text: string) => new Response(text, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' } });
const notFound = () => plain(404, 'Not found');

/** The file in a story's folder, or null; a link anywhere on the way out of the media folder is refused. */
function storyMediaFile(slug: string, file: string): string | null {
  if (!/^[A-Za-z0-9_][A-Za-z0-9._-]{0,199}$/.test(slug)) return null;
  try {
    const real = fs.realpathSync(path.join(mediaDir(), 'stories', slug, file));
    return real.startsWith(fs.realpathSync(mediaDir()) + path.sep) && fs.statSync(real).isFile() ? real : null;
  } catch { return null; }
}

async function serve(request: Request, head: boolean): Promise<Response> {
  // Use the raw path, not the decoded route parameter, so encoded traversal can't be normalised away first.
  const pathname = new URL(request.url).pathname;
  if (!pathname.startsWith('/media/')) return notFound();
  let rel: string;
  try { rel = decodeURIComponent(pathname.slice('/media/'.length)); } catch { return notFound(); }
  const parts = rel.split('/');
  // The podcast feed's picture (issue #310): public by design, while the feed is on.
  if (parts.length === 2 && parts[0] === 'podcast') {
    const picture = featureOn('podcastfeed') && PICTURE_FILE.test(parts[1]) && podcastView().value.picture === parts[1] && resolveMediaFile(pathname.slice('/media/'.length));
    const sent = picture && await sendAudio(picture.file, request, { 'Content-Type': picture.type, 'Cache-Control': PHOTO_CACHE_CONTROL, ETag: `"${parts[1]}"` });
    return sent || notFound();
  }
  // Not turned off with the feature: an email already sent still shows these.
  if (parts.length === 2 && parts[0] === 'newsletters') {
    let used: boolean;
    try { used = pictureMentioned(parts[1]); } catch { return plain(503, 'Temporarily unavailable'); }
    const found = used && resolveMediaFile(pathname.slice('/media/'.length));
    return found ? photoResponse(request, head, found, parts[1], 'public, max-age=31536000, immutable') : notFound();
  }
  const story = parts.length === 3 && parts[0] === 'stories';
  if (!story && !(parts.length === 3 && parts[0] === 'issues')) return notFound();
  if (!story && sitePathOff(`/media/${rel}`)) return notFound(); // newsletter covers while newsletter issues are off
  // A story's recording, clip or captions file (issues #257, #258): the hash name, and the story rule photos follow.
  const audio = story && AUDIO_KEY.test(parts[2]);
  const video = story && (VIDEO_KEY.test(parts[2]) || CAPTIONS_KEY.test(parts[2]));
  const document = story && DOCUMENT_KEY.test(parts[2]); // a document item's PDF (issue #310); `?download` saves it
  if (story) {
    try {
      if (!(document ? documentVisible(parts[1], parts[2]) : mediaPhotoVisible(parts[1], parts[2]))) return notFound();
    } catch (err) {
      console.error('[photos] the database could not be read:', err instanceof Error ? err.message.slice(0, 200) : 'unknown error');
      return plain(503, 'Temporarily unavailable');
    }
  }
  if (audio || video || document) {
    const file = storyMediaFile(parts[1], parts[2]);
    const type = document ? documentHeaders(parts[1], new URL(request.url).searchParams.has('download')) : { 'Content-Type': (video ? videoType : audioType)(parts[2]) };
    const sent = file && await sendAudio(file, request, { ...type, 'Cache-Control': PHOTO_CACHE_CONTROL, ETag: `"${parts[2]}"` });
    return sent || notFound();
  }
  const found = resolveMediaFile(pathname.slice('/media/'.length));
  if (!found) return notFound();
  return photoResponse(request, head, found, parts[2], story ? PHOTO_CACHE_CONTROL : 'public, max-age=31536000, immutable');
}

/** A picture, sent without hidden information. */
async function photoResponse(request: Request, head: boolean, found: { file: string; type: string }, name: string, cache: string): Promise<Response> {
  const headers: Record<string, string> = {
    'Content-Type': found.type,
    'Cache-Control': cache,
    // Files are named by the hash of their content.
    ETag: `"${CLEAN_VERSION}-${path.basename(name)}"`,
    'X-Content-Type-Options': 'nosniff',
  };
  if (etagMatches(request.headers.get('if-none-match'), headers.ETag)) {
    const { 'Content-Type': _type, ...rest } = headers;
    return new Response(null, { status: 304, headers: rest });
  }
  // Opened first and measured on the open handle, so a file removed meanwhile is a 404, never a 200 with a broken body.
  const photo = await openCleanPhoto(found.file);
  if (!photo || photo === 'withheld') return notFound();
  headers['Content-Length'] = String(photo.size);
  if (head) {
    await photo.close();
    return new Response(null, { status: 200, headers });
  }
  return new Response(photo.stream(), { status: 200, headers });
}

export const GET: APIRoute = ({ request }) => serve(request, false);
export const HEAD: APIRoute = ({ request }) => serve(request, true);
