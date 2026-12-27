// Reader polls on the home page (issue #283, migration 093). Only totals are stored: no names, addresses, cookies or
// identifiers. A vote counts only for a poll that a shown part of the SAVED layout asks, with its current wording.
import { createHash } from 'node:crypto';
import { getDb } from './db';
import { tx } from './drafts';
import { audit } from './auth/audit';
import { conferenceDay } from './event-spotlight';
import { loadHomepageLayout, readHomepageLayout } from './homepage-layout-store';
import { invalidateStories } from './public-cache';
import { mayCount } from './poll-limits.ts';
import type { HomePart } from './homepage-parts';

/** A fingerprint of the wording: a changed question or choice starts a new count, and changing back brings the old one. */
export const pollId = (question: string, choices: readonly string[]): string => createHash('sha256').update(JSON.stringify([question, choices])).digest('hex').slice(0, 16);
export const pollClosed = (closes: string | undefined, today = conferenceDay()): boolean => !!closes && today > closes;

export function pollTotals(key: string, part: Pick<HomePart, 'question' | 'choices'>): number[] {
  const choices = part.choices ?? [], out = choices.map(() => 0);
  const rows = getDb().prepare('SELECT choice, votes FROM poll_votes WHERE part_key=? AND poll=?').all(key, pollId(part.question ?? '', choices)) as { choice: number; votes: number }[];
  for (const r of rows) if (r.choice < out.length) out[r.choice] = r.votes;
  return out;
}

/** The poll a reader can see now, or null. */
export function shownPoll(key: string): HomePart | null {
  const part = readHomepageLayout().blocks.find((b) => b.key === key && b.visible)?.part;
  return part?.type === 'poll' && part.question && (part.choices?.length ?? 0) >= 2 ? part : null;
}

/** Any saved poll, a hidden one too: the editor shows its totals. */
export function savedPoll(key: string): HomePart | null {
  const part = loadHomepageLayout().blocks.find((b) => b.key === key)?.part;
  return part?.type === 'poll' && part.question && (part.choices?.length ?? 0) >= 2 ? part : null;
}
/** How many times this poll was set back to zero: a browser that voted before that is asked again. */
export const pollResets = (key: string): number => (getDb().prepare('SELECT resets FROM poll_resets WHERE part_key=?').get(key) as { resets: number } | undefined)?.resets ?? 0;

export type Voted = { result: 'gone' | 'changed' | 'closed' | 'bad' | 'busy' } | { result: 'ok'; part: HomePart; totals: number[]; resets: number };
export function vote(key: string, poll: string, choice: number): Voted {
  return tx((): Voted => {
    const part = shownPoll(key);
    if (!part) return { result: 'gone' };
    if (pollId(part.question!, part.choices!) !== poll) return { result: 'changed' };
    if (pollClosed(part.closes)) return { result: 'closed' };
    if (!Number.isInteger(choice) || choice < 0 || choice >= part.choices!.length) return { result: 'bad' };
    if (!mayCount()) return { result: 'busy' };
    getDb().prepare('INSERT INTO poll_votes(part_key,poll,choice,votes) VALUES(?,?,?,1) ON CONFLICT(part_key,poll,choice) DO UPDATE SET votes = votes + 1').run(key, poll, choice);
    return { result: 'ok', part, totals: pollTotals(key, part), resets: pollResets(key) };
  });
}

/** Sets a poll's totals to zero, for every wording it has had. False when the layout was saved since `expected`. */
export function resetPoll(key: string, expected: number, userId: number, ip: string): boolean {
  const done = tx(() => {
    if (loadHomepageLayout().version !== expected) return false;
    getDb().prepare('DELETE FROM poll_votes WHERE part_key=?').run(key);
    getDb().prepare('INSERT INTO poll_resets(part_key,resets) VALUES(?,1) ON CONFLICT(part_key) DO UPDATE SET resets = resets + 1').run(key);
    audit('poll.reset', { userId, target: `homepage-part:${key}`, detail: {}, ip });
    return true;
  });
  // A closed poll prints its totals in the cached home page.
  if (done) invalidateStories();
  return done;
}
