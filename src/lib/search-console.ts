// Google Search Console (issue #281): the only reader and writer of `searchconsole_settings` and `searchconsole_reports`,
// and the one place Google is asked for figures. Read only at Google. It is asked only when a person opens the screen or
// presses "Get the latest", one request at a time, and the last answer is kept for some hours. Nothing is asked for a
// public page. Reading takes a while, so it is done in the background: no screen waits for it (begin, asking). Search
// words are never logged or audited.
import { createHash, randomBytes } from 'node:crypto';
import { getDb } from './db';
import { audit } from './auth/audit';
import { tx } from './drafts';
import { siteUrl } from './draft-http';
import { featureOn } from './features';
import { answerText, withDeadline } from './db/deadline.mjs';
import { dropHidden } from './service-secrets';
import { markScrub } from './db-scrub';
import { ENDED, refreshToken, revokeSc, SC_SERVICE, SC_TIMEOUT_MS, scAccessToken, scAddress, scConnected, ScProblem } from './search-console-auth';
import {
  figuresInSteps, googleDay, propertyCovers, siteFilter, spans, tidyProperty, type Answers, type ApiRow, type Cover, type Figures,
  type ScPeriod, type Span,
} from './search-console-rules';
import { addDays } from './audience-rules';

/** How long an answer is used before Google is asked again. */
export const KEEP_MS = 6 * 60 * 60_000;
/** After a failure nothing is asked again by itself for this long, and "Get the latest" waits a minute. */
const RETRY_MS = 5 * 60_000;
// Shortened only in tests.
const PRESS_MS = (process.env.STORY_SYNC_TEST === '1' && Number(process.env.SEARCH_CONSOLE_PRESS_MS)) || 60_000;
const STORED_MAX = 300 * 1024;
/**
 * Google sorts rows by clicks and cuts them there, and the words worth working on have few clicks: so all of them are read,
 * up to what Google gives for one question. A few thousand at a time, because reading an answer holds the server up.
 */
const ROWS_MAX = 25_000;
const ROWS_AT_ONCE = 5_000;
const ANSWER_MAX = 6 * 1024 * 1024;
/** No new request of a reading starts after this long. Nobody waits for it. */
const OVERALL_MS = 90_000;
/** The longest a page waits for Google itself (the list of properties), the renewal of the sign-in included. */
export const PAGE_WAIT_MS = 14_000;
/** Figures not read again for this long are removed by the daily cleanup. */
const FORGET_MS = 30 * 86_400_000;

export interface ScState {
  property: string; version: number;
  /** Goes up whenever the Google sign-in or the property changes: kept figures belong to one. */
  generation: number;
  /** Google ended the sign-in. */
  ended: boolean;
  waitUntil: number;
  /** What went wrong last: '' or a ScProblem kind, and the words for people. */
  problemKind: string;
  problem: string;
  askedAt: number;
}
export function scState(): ScState {
  const r = getDb().prepare('SELECT * FROM searchconsole_settings WHERE id = 1').get() as Record<string, string | number> | undefined;
  return r
    ? { property: String(r.property), version: Number(r.version), generation: Number(r.generation), ended: r.ended === 1, waitUntil: Number(r.wait_until), problemKind: String(r.problem_kind), problem: String(r.problem), askedAt: Number(r.asked_at) }
    : { property: '', version: 0, generation: 0, ended: false, waitUntil: 0, problemKind: '', problem: '', askedAt: 0 };
}
function write(over: Partial<ScState>, userId?: number): void {
  const s = { ...scState(), ...over };
  getDb().prepare(`INSERT INTO searchconsole_settings (id, property, version, generation, ended, wait_until, problem_kind, problem, asked_at, updated_by, updated_at) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (id) DO UPDATE SET property = excluded.property, version = excluded.version, generation = excluded.generation, ended = excluded.ended, wait_until = excluded.wait_until,
      problem_kind = excluded.problem_kind, problem = excluded.problem, asked_at = excluded.asked_at, updated_by = COALESCE(excluded.updated_by, searchconsole_settings.updated_by), updated_at = excluded.updated_at`)
    .run(s.property, s.version, s.generation, s.ended ? 1 : 0, s.waitUntil, s.problemKind, s.problem, s.askedAt, userId ?? null, Date.now());
}

