// Church and school entries (issue #185). The typed church on a story stays what readers see; the link is an entry id beside
// it, and a story links only while the typed church is one of the entry's names (byline.ts). Nothing about an entry is public
// unless it is visible AND has a live story linked that way. The submitter's church (the private contact detail) is a
// different thing and is never read here.
import { featureOn, hiddenKindSql } from './features';
import { inPlaceWords } from './organization';
import { getDb } from './db';
import { audit } from './auth/audit';
import { invalidateStories } from './public-cache';
import { userMay } from './draft-access';
import { can, type Actor } from './permissions';
import { bylineKey, sameByline, validProfileSlug } from './byline';
import { freshSlug, inTransaction, oneLine, rememberSlug } from './profile-store';
import { isChurchType, stateName, websiteHref, STATES, WEBSITE_MAX, type ChurchType } from './church-fields';

export const CHURCH_LIMITS = { name: 160, city: 80, website: WEBSITE_MAX, otherNames: 10 };

export interface Church {
  id: number;
  slug: string;
  name: string;
  otherNames: string[];
  type: ChurchType;
  city: string;
  state: string;
  website: string;
  visible: boolean;
  updatedAt: number;
}

type Row = Record<string, unknown>;

function toChurch(r: Row): Church {
  let other: string[] = [];
  try {
    const list = JSON.parse(String(r.other_names));
    if (Array.isArray(list)) other = list.filter((n): n is string => typeof n === 'string');
  } catch { /* none */ }
  const type = String(r.type);
  return { id: Number(r.id), slug: String(r.slug), name: String(r.name), otherNames: other, type: isChurchType(type) ? type : 'church', city: String(r.city), state: String(r.state), website: String(r.website), visible: Number(r.visible) === 1, updatedAt: Number(r.updated_at) };
}

export const churchNames = (c: Pick<Church, 'name' | 'otherNames'>): string[] => [c.name, ...c.otherNames];

export function getChurch(id: number): Church | null {
  const r = getDb().prepare('SELECT * FROM churches WHERE id = ?').get(id) as Row | undefined;
  return r ? toChurch(r) : null;
}

const sorted = (list: Church[]) => list.sort((a, b) => a.name.localeCompare(b.name, 'en') || a.city.localeCompare(b.city, 'en') || a.id - b.id);
export const listChurches = (): Church[] => sorted((getDb().prepare('SELECT * FROM churches').all() as Row[]).map(toChurch));
export const listVisibleChurches = (): Church[] => sorted((getDb().prepare('SELECT * FROM churches WHERE visible = 1').all() as Row[]).map(toChurch));

/** Who may this person newly choose for a draft? Visible entries; those who manage entries also the hidden ones. */
export const mayChooseChurch = (actor: Actor | null | undefined, c: Church): boolean => c.visible || can(actor, 'church.manage');
export const choosableChurches = (actor: Actor | null | undefined): Church[] => listChurches().filter((c) => mayChooseChurch(actor, c));

/** The visible entries by id, for marking public stories. */
export function publicChurchLinks(): Map<number, { slug: string; names: string[] }> {
  return new Map((featureOn('churches') ? listVisibleChurches() : []).map((c) => [c.id, { slug: c.slug, names: churchNames(c) }]));
}

/** A visible entry by address. Whether it has a live story is the caller's question (getPublicChurch()). */
export function visibleChurch(slug: string | undefined): Church | null {
  if (!validProfileSlug(slug)) return null;
  const r = getDb().prepare('SELECT * FROM churches WHERE slug = ? AND visible = 1').get(slug) as Row | undefined;
  return r ? toChurch(r) : null;
}

