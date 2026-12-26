// Uploaded recordings on disk (issue #257). DATA_DIR/uploads/audio/<sha256>.<mp3|m4a> holds the cleaned file (never public;
// publishing copies it into the story's media folder). A draft may use a file it uploaded, one it already holds, one in its
// history, or one its story shows: knowing another draft's file name is not enough.
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { getDb } from './db';
import { dataDir } from './db/db-core.mjs';
import { cleanAudio } from './audio-clean.mjs';
import { AUDIO_LIMITS } from './audio-limits';
import { AUDIO_KEY, walkStoryBlocks, type StoryBlock } from './story-blocks';
import type { ErrorCode } from './messages';

const MB = 1024 * 1024;
export const audioDir = () => path.join(dataDir(), 'uploads', 'audio');
export const AUDIO_TYPES: Readonly<Record<string, string>> = { mp3: 'audio/mpeg', m4a: 'audio/mp4' };
export const audioType = (file: string) => AUDIO_TYPES[file.slice(file.lastIndexOf('.') + 1)];

/** The stored file for a key, or null. Never follows a link. */
export function audioFile(file: string): string | null {
  if (!AUDIO_KEY.test(file)) return null;
  const full = path.join(audioDir(), file);
  try { return fs.lstatSync(full).isFile() ? full : null; } catch { return null; }
}

export const tempAudioPath = () => path.join(audioDir(), `.${randomBytes(12).toString('hex')}.tmp`);

export function freeBytes(): number {
  if (process.env.STORY_SYNC_TEST === '1' && process.env.AUDIO_TEST_FREE_BYTES) return Number(process.env.AUDIO_TEST_FREE_BYTES);
  try { fs.mkdirSync(audioDir(), { recursive: true }); const s = fs.statfsSync(audioDir()); return s.bavail * s.bsize; } catch { return Infinity; }
}

/** Why an upload of about `bytes` cannot be taken, or null. Asked before the body is read and again when it is stored. */
export function audioRefusal(userId: number, bytes: number, now = Date.now()): ErrorCode | null {
  const db = getDb();
  const day = (db.prepare('SELECT COALESCE(SUM(bytes), 0) n FROM draft_audio WHERE user_id = ? AND created_at > ?').get(userId, now - 24 * 3600_000) as { n: number }).n;
  if (day + bytes > AUDIO_LIMITS.personDayMB * MB) return 'audio_day_limit';
  const total = (db.prepare('SELECT COALESCE(SUM(bytes), 0) n FROM (SELECT MAX(bytes) bytes FROM draft_audio GROUP BY file)').get() as { n: number }).n;
  if (total + bytes > AUDIO_LIMITS.totalGB * 1024 * MB) return 'audio_total_limit';
  return null;
}

export type StoredAudio = { file: string; bytes: number; seconds: number };
const CLEAN_ERRORS: Record<string, ErrorCode> = { type: 'audio_type', unreadable: 'audio_unreadable', cut: 'audio_cut', codec: 'audio_codec', video: 'audio_video', fragmented: 'audio_fragmented' };

/** Check and clean the file received at `from`, and keep it for the draft. `from` is removed. */
export async function keepAudio(draftId: number, userId: number, from: string): Promise<StoredAudio | { error: ErrorCode }> {
  const cleaned = tempAudioPath();
  try {
    const result = await cleanAudio(from, cleaned);
    if (!result.ok) return { error: CLEAN_ERRORS[result.reason] ?? 'audio_unreadable' };
    const file = `${result.sha256}.${result.ext}`;
    const db = getDb();
    // The limits, the file and its row in one write transaction, so two uploads can't both take the last room.
    db.exec('BEGIN IMMEDIATE');
    try {
      const had = db.prepare('SELECT 1 FROM draft_audio WHERE draft_id = ? AND file = ?').get(draftId, file);
      const refused = had ? null : audioRefusal(userId, result.bytes);
      if (refused) { db.exec('ROLLBACK'); return { error: refused }; }
      const dest = path.join(audioDir(), file);
      if (!audioFile(file)) fs.renameSync(cleaned, dest);
      else { const t = new Date(); fs.utimesSync(dest, t, t); } // a fresh reason to keep it (audio-sweep.ts)
      db.prepare('INSERT INTO draft_audio(draft_id, file, bytes, seconds, user_id, created_at) VALUES(?,?,?,?,?,?) ON CONFLICT(draft_id, file) DO UPDATE SET created_at = excluded.created_at')
        .run(draftId, file, result.bytes, result.seconds, userId, Date.now());
      db.exec('COMMIT');
    } catch (err) { db.exec('ROLLBACK'); throw err; }
    return { file, bytes: result.bytes, seconds: result.seconds };
  } finally {
    fs.rmSync(from, { force: true });
    fs.rmSync(cleaned, { force: true });
  }
}

const KEYS = /[0-9a-f]{64}\.(?:mp3|m4a)/g;
/** Every recording's name anywhere in a text: only for the sweep, where keeping too much is safe. */
export const audioKeysIn = (text: unknown): string[] => (typeof text === 'string' ? text.match(KEYS) ?? [] : []);

/** The recordings audio modules hold. Never the names found in text: anyone may type one, and that must open nothing. */
const held = (blocks: unknown): string[] => (Array.isArray(blocks) ? blocks : []).flatMap((b) =>
  b?.type === 'audio' && typeof b.file === 'string' && AUDIO_KEY.test(b.file) ? [b.file] : b?.type === 'section' && Array.isArray(b.content) ? b.content.flatMap(held) : []);

/** The keys this draft may use. `slug` is the draft's story, when it has one. */
export function allowedAudio(draftId: number, slug: string | null | undefined): Set<string> {
  const db = getDb(), out = new Set<string>();
  for (const r of db.prepare('SELECT file FROM draft_audio WHERE draft_id = ?').all(draftId) as { file: string }[]) out.add(r.file);
  const add = (json: string | undefined, blocks = (v: any): unknown => v) => { try { for (const k of held(blocks(JSON.parse(json || 'null')))) out.add(k); } catch { /* nothing readable, nothing held */ } };
  add((db.prepare('SELECT story_blocks FROM drafts WHERE id = ?').get(draftId) as { story_blocks: string } | undefined)?.story_blocks);
  for (const r of db.prepare('SELECT payload FROM draft_revisions WHERE draft_id = ?').iterate(draftId) as Iterable<{ payload: string }>) if (r.payload.includes('"audio"')) add(r.payload, (v) => v?.fields?.storyBlocks);
  if (slug) add((db.prepare('SELECT story_blocks FROM stories WHERE slug = ?').get(slug) as { story_blocks: string } | undefined)?.story_blocks);
  return out;
}

export function usesAllowedAudio(blocks: StoryBlock[] | undefined, draftId: number, slug: string | null | undefined): boolean {
  const files = walkStoryBlocks(blocks ?? []).flatMap((b) => (b.type === 'audio' && b.file ? [b.file] : []));
  if (!files.length) return true;
  const allowed = allowedAudio(draftId, slug);
  return files.every((f) => allowed.has(f));
}

/** The address a dashboard page plays a draft's recording from (a guarded route, never a public address). */
export const adminAudioSrc = (draftId: number, file: string) => `/api/admin/drafts/${draftId}/audio?file=${file}`;