const FRESH = { ended: false, waitUntil: 0, problemKind: '', problem: '', askedAt: 0 };

/**
 * The Google sign-in changed (a new one, or it is gone): the kept figures go. A new sign-in keeps the chosen property
 * (it is checked at the first request), anything else forgets it. Call it in the transaction that changes the tokens.
 */
export function signInChanged(kind: 'new' | 'gone', userId: number): void {
  const s = scState();
  getDb().exec('DELETE FROM searchconsole_reports');
  write({ ...FRESH, generation: s.generation + 1, version: s.version + 1, ...(kind === 'gone' ? { property: '' } : {}) }, userId);
  if (kind === 'gone') markScrub('audience_scrub_pending');
}

/** Write only while the sign-in and property are still the ones that were asked with: a person may have changed them meanwhile. */
function writeFor(generation: number, over: Partial<ScState>): void {
  tx(() => { if (scState().generation === generation) write(over); });
}
/** Google said this sign-in is finished. */
const noteEnded = (generation: number): void => writeFor(generation, { ended: true, problemKind: 'ended', problem: ENDED });

/** The kept figures, for "Delete all visitor numbers". Call it in that transaction. What is being read now is not kept either. */
export function forgetFigures(): void {
  getDb().exec('DELETE FROM searchconsole_reports');
  const s = scState();
  if (s.version) write({ generation: s.generation + 1 });
}
/** The daily cleanup, with the feature on or off: words nobody looked at for a month. */
export const pruneFigures = (now = Date.now()): number => Number(getDb().prepare('DELETE FROM searchconsole_reports WHERE fetched_at < ?').run(now - FORGET_MS).changes);
const anyKept = (): boolean => !!getDb().prepare('SELECT 1 FROM searchconsole_reports').get();

/** Is there anything of Google's here to remove: a sign-in, a property or kept figures? */
export const canDisconnect = (): boolean => scConnected() || !!scState().property || anyKept();

/**
 * Disconnect: everything is removed here first, in one step, and then Google is asked to end the sign-in. A sign-in that is
 * finishing meanwhile finds the connection changed and is refused as a whole. `revoked` is null when there was none to end.
 */
export async function disconnect(userId: number, ip: string): Promise<{ revoked: boolean | null }> {
  const token = refreshToken();
  dropHidden(SC_SERVICE, userId, () => {
    signInChanged('gone', userId);
    audit('service.remove', { userId, target: `service:${SC_SERVICE}`, detail: { service: SC_SERVICE, fields: ['sign-in'] }, ip });
  });
  return { revoked: token ? await revokeSc(token) : null };
}

// ---------- asking Google ----------

const apiBase = () => scAddress('SEARCH_CONSOLE_API_URL', 'https://www.googleapis.com');
const QUOTA = /^(?:dailyLimitExceeded|quotaExceeded|rateLimitExceeded|userRateLimitExceeded|concurrentLimitExceeded)/;

/** One request, for the connection as it was at `generation`. A token Google refuses is renewed once. */
async function ask(generation: number, method: 'GET' | 'POST', path: string, body?: unknown): Promise<any> {
  try {
    return await request(method, path, body);
  } catch (err) {
    if (err instanceof ScProblem && err.kind === 'ended') noteEnded(generation);
    throw err;
  }
}
async function request(method: 'GET' | 'POST', path: string, body?: unknown): Promise<any> {
  const base = apiBase();
  if (!base) throw new ScProblem('setup', 'The address for Google is not usable.');
  let token = await scAccessToken();
  for (let again = false; ; again = true) {
    let status = 0, text: string | null = '', retryAfter = '';
    try {
      await withDeadline(SC_TIMEOUT_MS, async (signal) => {
        const res = await fetch(base + path, {
          method, signal, redirect: 'manual',
          headers: { Accept: 'application/json', Authorization: `Bearer ${token}`, 'User-Agent': 'IMConnected', ...(body ? { 'Content-Type': 'application/json' } : {}) },
          body: body ? JSON.stringify(body) : undefined,
        });
        status = res.status;
        retryAfter = res.headers.get('retry-after') ?? '';
        text = await answerText(res, signal, ANSWER_MAX);
      });
    } catch {
      throw new ScProblem('failed', 'Google did not answer in time.');
    }
    if (status === 401) {
      if (again) throw new ScProblem('ended', ENDED);
      token = await scAccessToken(token);
      continue;
    }
    let o: any = null;
    try { o = text === null ? null : JSON.parse(text || '{}'); } catch { /* said below */ }
    if (status >= 200 && status < 300 && o && typeof o === 'object') return o;
    const reason = String(o?.error?.errors?.[0]?.reason ?? '');
    if (status === 429 || (status === 403 && QUOTA.test(reason))) {
      const seconds = Number(retryAfter);
      // Google's limits page says to wait 15 minutes.
      throw new ScProblem('busy', 'Google asked us to wait before asking again.', Math.max(15 * 60_000, Number.isFinite(seconds) ? Math.min(seconds, 86_400) * 1000 : 0));
    }
    if (status === 403 && reason === 'accessNotConfigured') throw new ScProblem('setup', 'The Search Console API is not turned on in the Google project.');
    if (status === 403 || status === 404) throw new ScProblem('forbidden', 'This Google account can’t see that property. Choose it again, or ask for access in Search Console.');
    throw new ScProblem('failed', 'Google could not give the figures just now.');
  }
}

