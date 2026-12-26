// Uploaded clips and their captions (issue #258): DATA_DIR/uploads/video/<sha256>.<mp4|vtt>. The rules are upload-store.ts's.
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { cleanVideo } from './video-clean.mjs';
import { cleanCaptions } from './captions';
import { VIDEO_LIMITS } from './video-limits';
import { CAPTIONS_KEY, VIDEO_KEY, type StoryBlock } from './story-blocks';
import { uploadStore } from './upload-store';
import type { ErrorCode } from './messages';

export const videoStore = uploadStore({
  folder: 'video', table: 'draft_video', key: /^[0-9a-f]{64}\.(?:mp4|vtt)$/, module: 'clip',
  held: (b) => [VIDEO_KEY.test(String(b.file)) ? b.file : undefined, CAPTIONS_KEY.test(String(b.captions)) ? b.captions : undefined],
  limits: VIDEO_LIMITS, errors: { day: 'video_day_limit', total: 'video_total_limit' }, freeEnv: 'VIDEO_TEST_FREE_BYTES', log: 'video',
});
export const VIDEO_TYPES: Readonly<Record<string, string>> = { mp4: 'video/mp4', vtt: 'text/vtt; charset=utf-8' };
export const videoType = (file: string) => VIDEO_TYPES[file.slice(file.lastIndexOf('.') + 1)];

export type StoredClip = { file: string; bytes: number; seconds: number; width: number; height: number };
const CLEAN_ERRORS: Record<string, ErrorCode> = { type: 'video_type', unreadable: 'video_unreadable', cut: 'video_cut', mov: 'video_mov', hevc: 'video_hevc', codec: 'video_codec', sound: 'video_sound', novideo: 'video_novideo', fragmented: 'video_fragmented' };

/** Check and clean the file received at `from`, and keep it for the draft. `from` is removed. */
export async function keepClip(draftId: number, userId: number, from: string): Promise<StoredClip | { error: ErrorCode }> {
  const cleaned = videoStore.temp();
  try {
    const result = await cleanVideo(from, cleaned);
    if (!result.ok) return { error: CLEAN_ERRORS[result.reason] ?? 'video_unreadable' };
    const file = `${result.sha256}.mp4`;
    const stored = { file, bytes: result.bytes, seconds: result.seconds, width: result.width, height: result.height };
    return videoStore.add(draftId, userId, cleaned, file, result.bytes, { seconds: result.seconds, width: result.width, height: result.height }) ?? stored;
  } finally {
    fs.rmSync(from, { force: true });
    fs.rmSync(cleaned, { force: true });
  }
}

/** Rewrite a captions file as plain WebVTT and keep it for the draft. */
export function keepCaptions(draftId: number, userId: number, text: string): { file: string } | { error: ErrorCode } {
  const clean = cleanCaptions(text);
  if (!clean) return { error: 'video_captions' };
  const bytes = Buffer.from(clean);
  const file = `${createHash('sha256').update(bytes).digest('hex')}.vtt`;
  const temp = videoStore.temp();
  fs.mkdirSync(videoStore.dir(), { recursive: true });
  try {
    fs.writeFileSync(temp, bytes, { flag: 'wx', mode: 0o600 });
    return videoStore.add(draftId, userId, temp, file, bytes.length) ?? { file };
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

export const usesAllowedVideo = (blocks: StoryBlock[] | undefined, draftId: number, slug: string | null | undefined) => videoStore.usesAllowed(blocks, draftId, slug);

export const adminVideoSrc = (draftId: number, file: string) => `/api/admin/drafts/${draftId}/video?file=${file}`;
