// Adding and retiring sections (issue #188, migration 058). Both are administrator actions, version-checked and audited
// (keys and counts only). A retirement moves everything to the replacement in one transaction and cannot be undone.
import { createHash } from 'node:crypto';
import { getDb } from './db';
import { tx } from './drafts';
import { audit } from './auth/audit';
import { invalidateStories } from './public-cache';
import { loadActor, loadDraftItem, storyItem } from './draft-access';
import { can, mayRetireSections, withoutSection } from './permissions';
import { lastChangeBlocks } from './story-publish';
import { MAX_FAILURES } from './work-sql';
import { carryLinkRevs } from './section-tidy';
import { SECTION_KEYS, LEGACY_SECTION_KEYS, draftExtraSql, type Section } from './site';
import { forgetSections, isStoredSectionKey, parseAdditionalSections, readAdditionalSections, requiresArea, splitAdditionalSections, visibleAreas } from './sections';
import { RESERVED_AREA_KEYS, SECTION_LIMITS, keyFromName, labelIdentity, normalizeSections, sectionInputs, unknownSectionKeys } from './section-settings';
import { addedJson, addedRows, addressTaken, currentVersion, holdForTest, readSectionSettings, writeSettings } from './section-store';
import { isRailKey, type HomepageBlock } from './homepage-layout';

export const SECTION_MAX = 12;
/** Every address the site itself uses or may come to use: no section may take one. */
export const RESERVED_SECTION_KEYS: readonly string[] = [...new Set([...RESERVED_AREA_KEYS, ...SECTION_KEYS, ...Object.keys(LEGACY_SECTION_KEYS),
  '404', 'admin', 'announcements', 'api', 'authors', 'churches', 'confirm', 'family-notices', 'groups', 'home-media', 'images', 'issues', 'language', 'media', 'page-media', 'pages', 'rss', 'search', 'series', 'site-design', 'social-pictures', 'stories', 'style-guide', 'submit', 'topics',
  'favicon', 'robots', 'sitemap', 'sitemaps', 'news-sitemap', 'health', 'static', 'assets', 'well-known', 'astro', 'image', 'edit', 'retire', 'new', 'constructor', 'prototype'])];

/** Why this word cannot be a new section's address, or null. A key is never used twice, retired ones included. */
export function sectionKeyProblem(key: string): string | null {
  if (!isStoredSectionKey(key) || key.length < 2) return 'The web address needs 2 to 40 lower-case letters, numbers and single hyphens between them.';
  const used = addedRows().some((r) => r.key === key);
  const categories = readSectionSettings().sections.some((s) => s.areas?.some((a) => a.key === key))
    || addedRows().some((r) => { try { return (JSON.parse(r.data) as { areas?: { key: string }[] }).areas?.some((a) => a.key === key); } catch { return false; } });
  const settings = getDb().prepare('SELECT data FROM section_settings WHERE id=1').get() as { data: string } | undefined;
  const page = !!getDb().prepare('SELECT 1 FROM pages WHERE slug=?1 OR live_slug=?1 UNION ALL SELECT 1 FROM page_slugs WHERE slug=?1 LIMIT 1').get(key);
  return used || categories || page || RESERVED_SECTION_KEYS.includes(key) || unknownSectionKeys(settings?.data).includes(key) || addressTaken(key)
    ? `“/${key}/” is already used by the site, or was used before. Choose another web address.` : null;
}
export function suggestSectionKey(name: string): string {
  const base = keyFromName(name) === 'category' && !/category/i.test(name) ? 'section' : keyFromName(name);
  let key = base;
  for (let n = 2; sectionKeyProblem(key) && n < 100; n++) key = `${base}-${n}`;
  return key;
}

export interface NewSectionInput { label: string; short: string; blurb: string; key: string; submittable: boolean; areaRequired: boolean; categories: string[] }

