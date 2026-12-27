// Google Search Console (issue #281): the only reader and writer of `searchconsole_settings` and `searchconsole_reports`,
// and the one place Google is asked for figures. Read only at Google. It is asked only when a person opens the screen or
// presses "Get the latest", one request at a time, and the last answer is kept for some hours. Nothing is asked for a
// public page. Search words are never logged or audited.
import { createHash } from 'node:crypto';
import { getDb } from './db';
import { audit } from './auth/audit';
import { tx } from './drafts';
import { siteUrl } from './draft-http';
import { answerText, withDeadline } from './db/deadline.mjs';
import { dropHidden } from './service-secrets';
import { ENDED, refreshToken, revokeSc, SC_SERVICE, SC_TIMEOUT_MS, scAccessToken, scAddress, ScProblem } from './search-console-auth';
import {
  figuresOf, googleDay, propertyCovers, siteFilter, spans, tidyProperty, type Answers, type ApiRow, type Cover, type Figures,
  type ScPeriod, type Span,
} from './search-console-rules';
import { addDays } from './audience-rules';

/** How long an answer is used before Google is asked again. */
export const KEEP_MS = 6 * 60 * 60_000;
/** After a failure nothing is asked again by itself for this long, and "Get the latest" waits a minute. */
const RETRY_MS = 5 * 60_000;
// Shortened only in tests.
const PRESS_MS = (process.env.STORY_SYNC_TEST === '1' && Number(process.env.SEARCH_CONSOLE_PRESS_MS)) || 60_000;
const ANSWER_MAX = 4 * 1024 * 1024;
const STORED_MAX = 300 * 1024;
/** No new request of a reading starts after this long. */
const OVERALL_MS = 30_000;

export interface ScState {
  property: string; version: number;
  /** Goes up whenever the Google sign-in or the property changes: kept figures belong to one. */
  generation: number;
  /** Google ended the sign-in. */
  ended: boolean;
  waitUntil: number;
  problem: string;
  askedAt: number;
}
export function scState(): ScState {
  const r = getDb().prepare('SELECT * FROM searchconsole_settings WHERE id = 1').get() as Record<string, string | number> | undefined;
  return r
    ? { property: String(r.property), version: Number(r.version), generation: Number(r.generation), ended: r.ended === 1, waitUntil: Number(r.wait_until), problem: String(r.problem), askedAt: Number(r.asked_at) }
    : { property: '', version: 0, generation: 0, ended: false, waitUntil: 0, problem: '', askedAt: 0 };
}
function write(over: Partial<ScState>, userId?: number): void {
  const s = { ...scState(), ...over };
  getDb().prepare(`INSERT INTO searchconsole_settings (id, property, version, generation, ended, wait_until, problem, asked_at, updated_by, updated_at) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (id) DO UPDATE SET property = excluded.property, version = excluded.version, generation = excluded.generation, ended = excluded.ended, wait_until = excluded.wait_until,
      problem = excluded.problem, asked_at = excluded.asked_at, updated_by = COALESCE(excluded.updated_by, searchconsole_settings.updated_by), updated_at = excluded.updated_at`)
    .run(s.property, s.version, s.generation, s.ended ? 1 : 0, s.waitUntil, s.problem, s.askedAt, userId ?? null, Date.now());
}

/**
 * The Google sign-in changed (a new one, or it is gone): the kept figures go. A new sign-in keeps the chosen property
 * (it is checked at the first request), anything else forgets it.
 */
export function signInChanged(kind: 'new' | 'gone', userId: number): void {
  tx(() => {
    const s = scState();
    getDb().exec('DELETE FROM searchconsole_reports');
    write({ generation: s.generation + 1, version: s.version + 1, ended: false, waitUntil: 0, problem: '', askedAt: 0, ...(kind === 'gone' ? { property: '' } : {}) }, userId);
  });
}