export interface Property { url: string; cover: Cover }
/** The properties this Google account has, the ones that cover this site first. A page waits for it, so it ends at `until`. */
export async function listProperties(until: number): Promise<Property[]> {
  const o = await withDeadline(Math.max(1, until - Date.now()), () => ask(scState().generation, 'GET', '/webmasters/v3/sites')).catch((err) => {
    throw err instanceof ScProblem ? err : new ScProblem('failed', 'Google did not answer in time.');
  });
  const out: Property[] = [];
  for (const e of Array.isArray(o.siteEntry) ? o.siteEntry.slice(0, 500) : []) {
    const url = tidyProperty(e?.siteUrl);
    if (url) out.push({ url, cover: propertyCovers(url, siteUrl(), String(e.permissionLevel ?? '')) });
  }
  return out.sort((a, b) => Number(b.cover === 'ok') - Number(a.cover === 'ok') || a.url.localeCompare(b.url));
}

export type Chosen = { ok: true } | { ok: false; status: number; error: string };
/** Keep a property: only one Google lists for this account and that covers this site's own address. */
export async function chooseProperty(url: string, expected: number, userId: number, ip: string, until: number): Promise<Chosen> {
  const { version, generation } = scState();
  if (version !== expected) return { ok: false, status: 409, error: 'Someone else changed the connection. Choose again.' };
  let found: Property | undefined;
  try {
    found = (await listProperties(until)).find((p) => p.url === url);
  } catch (err) {
    return { ok: false, status: 502, error: err instanceof ScProblem ? err.message : 'Google could not be asked.' };
  }
  if (!found) return { ok: false, status: 400, error: 'Choose a property from the list.' };
  if (found.cover !== 'ok') return { ok: false, status: 400, error: 'That property does not cover this website’s address, so it can’t be used.' };
  return tx((): Chosen => {
    const s = scState();
    if (s.version !== expected || s.generation !== generation) return { ok: false, status: 409, error: 'Someone else changed the connection. Choose again.' };
    getDb().exec('DELETE FROM searchconsole_reports');
    write({ ...FRESH, property: url, version: s.version + 1, generation: s.generation + 1 }, userId);
    audit('searchconsole.property', { userId, target: `service:${SC_SERVICE}`, detail: { fields: ['property'] }, ip });
    return { ok: true };
  });
}

type Ask = (span: Span, extra?: { dimensions: string[]; rowLimit?: number; startRow?: number }) => Promise<ApiRow[]>;

/** Run work that comes in steps without holding the server up: others get their turn every few milliseconds. */
async function gently<T>(steps: Generator<void, T>): Promise<T> {
  for (let since = performance.now(); ;) {
    const step = steps.next();
    if (step.done) return step.value;
    if (performance.now() - since > 15) { await new Promise((next) => setImmediate(next)); since = performance.now(); }
  }
}

/**
 * Rows a few thousand at a time, until there are no more or `most` is reached. Google orders rows with equal clicks as it
 * likes, so between two requests one can move and come again: each is taken once. Another was then never seen, which
 * counts as cut.
 */
