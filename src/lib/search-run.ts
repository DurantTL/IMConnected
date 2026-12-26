// Run a search for the endpoint (epic #25, step 3; step 4 removed the in-memory fallback). Server-side only.
//
// Search is the FTS5 index over the stories table, restricted to live, non-draft stories (the set public-stories.ts
// shows). The index row is written in the same transaction as the story, so a published story is findable on the very
// next request and an unpublished one is gone at once. If the index can't be read the error propagates (the endpoint
// answers ok: false) rather than searching anything else.
import { getDb } from './db';
import type { DatabaseSync } from 'node:sqlite';
import { ready } from './public-stories';
import { anyStory, forgetOldText, indexIsComplete, reindexStale, searchIndex, storyHit } from './search-index';
import { fold, matchRules, MAX_RESULTS, type SearchHit } from './search';
import { searchPages, type PageHit } from './page-search';
import { searchSettings } from './search-store';
import { closest, isFresh, vocabulary } from './search-vocabulary';
import { expandedQuery, highlightWords, phraseKey, segments, wordsIn, type SearchSettings } from './search-words';

export interface SearchOutcome {
  hits: SearchHit[];
  pages: PageHit[];
  /** A typing mistake was forgiven: what was typed and what was searched instead. Only with results to show for it. */
  corrected?: { from: string; to: string };
  /** Nothing was found, but whether it was a typing mistake was not looked into: never kept as a search that found nothing. */
  unsure?: true;
  settings: SearchSettings;
  source: 'index';
}

const logErr = (what: string, err: unknown) => console.error(`[search] ${what}:`, err instanceof Error ? err.message.slice(0, 200) : 'unknown error');

// A request never repairs the index in a way that can wait: at most once a minute, a few rows, and never waiting on a lock.
// The adoption pass (story-adopt.ts) fills the whole index; this only catches rows written some other way (the import script).
const testMs = process.env.STORY_SYNC_TEST === '1' && process.env.SEARCH_REPAIR_TEST_MS !== undefined ? Number(process.env.SEARCH_REPAIR_TEST_MS) : NaN; // test hook
const REPAIR_EVERY_MS = Number.isFinite(testMs) ? testMs : 60_000;
let lastRepair = 0;
function repairWithoutWaiting(db: DatabaseSync): number {
  try {
    db.exec('PRAGMA busy_timeout = 0');
    return reindexStale(db);
  } catch (err) {
    logErr('could not refresh the index', err);
    return 0;
  } finally {
    try { db.exec('PRAGMA busy_timeout = 5000'); } catch { /* the connection is gone */ }
  }
}

function repairSoon(db: DatabaseSync): void {
  const now = Date.now();
  if (now - lastRepair < REPAIR_EVERY_MS) return;
  lastRepair = now;
  repairWithoutWaiting(db);
}

let initialIndexReady = false;
let initialBuild: Promise<void> | undefined;
let initialRetry: ReturnType<typeof setTimeout> | undefined;
const INITIAL_RETRY_MS = Math.max(100, Math.min(REPAIR_EVERY_MS, 1000));
const yieldToLoop = () => new Promise<void>((resolve) => setImmediate(resolve));

/**
 * Migration 013 can leave a populated database with an empty index. Never expose a successful partial search while
 * it is first being filled. Recheck on every process start, including after an interrupted or failed initial build.
 * Once complete, transactional story writes keep it current; later out-of-band changes use the normal bounded repair.
 */
function buildInitialIndex(db: DatabaseSync): void {
  if (initialBuild || initialIndexReady) return;
  initialBuild = (async () => {
    await yieldToLoop(); // return unavailable promptly; never fill the table in a request
    try {
      forgetOldText(db); // a busy database throws: tried again with the rest
      for (let batch = 0; batch < 1000; batch++) {
        const repaired = repairWithoutWaiting(db);
        if (indexIsComplete(db)) { initialIndexReady = true; break; }
        if (repaired === 0) break; // a writer or failed row is pending, never completion
        await yieldToLoop();
      }
    } catch (err) {
      logErr('could not build the initial index', err);
    } finally {
      initialBuild = undefined;
      if (!initialIndexReady && !initialRetry) {
        initialRetry = setTimeout(() => {
          initialRetry = undefined;
          buildInitialIndex(db);
        }, INITIAL_RETRY_MS);
        initialRetry.unref();
      }
    }
  })();
}

function requireInitialIndex(db: DatabaseSync): void {
  if (initialIndexReady) return;
  let current = true;
  try { forgetOldText(db); } catch (err) { current = false; logErr('could not renew the index', err); }
  if (current && indexIsComplete(db)) {
    initialIndexReady = true;
    if (initialRetry) clearTimeout(initialRetry);
    initialRetry = undefined;
    return;
  }
  if (!initialBuild && !initialRetry) buildInitialIndex(db);
  throw new Error('Search index is not ready.');
}