function ended(): void {
  write({ ended: true, problem: ENDED });
}
/** After a request outside this module found the sign-in finished. */
export const noteEnded = ended;

/** Disconnect: Google is asked to end the sign-in, and the tokens are removed here whether it does or not. */
export async function disconnect(userId: number, ip: string): Promise<{ revoked: boolean }> {
  const token = refreshToken();
  const revoked = await revokeSc(token);
  dropHidden(SC_SERVICE, userId);
  signInChanged('gone', userId);
  audit('service.remove', { userId, target: `service:${SC_SERVICE}`, detail: { service: SC_SERVICE, fields: ['sign-in'] }, ip });
  return { revoked };
}

// ---------- asking Google ----------

const apiBase = () => scAddress('SEARCH_CONSOLE_API_URL', 'https://www.googleapis.com');
const QUOTA = /^(?:dailyLimitExceeded|quotaExceeded|rateLimitExceeded|userRateLimitExceeded|concurrentLimitExceeded)/;

/** One request. A token Google refuses is renewed once. */
async function ask(method: 'GET' | 'POST', path: string, body?: unknown): Promise<any> {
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
/** The properties this Google account has, the ones that cover this site first. */
export async function listProperties(): Promise<Property[]> {
  const o = await ask('GET', '/webmasters/v3/sites');
  const out: Property[] = [];
  for (const e of Array.isArray(o.siteEntry) ? o.siteEntry.slice(0, 500) : []) {
    const url = tidyProperty(e?.siteUrl);
    if (url) out.push({ url, cover: propertyCovers(url, siteUrl(), String(e.permissionLevel ?? '')) });
  }
  return out.sort((a, b) => Number(b.cover === 'ok') - Number(a.cover === 'ok') || a.url.localeCompare(b.url));
}

export type Chosen = { ok: true } | { ok: false; status: number; error: string };
/** Keep a property: only one Google lists for this account and that covers this site's own address. */
export async function chooseProperty(url: string, expected: number, userId: number, ip: string): Promise<Chosen> {
  if (scState().version !== expected) return { ok: false, status: 409, error: 'Someone else changed the connection. Choose again.' };
  let found: Property | undefined;
  try {
    found = (await listProperties()).find((p) => p.url === url);
  } catch (err) {
    if (err instanceof ScProblem && err.kind === 'ended') ended();
    return { ok: false, status: 502, error: err instanceof ScProblem ? err.message : 'Google could not be asked.' };
  }
  if (!found) return { ok: false, status: 400, error: 'Choose a property from the list.' };
  if (found.cover !== 'ok') return { ok: false, status: 400, error: 'That property does not cover this website’s address, so it can’t be used.' };
  return tx((): Chosen => {
    const s = scState();
    if (s.version !== expected) return { ok: false, status: 409, error: 'Someone else changed the connection. Choose again.' };
    getDb().exec('DELETE FROM searchconsole_reports');
    write({ property: url, version: s.version + 1, generation: s.generation + 1, ended: false, waitUntil: 0, problem: '', askedAt: 0 }, userId);
    audit('searchconsole.property', { userId, target: `service:${SC_SERVICE}`, detail: { fields: ['property'] }, ip });
    return { ok: true };
  });
}

async function query(property: string, span: Span, extra: { dimensions?: string[]; rowLimit?: number }, filter: string): Promise<ApiRow[]> {
  const o = await ask('POST', `/webmasters/v3/sites/${encodeURIComponent(property)}/searchAnalytics/query`, {
    startDate: span.from, endDate: span.to, type: 'web', dataState: 'final', ...extra,
    ...(filter ? { dimensionFilterGroups: [{ groupType: 'and', filters: [{ dimension: 'page', operator: 'contains', expression: filter }] }] } : {}),
  });
  return Array.isArray(o.rows) ? o.rows.filter((r: unknown) => !!r && typeof r === 'object') : [];
}

async function collect(property: string, period: ScPeriod): Promise<Figures> {
  const site = siteUrl(), filter = siteFilter(property, site), today = googleDay();
  // The last day Google has finished figures for: it is usually 2 to 3 days ago.
  const days = await query(property, { from: addDays(today, -14), to: today }, { dimensions: ['date'] }, filter);
  const to = days.map((r) => String((Array.isArray(r.keys) && r.keys[0]) || '')).filter((d) => /^\d{4}-\d\d-\d\d$/.test(d)).sort().at(-1) ?? addDays(today, -3);
  const { now, before } = spans(period, to);
  // The whole reading has a limit too, so a slow Google can't hold a screen for minutes.
  const until = Date.now() + OVERALL_MS;
  const get = (span: Span, dimensions?: string[], rowLimit = 1000) => {
    if (Date.now() > until) throw new ScProblem('failed', 'Google did not answer in time.');
    return query(property, span, dimensions ? { dimensions, rowLimit } : {}, filter);
  };
  // One after another: never more than one request at Google at a time.
  const a: Answers = {
    total: await get(now), totalBefore: before && await get(before),
    words: await get(now, ['query']), wordsBefore: before && await get(before, ['query']),
    pages: await get(now, ['page']), pagesBefore: before && await get(before, ['page']),
    pairs: await get(now, ['query', 'page'], 5000),
  };
  return figuresOf(period, to, a, site);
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
const CLAIM_MS = 90_000;
let line: Promise<unknown> = Promise.resolve();

async function ask1(period: ScPeriod, pressed: boolean): Promise<boolean> {
  const s = scState();
  const now = Date.now();
  if (!s.property || s.ended) return false;
  const kept = keptFigures(period);
  if (!pressed && ((kept && now - kept.fetchedAt < KEEP_MS) || now < s.waitUntil)) return false;
  // "Get the latest" still waits out what Google asked for, and is not heard twice in a minute.
  if (pressed && (now - s.askedAt < PRESS_MS || (s.problem.startsWith('Google asked') && now < s.waitUntil))) return false;
  const claimed = getDb().prepare('INSERT INTO app_state (key, value, updated_at) VALUES (?, \'1\', ?) ON CONFLICT (key) DO UPDATE SET updated_at = excluded.updated_at WHERE app_state.updated_at < ? OR app_state.updated_at > ?')
    .run(CLAIM, now, now - CLAIM_MS, now + CLAIM_MS).changes === 1;
  if (!claimed) return false;
  try {
    write({ askedAt: now });
    const figures = await collect(s.property, period);
    keep(figures, s.generation);
    if (scState().generation === s.generation) write({ problem: '', waitUntil: 0 });
  } catch (err) {
    if (scState().generation !== s.generation) return true;
    const problem = err instanceof ScProblem ? err : new ScProblem('failed', 'Google could not give the figures just now.');
    if (!(err instanceof ScProblem)) console.error('[searchconsole] reading failed');
    if (problem.kind === 'ended') ended();
    else write({ problem: problem.message, waitUntil: Date.now() + (problem.waitMs || RETRY_MS) });
  } finally {
    getDb().prepare('DELETE FROM app_state WHERE key = ?').run(CLAIM);
  }
  return true;
}

/** Brings the kept figures of a period up to date when due. One at a time; never throws for what Google does. False: not asked. */
export function refresh(period: ScPeriod, pressed = false): Promise<boolean> {
  const next = line.then(() => ask1(period, pressed));
  line = next.catch(() => {});
  return next;
}

/** A short name for one search, so a form can point at it without carrying the words. */
export const rowKey = (words: string): string => createHash('sha256').update(`searchconsole ${words}`).digest('hex').slice(0, 24);
/** The words a posted name stands for, among the kept figures. */
export function wordsFor(period: ScPeriod, key: string): string | null {
  const figures = keptFigures(period)?.figures;
  return figures ? [...figures.close, ...figures.words].find((w) => rowKey(w.words) === key)?.words ?? null : null;
}