/** How many live stories show a link to each entry, and how many are linked but typed differently. */
export function churchCounts(): Map<number, { shown: number; differs: number }> {
  const names = new Map(listChurches().map((c) => [c.id, churchNames(c)]));
  const out = new Map<number, { shown: number; differs: number }>();
  for (const r of getDb().prepare(`SELECT church_id, church FROM stories WHERE church_id > 0 AND status = 'live' AND draft = 0${hiddenKindSql()}`).all() as { church_id: number; church: string }[]) {
    const mine = names.get(Number(r.church_id));
    if (!mine) continue;
    const c = out.get(Number(r.church_id)) ?? { shown: 0, differs: 0 };
    c[sameByline(String(r.church ?? ''), mine) ? 'shown' : 'differs']++;
    out.set(Number(r.church_id), c);
  }
  return out;
}

/** Any story (live or not) or draft that points at the entry: it can be hidden, not deleted. */
export function churchInUse(id: number): boolean {
  const db = getDb();
  return !!(db.prepare('SELECT 1 FROM stories WHERE church_id = ?').get(id) || db.prepare('SELECT 1 FROM drafts WHERE church_id = ?').get(id));
}

/**
 * The names the public submit form suggests: visible entries only, with "City, ST" only where two share a name. Nothing about
 * stories, counts, hidden entries or who sent anything.
 */
