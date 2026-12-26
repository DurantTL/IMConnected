// A draft's clips and captions files (issue #258); the route's rules are media-upload.ts's. An upload can hold a clip, a
// captions file, or (without JavaScript) both.
import { adminVideoSrc, keepCaptions, keepClip, videoStore, videoType } from '../../../../../lib/video-files';
import { VIDEO_LIMITS } from '../../../../../lib/video-limits';
import { captionsText } from '../../../../../lib/captions';
import { mediaRoutes } from '../../../../../lib/media-upload';

export const prerender = false;

const routes = mediaRoutes({
  name: 'video', store: videoStore, limits: VIDEO_LIMITS, type: videoType,
  textFile: { field: 'captions', bytes: VIDEO_LIMITS.captionsKB * 1024 + 1, read: captionsText },
  async keep(read, draftId, userId, temp) {
    const text = read.fields.get('captions') ?? '';
    // Captions first: a bad captions file refuses the upload before a large clip is kept.
    const captions = text ? keepCaptions(draftId, userId, text) : null;
    if (captions && 'error' in captions) return captions;
    const clip = read.filename && read.bytes ? await keepClip(draftId, userId, temp) : null;
    if (clip && 'error' in clip) return clip;
    const field = (name: string) => read.fields.get(name) ?? '';
    return {
      bytes: clip?.bytes ?? Buffer.byteLength(text),
      answer: { ...(clip ? { ...clip, src: adminVideoSrc(draftId, clip.file) } : {}), ...(captions ? { captions: captions.file } : {}) },
      block: {
        id: `video-${clip?.file.slice(0, 16) ?? 'none'}-${Date.now().toString(36)}`, type: 'clip', ...(clip ? { file: clip.file, seconds: clip.seconds, bytes: clip.bytes, vw: clip.width, vh: clip.height } : {}),
        ...(captions ? { captions: captions.file } : {}), label: field('video_title'), caption: field('video_caption'), credit: field('video_credit'), transcript: field('video_transcript'),
        ...(field('video_top') ? { top: true } : {}),
      },
    };
  },
});
export const GET = routes.GET;
export const HEAD = routes.GET;
export const POST = routes.POST;