/** The start of the name, numbered when another section already has it: nobody typed it, so nobody should have to fix it. */
function freeShortName(label: string, current: readonly Section[]): string {
  const taken = new Set(current.map((s) => labelIdentity(s.short)));
  let short = label.slice(0, SECTION_LIMITS.short).trim();
  for (let n = 2; taken.has(labelIdentity(short)) && n < 100; n++) short = `${label.slice(0, SECTION_LIMITS.short - String(n).length - 1).trim()} ${n}`;
  return short;
}

/** The section a form would add, checked. Throws a sentence a person can act on. */
export function planNewSection(input: NewSectionInput): Section {
  const current = readSectionSettings().sections;
  if (current.length >= SECTION_MAX) throw new Error(`There can be at most ${SECTION_MAX} sections. Retire one first.`);
  const label = input.label.trim();
  if (!label) throw new Error('Type the new section’s name.');
  const key = input.key.trim() || suggestSectionKey(label);
  const problem = sectionKeyProblem(key);
  if (problem) throw new Error(problem);
  const categories = input.categories.map((c) => c.trim()).filter(Boolean);
  if (categories.length > SECTION_LIMITS.areas) throw new Error(`A section can have at most ${SECTION_LIMITS.areas} categories.`);
  if (input.areaRequired && !categories.length) throw new Error('If every story needs a category, type at least one category.');
  const draft: Section = { key, label: 'New section', short: 'New section', blurb: 'New section', submittable: input.submittable, added: true, areaRequired: input.areaRequired };
  const rows = sectionInputs([...current, draft]);
  Object.assign(rows.at(-1)!, { label, short: input.short.trim() || freeShortName(label, current), blurb: input.blurb.trim(), areas: categories.map((c) => ({ key: '', label: c, hidden: false })) });
  return normalizeSections(rows, [...current, draft], (word) => word === key || addedRows().some((r) => r.key === word) || addressTaken(word)).at(-1)!;
}

/** The key of the new section, or null on a stale version. It goes last; its place can be changed at /admin/sections. */
export function addSection(input: NewSectionInput, expected: number, userId: number, ip: string): { key: string } | null {
  holdForTest();
  forgetSections();
  const result = tx((): { key: string } | null => {
    if (currentVersion() !== expected) return null;
    const section = planNewSection(input);
    // After a retirement an older row's place can be past the end of the list, so "last" is past every one of them.
    const last = Math.max(readSectionSettings().sections.length, ...addedRows().filter((r) => r.retired_at === null).map((r) => r.position + 1));
    getDb().prepare('INSERT INTO added_sections(key,data,position,created_at) VALUES(?,?,?,?)').run(section.key, addedJson(section), last, Date.now());
    writeSettings(expected + 1);
    audit('sections.add', { userId, target: 'site:sections', detail: { key: section.key, version: expected + 1 }, ip });
    return { key: section.key };
  });
  if (result) { forgetSections(); invalidateStories(); }
  return result;
}

/* ===================== retiring ===================== */
export interface CategoryMove { from: string; fromLabel: string; to: string; choose: boolean }
export interface MovedItem { id: number; title: string; status: string; primary: boolean }
export interface RetirementPlan {
  from: Section; to: Section; categories: CategoryMove[]; missing: CategoryMove[];
  stories: MovedItem[]; drafts: MovedItem[]; revisions: number; approvals: number;
  /** Why a schedule will not run: the person who set it, or the last person to change the draft since, may not publish it there. */
  scheduled: { id: number; title: string; stops: 'owner' | 'changed' | 'stopped' | null }[];
  rails: { removed: boolean; replacesHidden: boolean }[];
  editors: { id: number; name: string; keeps: string[] }[];
  menu: string[];
  fingerprint: string;
}
interface Row { id: number; slug?: string; title: string; status: string; section: string; area: string | null; additional_sections: string; extra_sections: string | null; inherited?: string; rev?: number; updated_at: number; publish_at?: number | null; review_state?: string; review_version?: number | null }