export function churchSuggestions(max = 1000): { name: string; detail?: string }[] {
  const list = featureOn('churches') ? listVisibleChurches() : [];
  const times = new Map<string, number>();
  for (const c of list) times.set(c.name, (times.get(c.name) ?? 0) + 1);
  const seen = new Set<string>();
  const out: { name: string; detail?: string }[] = [];
  for (const c of list) {
    const detail = times.get(c.name)! > 1 ? [c.city, c.state].filter(Boolean).join(', ') : '';
    const key = `${c.name}\n${detail}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(detail ? { name: c.name, detail } : { name: c.name });
    if (out.length >= max) break;
  }
  return out;
}

// ---- changes (Editors and administrators) ----

export interface ChurchInput {
  name: string;
  type: string;
  city: string;
  state: string;
  website: string;
  otherNames: string;
  visible: boolean;
  /** On a rename: also keep linking stories typed with the old name. */
  keepOldName?: boolean;
  /** Make a new address from the current name; the old one stops working. */
  newAddress?: boolean;
}

export type ChurchResult =
  | { ok: true; id: number; renamedFrom?: string; newSlug?: string }
  | { ok: false; reason: 'invalid' | 'conflict' | 'gone' | 'in_use' | 'forbidden'; message: string };

const invalid = (message: string): ChurchResult => ({ ok: false, reason: 'invalid', message });
const FORBIDDEN: ChurchResult = { ok: false, reason: 'forbidden', message: 'You don’t have permission to do that.' };
const CONFLICT: ChurchResult = { ok: false, reason: 'conflict', message: 'Someone else changed this entry, so nothing was saved. Check what is shown now, then try again.' };
const GONE: ChurchResult = { ok: false, reason: 'gone', message: 'That entry no longer exists.' };

/** Text checked, never cut. */
function clean(input: ChurchInput) {
  const name = oneLine(input.name), city = oneLine(input.city), state = input.state.trim();
  const other = [...new Set(input.otherNames.split('\n').map(oneLine).filter((n) => n && bylineKey(n) !== bylineKey(name)))];
  if (!name) return inPlaceWords('Enter the name of the church or school.');
  if (name.length > CHURCH_LIMITS.name) return `The name can be up to ${CHURCH_LIMITS.name} characters.`;
  if (!isChurchType(input.type)) return inPlaceWords('Choose the type: church, school or club.');
  if (city.length > CHURCH_LIMITS.city) return `The city can be up to ${CHURCH_LIMITS.city} characters.`;
  if (state && !Object.hasOwn(STATES, state)) return 'Choose a state from the list.';
  if (other.length > CHURCH_LIMITS.otherNames || other.some((n) => n.length > CHURCH_LIMITS.name)) return `List up to ${CHURCH_LIMITS.otherNames} other names of up to ${CHURCH_LIMITS.name} characters, one per line.`;
  let website: string;
  try { website = websiteHref(input.website); } catch (e) { return inPlaceWords((e as Error).message); }
  return { name, type: input.type, city, state: stateName(state) ? state : '', website, other };
}

/** A new entry starts hidden, with only a name and a type. Nothing is linked by creating it. */
export function createChurch(userId: number, name: string, type: string, ip?: string): ChurchResult {
  if (!userMay(userId, 'church.manage')) return FORBIDDEN;
  const v = clean({ name, type, city: '', state: '', website: '', otherNames: '', visible: false });
  if (typeof v === 'string') return invalid(v);
  const id = inTransaction(() => {
    const now = Date.now();
    const slug = freshSlug('church', v.name);
    const made = Number(getDb().prepare('INSERT INTO churches (slug, name, type, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(slug, v.name, v.type, userId, now, now).lastInsertRowid);
    rememberSlug('church', slug, made);
    audit('church.create', { userId, target: `church:${made}`, ip });
    return made;
  });
  invalidateStories();
  return { ok: true, id };
}

export function updateChurch(userId: number, id: number, expected: number, input: ChurchInput, ip?: string): ChurchResult {
  if (!userMay(userId, 'church.manage')) return FORBIDDEN;
  const before = getChurch(id);
  if (!before) return GONE;
  const v = clean(input);
  if (typeof v === 'string') return invalid(v);
  const renamed = bylineKey(before.name) !== bylineKey(v.name);
  if (renamed && input.keepOldName && !v.other.some((n) => bylineKey(n) === bylineKey(before.name))) {
    if (v.other.length >= CHURCH_LIMITS.otherNames) return invalid(`There are already ${CHURCH_LIMITS.otherNames} other names. Remove one to keep the old name.`);
    v.other.push(before.name);
  }
  const done = inTransaction((): ChurchResult => {
    const cur = getChurch(id);
    if (!cur) return GONE;
    if (cur.updatedAt !== expected) return CONFLICT;
    const slug = input.newAddress ? freshSlug('church', v.name) : cur.slug;
    const next = { slug, name: v.name, other_names: JSON.stringify(v.other), type: v.type, city: v.city, state: v.state, website: v.website, visible: input.visible ? 1 : 0 };
    const was: Record<string, unknown> = { slug: cur.slug, name: cur.name, other_names: JSON.stringify(cur.otherNames), type: cur.type, city: cur.city, state: cur.state, website: cur.website, visible: cur.visible ? 1 : 0 };
    const changed = Object.entries(next).filter(([k, value]) => was[k] !== value).map(([k]) => k);
    if (!changed.length) return { ok: true, id };
    getDb().prepare('UPDATE churches SET slug = ?, name = ?, other_names = ?, type = ?, city = ?, state = ?, website = ?, visible = ?, updated_at = ? WHERE id = ?')
      .run(...Object.values(next), Math.max(Date.now(), cur.updatedAt + 1), id);
    if (slug !== cur.slug) rememberSlug('church', slug, id);
    audit('church.update', { userId, target: `church:${id}`, ip, detail: { changed } });
    return { ok: true, id, ...(renamed ? { renamedFrom: cur.name } : {}), ...(slug !== cur.slug ? { newSlug: slug } : {}) };
  });
  invalidateStories();
  return done;
}

export function deleteChurch(userId: number, id: number, expected: number, ip?: string): ChurchResult {
  if (!userMay(userId, 'church.manage')) return FORBIDDEN;
  const out = inTransaction((): ChurchResult => {
    const cur = getChurch(id);
    if (!cur) return GONE;
    if (cur.updatedAt !== expected) return CONFLICT;
    if (churchInUse(id)) return { ok: false, reason: 'in_use', message: 'Stories or drafts point at this entry, so it can’t be deleted. Untick “Show this entry” to hide it instead.' };
    getDb().prepare("DELETE FROM profile_link_batches WHERE kind = 'church' AND profile_id = ?").run(id);
    getDb().prepare('DELETE FROM churches WHERE id = ?').run(id);
    audit('church.delete', { userId, target: `church:${id}`, ip });
    return { ok: true, id };
  });
  if (out.ok) invalidateStories();
  return out;
}