async function rowsOf(get: Ask, span: Span, dimensions: string[], most = ROWS_AT_ONCE): Promise<{ rows: ApiRow[]; cut: boolean }> {
  const rows: ApiRow[] = [], seen = new Set<string>();
  for (let read = 0; ;) {
    const some = await get(span, { dimensions, rowLimit: ROWS_AT_ONCE, startRow: read });
    read += some.length;
    for (const r of some) { const k = JSON.stringify(r.keys); if (!seen.has(k)) { seen.add(k); rows.push(r); } }
    if (some.length < ROWS_AT_ONCE) return { rows, cut: rows.length < read };
    if (read >= most) return { rows, cut: true };
  }
}

async function collect(property: string, generation: number, period: ScPeriod): Promise<Figures> {
  const site = siteUrl(), filter = siteFilter(property, site), today = googleDay();
  const until = Date.now() + OVERALL_MS;
  // One after another: never more than one request at Google at a time.
  const get: Ask = async (span, extra) => {
    if (Date.now() > until) throw new ScProblem('failed', 'Google did not answer in time.');
    if (!featureOn('visitors')) throw new ScProblem('failed', 'Visitor numbers were turned off.');
    // Disconnected or changed by a person: the next request would be for something else.
    if (scState().generation !== generation) throw new ScProblem('failed', 'The connection was changed just now.');
    const o = await ask(generation, 'POST', `/webmasters/v3/sites/${encodeURIComponent(property)}/searchAnalytics/query`, {
      startDate: span.from, endDate: span.to, type: 'web', dataState: 'final', ...extra,
      ...(filter ? { dimensionFilterGroups: [{ groupType: 'and', filters: [{ dimension: 'page', operator: 'contains', expression: filter }] }] } : {}),
    });
    return Array.isArray(o.rows) ? o.rows.filter((r: unknown) => !!r && typeof r === 'object') : [];
  };
  // The last day Google has finished figures for: it is usually 2 to 3 days ago.
  const days = await get({ from: addDays(today, -14), to: today }, { dimensions: ['date'] });
  const to = days.map((r) => String((Array.isArray(r.keys) && r.keys[0]) || '')).filter((d) => /^\d{4}-\d\d-\d\d$/.test(d) && d <= today && !Number.isNaN(Date.parse(d))).sort().at(-1) ?? addDays(today, -3);
  const { now, before } = spans(period, to);
  const total = await get(now), totalBefore = before && await get(before);
  const words = await rowsOf(get, now, ['query'], ROWS_MAX);
  // Only what the screen shows is compared: the most used words and pages.
  const wordsBefore = before && (await rowsOf(get, before, ['query'])).rows;
  const pages = (await rowsOf(get, now, ['page'])).rows, pagesBefore = before && (await rowsOf(get, before, ['page'])).rows;
  const pairs = await rowsOf(get, now, ['query', 'page'], ROWS_MAX);
  const a: Answers = { total, totalBefore, words: words.rows, wordsBefore, pages, pagesBefore, pairs: pairs.rows, wordsCut: words.cut, pairsCut: pairs.cut };
  return gently(figuresInSteps(period, to, a, site));
}

export interface Kept { figures: Figures; fetchedAt: number }
export function keptFigures(period: ScPeriod): Kept | null {
  const r = getDb().prepare('SELECT data, fetched_at FROM searchconsole_reports WHERE period = ? AND generation = ?').get(period, scState().generation) as { data: string; fetched_at: number } | undefined;
  if (!r) return null;
  try {
    const figures = JSON.parse(r.data) as Figures;
    return Array.isArray(figures.words) && Array.isArray(figures.pages) && Array.isArray(figures.close) ? { figures, fetchedAt: r.fetched_at } : null;
  } catch {
    return null;
  }
}

function keep(figures: Figures, generation: number): void {
  let data = JSON.stringify(figures);
  // A size limit on what is kept: the least used lines go first.
  while (data.length > STORED_MAX && figures.words.length + figures.pages.length > 20) {
    figures.words.length = Math.ceil(figures.words.length * 0.8);
    figures.pages.length = Math.ceil(figures.pages.length * 0.8);
    data = JSON.stringify(figures);
  }
  tx(() => {
    if (scState().generation !== generation) return; // Disconnected or changed while Google was answering.
    getDb().prepare('INSERT INTO searchconsole_reports (period, generation, data, fetched_at) VALUES (?, ?, ?, ?) ON CONFLICT (period) DO UPDATE SET generation = excluded.generation, data = excluded.data, fetched_at = excluded.fetched_at')
      .run(figures.period, generation, data, Date.now());
  });
}

