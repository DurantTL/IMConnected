// A draft's recordings (issue #257); the route's rules are media-upload.ts's.
import { adminAudioSrc, audioStore, audioType, keepAudio } from '../../../../../lib/audio-files';
import { AUDIO_LIMITS } from '../../../../../lib/audio-limits';
import { mediaRoutes } from '../../../../../lib/media-upload';

export const prerender = false;

const routes = mediaRoutes({
  name: 'audio', store: audioStore, limits: AUDIO_LIMITS, type: audioType,
  async keep(read, draftId, userId, temp) {
    const stored = await keepAudio(draftId, userId, temp);
    if ('error' in stored) return stored;
    const field = (name: string) => read.fields.get(name) ?? '';
    return {
      bytes: stored.bytes, answer: { ...stored, src: adminAudioSrc(draftId, stored.file) },
      block: {
        id: `audio-${stored.file.slice(0, 16)}-${Date.now().toString(36)}`, type: 'audio', file: stored.file, seconds: stored.seconds, bytes: stored.bytes,
        label: field('audio_title'), caption: field('audio_caption'), transcript: field('audio_transcript'), url: '', ...(field('audio_top') ? { top: true } : {}),
      },
    };
  },
});
export const GET = routes.GET;
export const HEAD = routes.GET;
export const POST = routes.POST;
