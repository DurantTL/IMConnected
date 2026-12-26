// A captions file (VTT or SRT) rewritten as plain WebVTT (issue #258): timed lines of plain text and nothing else. Cue
// settings, styles, notes, regions and tags are left out; "&", "<" and ">" are escaped, so no line can open a tag or look
// like a time. Pure; every step is linear in a file that is already bounded.
import { VIDEO_LIMITS } from './video-limits.ts';

const TIME = /^\s*(?:(\d{1,2}):)?([0-5]\d):([0-5]\d)[.,](\d{3})\s+-->\s+(?:(\d{1,2}):)?([0-5]\d):([0-5]\d)[.,](\d{3})(?:\s[^\n]{0,200})?\s*$/;
const ENTITIES: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&nbsp;': ' ', '&quot;': '"', '&#39;': "'" };
const stamp = (ms: number) => `${String(Math.floor(ms / 3600_000)).padStart(2, '0')}:${String(Math.floor(ms / 60_000) % 60).padStart(2, '0')}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}.${String(ms % 1000).padStart(3, '0')}`;

/** The words of a captions file. Older subtitle programs save Windows or UTF-16 text; read as UTF-8, accents would be lost. */
export function captionsText(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return new TextDecoder('windows-1252').decode(bytes); }
}

/** The clean file, or null when it is not captions this site can use (too big, too many, or no timed line at all). */
export function cleanCaptions(text: string): string | null {
  if (text.length > VIDEO_LIMITS.captionsKB * 1024) return null;
  const lines = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '').split('\n');
  const cues: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].includes('-->')) continue;
    const m = TIME.exec(lines[i]);
    if (!m) return null;
    const at = (o: number) => Number(m[o] ?? 0) * 3600_000 + Number(m[o + 1]) * 60_000 + Number(m[o + 2]) * 1000 + Number(m[o + 3]);
    const start = at(1), end = at(5);
    const words: string[] = [];
    while (i + 1 < lines.length && lines[i + 1].trim() && !lines[i + 1].includes('-->')) {
      const line = lines[++i].replace(/<[^<>]*>|\{\\[^{}]*\}/g, '').replace(/&(?:amp|lt|gt|nbsp|quot|#39);/g, (e) => ENTITIES[e]).trim();
      if (line) words.push(line.replace(/[&<>]/g, (c) => (c === '&' ? '&amp;' : c === '<' ? '&lt;' : '&gt;')));
    }
    const body = words.join('\n');
    if (!body) continue;
    if (end <= start || body.length > 4 * VIDEO_LIMITS.cueText || body.replace(/&(?:amp|lt|gt);/g, '_').length > VIDEO_LIMITS.cueText) return null;
    if (cues.push(`${stamp(start)} --> ${stamp(end)}\n${body}`) > VIDEO_LIMITS.captionCues) return null;
  }
  return cues.length ? `WEBVTT\n\n${cues.join('\n\n')}\n` : null;
}