/**
 * One search: exact matches first, then what means the same, with the chosen first result on top. Pages come only when no
 * section is chosen: they have none. With nothing saved the stories and their order are the exact search's.
 */
function searchFor(db: DatabaseSync, terms: string[], section: string | undefined, settings: SearchSettings): { hits: SearchHit[]; pages: PageHit[] } {
  const parts = segments(terms, settings.synonyms);
  const words = highlightWords(terms, parts);
  let hits = searchIndex(db, terms, section, undefined, words);
  const wider = expandedQuery(terms, parts);
  if (wider && hits.length < MAX_RESULTS) hits.push(...searchIndex(db, terms, section, wider, words, MAX_RESULTS - hits.length, hits.map((h) => h.slug)));
  const typed = terms.map(fold).join(' ');
  const pin = settings.pins.find((p) => phraseKey(p.words) === typed);
  // Shown first while it is on the site (and in the chosen section); otherwise nothing is said about it.
  const first = pin && (hits.find((h) => h.slug === pin.slug) ?? storyHit(db, pin.slug, words, section));
  if (first) hits = [first, ...hits.filter((h) => h.slug !== first.slug)].slice(0, MAX_RESULTS);
  return { hits, pages: section ? [] : searchPages(terms, parts) };
}

/** Searches being corrected at once; more than this get the plain answer, so a flood can't pile up work. */
let correcting = 0;
const MAX_CORRECTING = 4;
const MAX_WRONG_WORDS = 4;
/** Not looked into (too many at once, or no word list yet): the search may well have been a typing mistake. */
const UNTRIED = 'untried';

/**
 * For a search that found nothing: put the closest story word in place of each word no story has, and search again. When
 * that finds nothing, the next closest is tried for one word at a time (at most nine searches).
 */
async function forgive(db: DatabaseSync, terms: string[], section: string | undefined, settings: SearchSettings) {
  if (correcting >= MAX_CORRECTING) return UNTRIED;
  correcting++;
  try {
    await yieldToLoop(); // the plain search above was one turn; the rest starts on the next
    const rules = matchRules(terms);
    const listed = [...new Set(settings.synonyms.flat().flatMap(wordsIn).map(fold))];
    // Which words no story has, asked of the index itself. A word listed as meaning something is not a mistake.
    const wrong = rules.map((r, i) => ({ ...r, i })).filter((r) => !listed.includes(r.t) && !anyStory(db, `"${terms[r.i]}"${r.prefix ? '*' : ''}`));
    if (!wrong.length || wrong.length > MAX_WRONG_WORDS) return undefined;
    const v = await vocabulary(db);
    if (!v) return UNTRIED;
    // An older list (stories changed a moment ago) may lack the very word that was meant.
    const nothing = isFresh(db, v) ? undefined : UNTRIED;
    const choices: string[][] = [];
    for (const w of wrong) {
      const near = await closest(v, w.t, listed);
      if (!near.length) return nothing;
      choices.push(near);
    }
    const best = choices.map((c) => c[0]);
    const tries = [best, ...choices.flatMap((c, i) => c.slice(1).map((other) => best.map((b, j) => (j === i ? other : b))))];
    for (const attempt of tries) {
      await yieldToLoop(); // each try is one short turn of the server
      const fixed = [...terms];
      wrong.forEach((w, i) => { fixed[w.i] = attempt[i]; });
      const found = searchFor(db, fixed, section, settings);
      if (found.hits.length || found.pages.length) return { ...found, to: fixed.join(' ') };
    }
    return nothing;
  } finally {
    correcting--;
  }
}

export async function runSearch(terms: string[], section?: string, exact = false): Promise<SearchOutcome> {
  await ready(); // only waits on a brand new, still empty database
  const db = getDb();
  requireInitialIndex(db);
  repairSoon(db);
  const settings = searchSettings();
  const found = searchFor(db, terms, section, settings);
  if (!found.hits.length && !found.pages.length && !exact && settings.typo) {
    let fixed: Awaited<ReturnType<typeof forgive>>;
    // Forgiving is extra: if it goes wrong the visitor still gets the plain answer.
    try { fixed = await forgive(db, terms, section, settings); } catch (err) { fixed = UNTRIED; logErr('could not correct a search', err); }
    if (fixed === UNTRIED) return { ...found, unsure: true, settings, source: 'index' };
    if (fixed) return { hits: fixed.hits, pages: fixed.pages, corrected: { from: terms.join(' '), to: fixed.to }, settings, source: 'index' };
  }
  return { ...found, settings, source: 'index' };
}
