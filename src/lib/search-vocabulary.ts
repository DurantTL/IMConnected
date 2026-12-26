// The words that really occur in live, non-draft stories (issue #262), for correcting a typing mistake. Read from the
// search index rows of those stories only, so a draft, an unpublished story or a type that is turned off never suggests a
// word. Kept in memory, built in short slices and rebuilt when stories change; nothing is stored, so there is nothing
// to keep in step. Every suggestion is still checked against a real search of live stories before it is shown.
import type { DatabaseSync } from 'node:sqlite';
import { performance } from 'node:perf_hooks';
import { hiddenKindSql } from './features';
import { cacheGeneration } from './public-cache';
import { fold } from './search';
import { allowedEdits, bitsOver, editDistance, fixable, letterMask, FIXABLE_MAX, FIXABLE_MIN } from './search-words';

export interface Word { folded: string; shown: string; count: number; mask: number }
export interface Vocabulary { key: string; byLength: Word[][] }

/** Distinct words kept. Newest stories are read first, so theirs are the ones that fit. */
export const MAX_WORDS = 80_000;
const SLICE_MS = 8;
/** How long a search waits for a first or renewed list before going on without (or with the older one). */
const WAIT_MS = 2000;

const pause = () => new Promise<void>((resolve) => setImmediate(resolve));

async function build(db: DatabaseSync, key: string): Promise<Vocabulary> {
  const words = new Map<string, Word>();
  const read = db.prepare(
    // The + and CROSS JOIN keep SQLite walking the stories by id, newest first, so each slice reads only its own rows.
    `SELECT s.id, f.title || ' ' || f.dek || ' ' || f.author || ' ' || f.church || ' ' || f.body AS text FROM stories s CROSS JOIN stories_fts f ON f.rowid = s.id
     WHERE s.id < ? AND +s.status = 'live' AND +s.draft = 0${hiddenKindSql('s.')} ORDER BY s.id DESC LIMIT 5`,
  );
  let before = Number.MAX_SAFE_INTEGER;
  let since = performance.now();
  for (;;) {
    const rows = read.all(before) as unknown as { id: number; text: string }[];
    if (!rows.length) break;
    for (const row of rows) {
      before = row.id;
      const inStory = new Set(row.text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
      for (const shown of inStory) {
        const folded = /[^\x00-\x7f]/.test(shown) ? fold(shown) : shown;
        const word = words.get(folded);
        if (word) { word.count++; continue; }
        // Only words that could be offered: a letter or two either side of what is corrected, and no numbers.
        if (words.size < MAX_WORDS && folded.length >= FIXABLE_MIN - 1 && folded.length <= FIXABLE_MAX + 2 && !/\p{N}/u.test(folded)) {
          // Copied: a long word cut out of a story would otherwise keep that whole story's text in memory.
          const own = Buffer.from(shown).toString(), key = folded === shown ? own : folded;
          words.set(key, { folded: key, shown: own, count: 1, mask: letterMask(key) });
        }
      }
      if (performance.now() - since > SLICE_MS) { await pause(); since = performance.now(); }
    }
  }
  const byLength: Word[][] = [];
  let n = 0;
  for (const w of words.values()) {
    (byLength[w.folded.length] ??= []).push(w);
    if (++n % 10_000 === 0) await pause();
  }
  return { key, byLength };
}

let current: Vocabulary | undefined;
let building: Promise<void> | undefined;

/** Changes when stories are published or unpublished here, when another process writes, or when a type is turned off. */
function keyOf(db: DatabaseSync): string {
  const version = (db.prepare('PRAGMA data_version').get() as { data_version: number }).data_version;
  return `${cacheGeneration()}:${version}:${hiddenKindSql()}`;
}

/** The word list, renewed when stories changed. May be undefined or a little old when building takes long. */
export async function vocabulary(db: DatabaseSync): Promise<Vocabulary | undefined> {
  const key = keyOf(db);
  if (current?.key === key) return current;
  building ??= build(db, key)
    .then((v) => { current = v; })
    .catch((err) => console.error('[search] could not list the words:', err instanceof Error ? err.message.slice(0, 200) : 'unknown error'))
    .finally(() => { building = undefined; });
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([building, new Promise<void>((resolve) => { timer = setTimeout(resolve, WAIT_MS); timer.unref?.(); })]);
  clearTimeout(timer);
  return current;
}

/** Does this list have the words of every story as they are now? */
export const isFresh = (db: DatabaseSync, v: Vocabulary): boolean => v.key === keyOf(db);

/** The closest words, best first: fewest wrong letters, then in most stories. `extra` are words listed as meaning the same. */
export async function closest(v: Vocabulary, folded: string, extra: string[], limit = 3): Promise<string[]> {
  if (!fixable(folded)) return [];
  await pause(); // each word starts on a fresh turn of the server
  const max = allowedEdits(folded.length);
  const mask = letterMask(folded);
  const found: { shown: string; distance: number; count: number }[] = [];
  const consider = (w: Word) => {
    if (bitsOver(mask & ~w.mask, max) || bitsOver(w.mask & ~mask, max)) return;
    const distance = editDistance(folded, w.folded, max);
    if (distance === 0 || distance > max) return;
    found.push({ shown: w.shown, distance, count: w.count });
    if (found.length > 200) found.sort(order).splice(20);
  };
  const order = (a: (typeof found)[number], b: (typeof found)[number]) => a.distance - b.distance || b.count - a.count || (a.shown < b.shown ? -1 : 1);
  let since = performance.now(), n = 0;
  for (let length = folded.length - max; length <= folded.length + max; length++) {
    for (const w of v.byLength[length] ?? []) {
      consider(w);
      if (++n % 500 === 0 && performance.now() - since > SLICE_MS) { await pause(); since = performance.now(); }
    }
  }
  for (const word of extra) consider({ folded: word, shown: word, count: 0, mask: letterMask(word) });
  return [...new Set(found.sort(order).map((f) => f.shown))].slice(0, limit);
}