const CLAIM = 'searchconsole_asking';
/** The process that reads says so every two seconds, so an older claim belongs to one that stopped. */
const CLAIM_MS = 10_000;
const BEAT_MS = 2_000;
let line: Promise<unknown> = Promise.resolve();
/** The periods being read or waiting for their turn in this process. */
const jobs = new Map<ScPeriod, Promise<void>>();

/** May Google be asked for this period now? */
export function due(period: ScPeriod, pressed = false): boolean {
  const s = scState(), now = Date.now();
  if (!s.property || s.ended || !scConnected()) return false;
  // "Get the latest" is not heard twice in a minute, and still waits out what Google asked for.
  if (pressed) return now - s.askedAt >= PRESS_MS && !(s.problemKind === 'busy' && now < s.waitUntil);
  const kept = keptFigures(period);
  return !(kept && now - kept.fetchedAt < KEEP_MS) && now >= s.waitUntil;
}

async function read(period: ScPeriod, pressed: boolean): Promise<void> {
  // Asked again when its turn comes: another reading may have failed meanwhile.
  if (!due(period, pressed)) return;
  const { property, generation } = scState();
  const mine = `${period} ${randomBytes(9).toString('hex')}`, now = Date.now();
  const claimed = getDb().prepare('INSERT INTO app_state (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at WHERE app_state.updated_at < ? OR app_state.updated_at > ?')
    .run(CLAIM, mine, now, now - CLAIM_MS, now + CLAIM_MS).changes === 1;
  if (!claimed) return;
  const beats = setInterval(() => {
    try { getDb().prepare('UPDATE app_state SET updated_at = ? WHERE key = ? AND value = ?').run(Date.now(), CLAIM, mine); } catch { /* busy: the next one does it */ }
  }, BEAT_MS);
  beats.unref?.();
  try {
    writeFor(generation, { askedAt: now });
    keep(await collect(property, generation, period), generation);
    writeFor(generation, { problemKind: '', problem: '', waitUntil: 0 });
  } catch (err) {
    if (!(err instanceof ScProblem)) console.error('[searchconsole] reading failed');
    const problem = err instanceof ScProblem ? err : new ScProblem('failed', 'Google could not give the figures just now.');
    // An ended sign-in was noted where Google said so.
    if (problem.kind !== 'ended') writeFor(generation, { problemKind: problem.kind, problem: problem.message, waitUntil: Date.now() + (problem.waitMs || RETRY_MS) });
  } finally {
    clearInterval(beats);
    getDb().prepare('DELETE FROM app_state WHERE key = ? AND value = ?').run(CLAIM, mine);
  }
}

/**
 * Bring the kept figures of a period up to date when due, in the background and one period at a time. The answer is the
 * reading to wait for, if anyone wants to (it never fails), or null when Google is not asked now.
 */
export function begin(period: ScPeriod, pressed = false): Promise<void> | null {
  const running = jobs.get(period);
  if (running) return running;
  if (!due(period, pressed)) return null;
  const job = line.then(() => read(period, pressed)).catch(() => { console.error('[searchconsole] reading failed'); }).finally(() => { jobs.delete(period); });
  line = job;
  jobs.set(period, job);
  return job;
}

/** Is this period being read now, here or in another process on the same database? */
export function asking(period: ScPeriod): boolean {
  if (jobs.has(period)) return true;
  const claim = getDb().prepare('SELECT value, updated_at FROM app_state WHERE key = ?').get(CLAIM) as { value: string; updated_at: number } | undefined;
  return !!claim && claim.value.startsWith(`${period} `) && Math.abs(Date.now() - claim.updated_at) < CLAIM_MS;
}

/** A short name for one search, so a form can point at it without carrying the words. */
export const rowKey = (words: string): string => createHash('sha256').update(`searchconsole ${words}`).digest('hex').slice(0, 24);
/** The words a posted name stands for, among the kept figures. */
export function wordsFor(period: ScPeriod, key: string): string | null {
  const figures = keptFigures(period)?.figures;
  return figures ? [...figures.close, ...figures.words].find((w) => rowKey(w.words) === key)?.words ?? null : null;
}
