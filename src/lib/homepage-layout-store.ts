// Reading and saving the home page layout (issue #155, migration 037). The rules live in homepage-layout.ts, which stays import-free of the database.
import { getDb } from './db';
import { tx } from './drafts';
import { audit } from './auth/audit';
import { invalidateStories } from './public-cache';
import { libraryFile } from './media-library';
import { partName } from './homepage-parts.ts';
import { defaultLayout, DESIGNS, LAYOUT_MAX_CHARACTERS, isRailKey, keepUnknownBlocks, keptPartKeys, normalizeHomepageBlocks, normalizeHomepageDesign, readableHomepageBlocks, readableHomepageDesign, type HomepageBlock, type HomepageLayout } from './homepage-layout.ts';

/** The saved layout, or the default when none is saved. Throws when it cannot be read. */
export function loadHomepageLayout(): HomepageLayout {
  const r = getDb().prepare('SELECT version,blocks,design FROM homepage_layout WHERE id=1').get() as { version: number; blocks: string; design: string } | undefined;
  if (!r) return defaultLayout();
  const unknown = !(DESIGNS as readonly string[]).includes(r.design);
  return { version: r.version, blocks: readableHomepageBlocks(JSON.parse(r.blocks)), design: readableHomepageDesign(r.design), ...(unknown ? { unknownDesign: true as const } : {}) };
}
/** The same, with the default when the database cannot be read (the page never errors for this). */
export function readHomepageLayout(): HomepageLayout {
  try {
    return loadHomepageLayout();
  } catch {
    const at = Date.now(); // one line (no data), at most once a minute, so a broken table does not flood the log
    if (at - lastReadFailure > 60_000) { lastReadFailure = at; console.error('[homepage-layout] the saved layout could not be read; showing the default layout'); }
    return defaultLayout();
  }
}
let lastReadFailure = 0;

/**
 * A photo chosen since the last save that has left the library meanwhile: refused, naming the part. One that was already
 * saved is not (its story may only be off the site for now): the page leaves it out and the editor says so. Runs inside the
 * save's transaction, so a photo is either still there or its deletion sees that this layout uses it.
 */
function refuseMissingPhotos(blocks: HomepageBlock[], before: unknown): void {
  const saved = new Set((Array.isArray(before) ? before : []).flatMap((b) => (Array.isArray(b?.part?.photos) ? b.part.photos : []).map((p: { sha?: unknown } | null) => p?.sha)));
  for (const b of blocks) {
    const at = b.part?.photos?.findIndex((p) => !!p.sha && !saved.has(p.sha) && !libraryFile(p.sha)) ?? -1;
    if (at >= 0) throw Object.assign(new Error(`${partName(b.part!)}: photo ${at + 1} is no longer in the photo library. Choose another, or remove it.`), { blockKey: b.key });
  }
}

const storedBlocks = (): unknown => {
  try { return JSON.parse((getDb().prepare('SELECT blocks FROM homepage_layout WHERE id=1').get() as { blocks: string } | undefined)?.blocks ?? '[]'); } catch { return []; }
};
/** How many saved page parts this version keeps but does not show. */
export const keptPartCount = (): number => keptPartKeys(storedBlocks()).length;
/** Saved reader polls with votes that a save of `next` would delete, because their part is no longer there. */
export function pollsLost(next: readonly HomepageBlock[], dropKept: boolean): { name: string; votes: number }[] {
  const stored = storedBlocks(), staying = new Set([...next.map((b) => b.key), ...(dropKept ? [] : keptPartKeys(stored))]);
  const rows = getDb().prepare('SELECT part_key, SUM(votes) AS votes FROM poll_votes GROUP BY part_key HAVING SUM(votes) > 0').all() as { part_key: string; votes: number }[];
  const names = new Map(readableHomepageBlocks(stored).filter((b) => b.part).map((b) => [b.key, partName(b.part!)]));
  return rows.filter((r) => !staying.has(r.part_key)).map((r) => ({ name: names.get(r.part_key) ?? 'A reader poll', votes: Number(r.votes) }));
}
/** The totals of polls whose part is gone from what was just saved go with it. Returns how many votes that was. */
function dropPollVotes(saved: readonly HomepageBlock[]): number {
  const db = getDb(), there = new Set(saved.map((b) => b.key)); let votes = 0;
  for (const r of db.prepare('SELECT part_key, SUM(votes) AS votes FROM poll_votes GROUP BY part_key').all() as { part_key: string; votes: number }[]) {
    if (there.has(r.part_key)) continue;
    votes += Number(r.votes);
    db.prepare('DELETE FROM poll_votes WHERE part_key=?').run(r.part_key);
  }
  for (const r of db.prepare('SELECT part_key FROM poll_resets').all() as { part_key: string }[]) if (!there.has(r.part_key)) db.prepare('DELETE FROM poll_resets WHERE part_key=?').run(r.part_key);
  return votes;
}

/** Version-checked save of the blocks and the front page design together. Returns false when `expected` is stale. Writes no story rows; audit carries counts and the version only. A null design keeps the stored one (a newer version's). `dropKept` also removes the parts of a later release this one does not show (after “Restore default layout”). */
export function saveHomepageLayout(blocks: unknown, design: unknown, expected: number, userId: number, ip: string, dropKept = false): boolean {
  const normalized = normalizeHomepageBlocks(blocks), chosen = design === null ? null : normalizeHomepageDesign(design);
  if (!Number.isSafeInteger(expected) || expected < 0) throw new Error('Reload the layout before saving.');
  const saved = tx(() => {
    const row = getDb().prepare('SELECT version,blocks,design FROM homepage_layout WHERE id=1').get() as { version: number; blocks: string; design: string } | undefined;
    if ((row?.version ?? 0) !== expected) return false;
    let before: unknown;
    try { before = JSON.parse(row?.blocks ?? '[]'); } catch { /* an unreadable row has nothing to keep */ }
    refuseMissingPhotos(normalized, before);
    const all = keepUnknownBlocks(before, normalized, dropKept), json = JSON.stringify(all), size = [...json].length;
    if (size > LAYOUT_MAX_CHARACTERS) throw new Error(`The parts hold too much text together (${size.toLocaleString('en-US')} of ${LAYOUT_MAX_CHARACTERS.toLocaleString('en-US')} characters). Shorten or remove one.`);
    const stored = chosen ?? row?.design ?? 'classic', parts = normalized.filter((b) => b.part).length;
    getDb().prepare('INSERT INTO homepage_layout(id,version,blocks,design,updated_at) VALUES(1,?,?,?,?) ON CONFLICT(id) DO UPDATE SET version=excluded.version,blocks=excluded.blocks,design=excluded.design,updated_at=excluded.updated_at').run(expected + 1, json, stored, Date.now());
    const pollVotesRemoved = dropPollVotes(all);
    audit('homepage.update', { userId, target: 'site:homepage', detail: { version: expected + 1, design: stored, ...(parts ? { parts } : {}), ...(pollVotesRemoved ? { pollVotesRemoved } : {}), blocks: normalized.length, visible: normalized.filter((b) => b.visible).length, rails: normalized.filter((b) => isRailKey(b.key)).length }, ip });
    return true;
  });
  if (saved) invalidateStories();
  return saved;
}
