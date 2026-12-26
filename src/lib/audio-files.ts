// Uploaded recordings (issue #257): DATA_DIR/uploads/audio/<sha256>.<mp3|m4a>. The rules are upload-store.ts's.
import fs from 'node:fs';
import { cleanAudio } from './audio-clean.mjs';
import { AUDIO_LIMITS } from './audio-limits';
import { AUDIO_KEY, type StoryBlock } from './story-blocks';
import { uploadStore } from './upload-store';
import type { ErrorCode } from './messages';

export const audioStore = uploadStore({
  folder: 'audio', table: 'draft_audio', key: AUDIO_KEY, module: 'audio', held: (b) => [b.file],
  limits: AUDIO_LIMITS, errors: { day: 'audio_day_limit', total: 'audio_total_limit' }, freeEnv: 'AUDIO_TEST_FREE_BYTES', log: 'audio',
});
export const audioDir = audioStore.dir;
export const AUDIO_TYPES: Readonly<Record<string, string>> = { mp3: 'audio/mpeg', m4a: 'audio/mp4' };
export const audioType = (file: string) => AUDIO_TYPES[file.slice(file.lastIndexOf('.') + 1)];
export const audioFile = audioStore.file;

export type StoredAudio = { file: string; bytes: number; seconds: number };
const CLEAN_ERRORS: Record<string, ErrorCode> = { type: 'audio_type', unreadable: 'audio_unreadable', cut: 'audio_cut', codec: 'audio_codec', video: 'audio_video', fragmented: 'audio_fragmented' };

/** Check and clean the file received at `from`, and keep it for the draft. `from` is removed. */
export async function keepAudio(draftId: number, userId: number, from: string): Promise<StoredAudio | { error: ErrorCode }> {
  const cleaned = audioStore.temp();
  try {
    const result = await cleanAudio(from, cleaned);
    if (!result.ok) return { error: CLEAN_ERRORS[result.reason] ?? 'audio_unreadable' };
    const file = `${result.sha256}.${result.ext}`;
    const refused = audioStore.add(draftId, userId, cleaned, file, result.bytes, { seconds: result.seconds });
    return refused ?? { file, bytes: result.bytes, seconds: result.seconds };
  } finally {
    fs.rmSync(from, { force: true });
    fs.rmSync(cleaned, { force: true });
  }
}

export const usesAllowedAudio = (blocks: StoryBlock[] | undefined, draftId: number, slug: string | null | undefined) => audioStore.usesAllowed(blocks, draftId, slug);
export const sweepAudio = audioStore.sweep;

/** The address a dashboard page plays a draft's recording from (a guarded route, never a public address). */
export const adminAudioSrc = (draftId: number, file: string) => `/api/admin/drafts/${draftId}/audio?file=${file}`;