const OWN = (key: string) => [key, key, key] as const;
const storyRows = (key: string) => getDb().prepare(
  `SELECT id,slug,title,status,section,area,additional_sections,extra_sections,rev,updated_at FROM stories WHERE section=? OR ? IN (SELECT value FROM json_each(additional_sections)) OR ? IN (SELECT value FROM json_each(extra_sections)) ORDER BY id`,
).all(...OWN(key)) as unknown as Row[];
// A draft whose own columns name it. One that only takes its story's list (NULL) follows the story.
const draftRows = (key: string) => getDb().prepare(
  `SELECT d.id,d.title,d.status,d.section,d.area,d.additional_sections,d.extra_sections,${draftExtraSql('d')} AS inherited,d.updated_at,d.publish_at,d.review_state,d.review_version FROM drafts d WHERE d.section=? OR ? IN (SELECT value FROM json_each(d.additional_sections)) OR ? IN (SELECT value FROM json_each(d.extra_sections)) ORDER BY d.id`,
).all(...OWN(key)) as unknown as Row[];
const layoutRow = () => getDb().prepare('SELECT version,blocks FROM homepage_layout WHERE id=1').get() as { version: number; blocks: string } | undefined;
const storedBlocks = (): HomepageBlock[] => { try { const list = JSON.parse(layoutRow()?.blocks ?? '[]') as unknown; return Array.isArray(list) ? (list as HomepageBlock[]) : []; } catch { return []; } };
const railsFor = (blocks: HomepageBlock[], key: string) => blocks.filter((b) => b && typeof b.key === 'string' && isRailKey(b.key) && b.section === key);
/** A section has one rail. If the replacement's is hidden and the retired one is shown, the shown one takes its place. */
function railMove(blocks: HomepageBlock[], from: string, to: string) {
  const mine = railsFor(blocks, from), theirs = railsFor(blocks, to);
  const takesOver = theirs.length > 0 && mine.some((b) => b.visible) && !theirs.some((b) => b.visible);
  return { mine, theirs, takesOver, removeMine: theirs.length > 0 && !takesOver };
}

/** A row as it will be: the primary and its category moved, the extra list without the old key and without repeats. */
function moved(row: Row, from: string, to: string, areas: Record<string, string>) {
  const section = row.section === from ? to : row.section;
  // A stored category nobody knows goes where "no category" goes: the replacement may require one.
  const area = row.section === from ? areas[row.area ?? ''] ?? areas[''] ?? '' : row.area ?? '';
  const swap = (list: readonly string[]) => parseAdditionalSections(list.map((k) => (k === from ? to : k)), section);
  return { section, area, list: swap(readAdditionalSections(row.additional_sections, row.extra_sections)) };
}

