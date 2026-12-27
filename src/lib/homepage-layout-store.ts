// Reading and saving the home page layout (issue #155, migration 037). The rules live in homepage-layout.ts, which stays import-free of the database.
import { getDb } from './db';
import { tx } from './drafts';
import { audit } from './auth/audit';
import { invalidateStories } from './public-cache';
import { libraryFile } from './media-library';
import { partName } from './homepage-parts.ts';
import { defaultLayout, DESIGNS, LAYOUT_MAX_CHARACTERS, isRailKey, keepUnknownBlocks, normalizeHomepageBlocks, normalizeHomepageDesign, readableHomepageBlocks, readableHomepageDesign, type HomepageBlock, type HomepageLayout } from './homepage-layout.ts';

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
    const at = b.part?.photos?.findIndex((p) => !saved.has(p.sha) && !libraryFile(p.sha)) ?? -1;
    if (at >= 0) throw Object.assign(new Error(`${partName(b.part!)}: photo ${at + 1} is no longer in the photo library. Choose another, or remove it.`), { blockKey: b.key });
  }
}

/** Version-checked save of the blocks and the front page design together. Returns false when `expected` is stale. Writes no story rows; audit carries counts and the version only. A null design keeps the stored one (a newer version's). */
export function saveHomepageLayout(blocks: unknown, design: unknown, expected: number, userId: number, ip: string): boolean {
  const normalized = normalizeHomepageBlocks(blocks), chosen = design === null ? null : normalizeHomepageDesign(design);
  if (!Number.isSafeInteger(expected) || expected < 0) throw new Error('Reload the layout before saving.');
  const saved = tx(() => {
    const row = getDb().prepare('SELECT version,blocks,design FROM homepage_layout WHERE id=1').get() as { version: number; blocks: string; design: string } | undefined;
    if ((row?.version ?? 0) !== expected) return false;
    let before: unknown;
    try { before = JSON.parse(row?.blocks ?? '[]'); } catch { /* an unreadable row has nothing to keep */ }
    refuseMissingPhotos(normalized, before);
    const json = JSON.stringify(keepUnknownBlocks(before, normalized)), size = [...json].length;
    if (size > LAYOUT_MAX_CHARACTERS) throw new Error(`The parts hold too much text together (${size.toLocaleString('en-US')} of ${LAYOUT_MAX_CHARACTERS.toLocaleString('en-US')} characters). Shorten or remove one.`);
    const stored = chosen ?? row?.design ?? 'classic', parts = normalized.filter((b) => b.part).length;
    getDb().prepare('INSERT INTO homepage_layout(id,version,blocks,design,updated_at) VALUES(1,?,?,?,?) ON CONFLICT(id) DO UPDATE SET version=excluded.version,blocks=excluded.blocks,design=excluded.design,updated_at=excluded.updated_at').run(expected + 1, json, stored, Date.now());
    audit('homepage.update', { userId, target: 'site:homepage', detail: { version: expected + 1, design: stored, ...(parts ? { parts } : {}), blocks: normalized.length, visible: normalized.filter((b) => b.visible).length, rails: normalized.filter((b) => isRailKey(b.key)).length }, ip });
    return true;
  });
  if (saved) invalidateStories();
  return saved;
}