/** Everything retiring `key` into `target` would do, from what is stored now. Throws for a pair that cannot be done. */
export function planRetirement(key: string, target: string, choices: Record<string, string> = {}): RetirementPlan {
  const current = readSectionSettings().sections;
  const from = current.find((s) => s.key === key), to = current.find((s) => s.key === target);
  if (!from) throw new Error('That section does not exist, or is already retired.');
  if (!from.added) throw new Error(`${from.label} is one of the four original sections. It can be renamed, not retired.`);
  if (!to || to.key === from.key) throw new Error('Choose the section that takes its place.');
  const need = requiresArea(to.key);
  const categories: CategoryMove[] = [{ key: '', label: 'No category' }, ...(from.areas ?? [])].map((a) => {
    const same = a.key && to.areas?.some((x) => x.key === a.key);
    const chosen = choices[a.key] && visibleAreas(to).some((x) => x.key === choices[a.key]) ? choices[a.key] : '';
    return { from: a.key, fromLabel: a.label, to: same ? a.key : need ? chosen : '', choose: need && !same };
  });
  const areas = Object.fromEntries(categories.map((c) => [c.from, c.to]));
  const stories = storyRows(key), drafts = draftRows(key);
  const item = (r: Row): MovedItem => ({ id: r.id, title: r.title, status: r.status, primary: r.section === key });
  const revisions = (getDb().prepare('SELECT payload FROM draft_revisions WHERE instr(payload, ?) > 0').all(`"${key}"`) as { payload: string }[]).filter((r) => {
    try { const f = (JSON.parse(r.payload) as { fields?: { section?: string; additionalSections?: string[] } }).fields; return f?.section === key || !!f?.additionalSections?.includes(key); } catch { return false; }
  }).length;
  const blocks = storedBlocks();
  const move = railMove(blocks, key, to.key);
  const rails = move.mine.map(() => ({ removed: move.removeMine, replacesHidden: move.takesOver }));
  const holders = getDb().prepare('SELECT u.id, u.name FROM users u JOIN user_sections s ON s.user_id = u.id WHERE s.section = ? ORDER BY lower(u.name), u.id').all(key) as { id: number; name: string }[];
  const editors = holders.map((u) => ({ ...u, keeps: (getDb().prepare('SELECT section FROM user_sections WHERE user_id = ? AND section <> ?').all(u.id, key) as { section: string }[]).map((r) => current.find((s) => s.key === r.section)?.label).filter((l): l is string => !!l) }));
  // What the scheduler will check, as it will be: the rights of the person who set each schedule and of the last person
  // to change the draft since, without the retired section. A draft whose live story moves counts even if it does not.
  const scheduled = (getDb().prepare(`SELECT d.id, d.title, d.section, d.publish_at_by, d.publish_fail_count, (SELECT s.section FROM stories s WHERE s.slug = d.slug) AS live, d.slug
      FROM drafts d WHERE d.publish_at IS NOT NULL AND d.status IN ('new', 'in_review') AND (d.section = ? OR ? IN (SELECT value FROM json_each(d.additional_sections)) OR ? IN (SELECT value FROM json_each(d.extra_sections))
        OR EXISTS (SELECT 1 FROM stories s WHERE s.slug = d.slug AND s.section = ?)) ORDER BY d.id`).all(key, key, key, key) as { id: number; title: string; section: string; publish_at_by: number | null; publish_fail_count: number; live: string | null; slug: string | null }[]).map((d) => {
    const section = d.section === key ? to.key : d.section;
    const live = d.live === null ? undefined : d.live === key ? to.key : d.live;
    const found = d.publish_at_by === null ? null : loadActor(d.publish_at_by), at = loadDraftItem(d.id);
    const owner = found ? withoutSection(found, key) : null;
    const ownerMay = !!owner && !!at && can(owner, 'draft.publish', { ...at, section }) && (live === undefined || can(owner, 'story.edit', storyItem(d.slug, live)));
    const stops = d.publish_fail_count >= MAX_FAILURES ? 'stopped' as const : !ownerMay ? 'owner' as const : lastChangeBlocks(d.id, { retired: key, section, live }) ? 'changed' as const : null;
    return { id: d.id, title: d.title, stops };
  });
  const menuRow = getDb().prepare('SELECT items FROM site_navigation WHERE id=1').get() as { items: string } | undefined;
  let menu: string[] = [];
  try { menu = (JSON.parse(menuRow?.items ?? '[]') as { label: string; href: string }[]).filter((i) => i.href === `/${key}` || i.href.startsWith(`/${key}/`)).map((i) => i.label); } catch { /* no readable menu */ }
  const approvals = drafts.filter((d) => d.section === key && d.review_state === 'approved' && d.review_version === d.updated_at && (d.status === 'new' || d.status === 'in_review')).length;
  // Only what is stored: the categories the administrator picks on the same page are not a change under their feet.
  const shown = {
    version: currentVersion(), from: addedJson(from), to: addedJson(to),
    stories: stories.map((r) => [r.id, r.rev]), drafts: drafts.map((r) => [r.id, r.updated_at, r.section, r.area, r.additional_sections, r.extra_sections, r.publish_at, r.status]),
    revisions, rails, editors, menu, scheduled, approvals,
  };
  return {
    from, to, categories, missing: categories.filter((c) => c.choose && !c.to),
    stories: stories.map(item), drafts: drafts.map(item), revisions, approvals, scheduled, rails, editors, menu,
    fingerprint: createHash('sha256').update(JSON.stringify(shown)).digest('hex'),
  };
}

/**
 * Retire `key` into `target`, exactly as the preview with this fingerprint showed it ('changed' when anything differs
 * now). Story and draft times are left alone: nothing about the story itself changed, so lists, feeds, an open editor
 * tab's version and an approval all stand. Old addresses and old keys are read as the replacement from then on.
 */
export function retireSection(key: string, target: string, choices: Record<string, string>, fingerprint: string, expected: number, userId: number, ip: string): 'retired' | 'changed' | 'conflict' {
  holdForTest();
  forgetSections();
  const result = tx((): 'retired' | 'changed' | 'conflict' => {
    if (!mayRetireSections(loadActor(userId))) throw new Error('You don’t have permission to do that.');
    if (currentVersion() !== expected) return 'conflict';
    const plan = planRetirement(key, target, choices);
    if (plan.fingerprint !== fingerprint) return 'changed';
    if (plan.missing.length) throw new Error('Choose a category for each one listed.');
    const db = getDb(), to = plan.to.key;
    const areas = Object.fromEntries(plan.categories.map((c) => [c.from, c.to]));
    const story = db.prepare('UPDATE stories SET section=?, area=?, additional_sections=?, extra_sections=?, rev=rev+1 WHERE id=?');
    for (const r of storyRows(key)) {
      const next = moved(r, key, to, areas);
      story.run(next.section, next.area || null, ...splitAdditionalSections(next.list), r.id);
      carryLinkRevs(db, r.slug!, r.rev!); // an Undo of "link existing stories" still works afterwards
    }
    const draft = db.prepare('UPDATE drafts SET section=?, area=?, additional_sections=?, extra_sections=? WHERE id=?');
    for (const r of draftRows(key)) {
      const next = moved(r, key, to, areas);
      const [builtIn, extra] = splitAdditionalSections(next.list);
      draft.run(next.section, next.area, builtIn, r.extra_sections === null ? null : extra, r.id);
    }
    const layout = layoutRow();
    if (layout && plan.rails.length) {
      const blocks = storedBlocks();
      const move = railMove(blocks, key, to);
      const kept = blocks.filter((b) => !(move.removeMine && railsFor([b], key).length) && !(move.takesOver && railsFor([b], to).length));
      const next = kept.map((b) => (railsFor([b], key).length ? { ...b, section: to } : b));
      db.prepare('UPDATE homepage_layout SET version=version+1, blocks=?, updated_at=? WHERE id=1').run(JSON.stringify(next), Date.now());
    }
    // Nobody gains the replacement: the assignment simply goes, and the preview named the people.
    db.prepare('DELETE FROM user_sections WHERE section=?').run(key);
    // Earlier retirements that led here now lead straight to the replacement, so there is never a chain.
    for (const earlier of addedRows().filter((r) => r.replaced_by === key)) {
      let map: Record<string, string> = {};
      try { map = JSON.parse(earlier.area_map ?? '{}') as Record<string, string>; } catch { /* rebuilt from this map */ }
      db.prepare('UPDATE added_sections SET replaced_by=?, area_map=? WHERE key=?').run(to, JSON.stringify(Object.fromEntries(Object.entries(map).map(([k, v]) => [k, areas[v] ?? '']))), earlier.key);
    }
    db.prepare('UPDATE added_sections SET retired_at=?, replaced_by=?, area_map=? WHERE key=?').run(Date.now(), to, JSON.stringify(areas), key);
    writeSettings(expected + 1);
    audit('sections.retire', { userId, target: 'site:sections', detail: { key, replacement: to, version: expected + 1, stories: plan.stories.length, drafts: plan.drafts.length, rails: plan.rails.length, assignments: plan.editors.length, scheduled: plan.scheduled.length }, ip });
    return 'retired';
  });
  if (result === 'retired') { forgetSections(); invalidateStories(); }
  return result;
}
