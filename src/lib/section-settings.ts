// The rules for the editable section definitions (issue #187): what a stored row means, and what may be saved.
// Pure (no database), so tests can import it directly. `sections.ts` reads the row; `section-store.ts` saves it.
import { placeWords, type Organization } from './organization-rules.ts';
import { DEFAULT_SECTIONS, SECTION_KEYS, type Area, type Section, type SectionKey } from './site.ts';

export const SECTION_LIMITS = { label: 40, short: 20, blurb: 200, areaLabel: 40, areaKey: 40, areas: 20 } as const;
/** Words a new category's web address key may never be: routes, paging and retired section keys. */
export const RESERVED_AREA_KEYS: readonly string[] = ['page', 'all', 'none', 'new', 'index', 'add', 'feed', 'rss', 'sitemap', 'stories', 'story', 'admin', 'api', 'media', 'images', 'submit', 'search', 'confirm', 'issues', 'authors', 'churches', 'topics', 'series', 'groups', 'language', 'pages', 'announcements', 'columns', '404'];

const AREA_KEY = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const isAreaKey = (v: unknown): v is string => typeof v === 'string' && v.length <= SECTION_LIMITS.areaKey && AREA_KEY.test(v) && v !== 'page';
// Control characters, line breaks and the invisible or direction-changing characters that would make two labels look alike.
const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/;

/** One line of plain text: spaces collapsed and trimmed. null when it is empty, too long or holds unsafe characters. */
export function cleanSectionText(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const v = value.replace(/\s+/g, ' ').trim();
  return v && v.length <= max && !UNSAFE.test(v) ? v : null;
}
/** Two labels are the same when only case, spacing or width differ. */
export const labelIdentity = (v: string) => v.normalize('NFKC').replace(/\s+/g, '').toLowerCase();

/** A section whose categories are required by default (News, Youth). Elsewhere a category is optional. */
export const requiresArea = (sectionKey: string): boolean => !!DEFAULT_SECTIONS.find((s) => s.key === sectionKey)?.areas;
export const defaultSection = (sectionKey: string): Section | undefined => DEFAULT_SECTIONS.find((s) => s.key === sectionKey);
export const visibleAreas = (section: Section | undefined): Area[] => (section?.areas ?? []).filter((a) => !a.hidden);

const record = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
/** What a stored row of added_sections means. Lenient, like readableSections: a usable category is never dropped. */
export function readableAdded(key: string, raw: string): Section {
  let r: Record<string, unknown> = {};
  try { r = record(JSON.parse(raw)); } catch { /* the key names it */ }
  const areas: Area[] = [];
  for (const item of Array.isArray(r.areas) ? r.areas : []) {
    const a = record(item);
    if (!isAreaKey(a.key) || areas.some((x) => x.key === a.key)) continue;
    areas.push({ key: a.key, label: cleanSectionText(a.label, SECTION_LIMITS.areaLabel) ?? titleFromKey(a.key), ...(a.hidden === true ? { hidden: true } : {}) });
  }
  const areaRequired = r.areaRequired === true && areas.length > 0;
  if (areaRequired && !areas.some((a) => !a.hidden)) areas.forEach((a) => { delete a.hidden; });
  const label = cleanSectionText(r.label, SECTION_LIMITS.label) ?? titleFromKey(key);
  return {
    key, label,
    short: cleanSectionText(r.short, SECTION_LIMITS.short) ?? label.slice(0, SECTION_LIMITS.short).trim(),
    blurb: cleanSectionText(r.blurb, SECTION_LIMITS.blurb) ?? label,
    ...(areas.length ? { areas } : {}),
    submittable: r.submittable === true,
    added: true, areaRequired,
  };
}
const titleFromKey = (key: string) => key.split('-').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ').slice(0, SECTION_LIMITS.areaLabel);

/**
 * What a stored value means. Lenient: every bad part falls back to the default, a category with a usable key is never
 * dropped (stories may be filed under it) and a default category is never lost. Anything unreadable is the defaults.
 */
export function readableSections(raw: string): readonly Section[] {
  let list: unknown;
  try { list = record(JSON.parse(raw)).sections; } catch { return DEFAULT_SECTIONS; }
  if (!Array.isArray(list)) return DEFAULT_SECTIONS;
  const stored = new Map<string, Record<string, unknown>>();
  for (const item of list) {
    const r = record(item);
    if (typeof r.key === 'string' && (SECTION_KEYS as readonly string[]).includes(r.key) && !stored.has(r.key)) stored.set(r.key, r);
  }
  const order = [...stored.keys(), ...SECTION_KEYS.filter((k) => !stored.has(k))] as SectionKey[];
  const taken = new Set<string>(SECTION_KEYS.filter((k) => !defaultSection(k)!.areas?.some((a) => a.key === k)));
  const out = order.map((key): Section => {
    const base = defaultSection(key)!, r = stored.get(key) ?? {};
    const areas: Area[] = [];
    for (const item of Array.isArray(r.areas) ? r.areas : []) {
      const a = record(item);
      const isDefault = base.areas?.some((d) => d.key === a.key);
      if (!isAreaKey(a.key) || areas.some((x) => x.key === a.key) || (!isDefault && taken.has(a.key))) continue;
      const label = cleanSectionText(a.label, SECTION_LIMITS.areaLabel) ?? base.areas?.find((d) => d.key === a.key)?.label ?? titleFromKey(a.key);
      areas.push({ key: a.key, label, ...(a.hidden === true ? { hidden: true } : {}) });
    }
    for (const d of base.areas ?? []) if (!areas.some((a) => a.key === d.key)) areas.push({ ...d });
    areas.forEach((a) => taken.add(a.key));
    // A section that needs a category always offers one.
    if (base.areas && !areas.some((a) => !a.hidden)) areas.forEach((a) => { delete a.hidden; });
    const section: Section = {
      key,
      label: cleanSectionText(r.label, SECTION_LIMITS.label) ?? base.label,
      short: cleanSectionText(r.short, SECTION_LIMITS.short) ?? base.short,
      blurb: cleanSectionText(r.blurb, SECTION_LIMITS.blurb) ?? base.blurb,
      ...(areas.length ? { areas } : {}),
      submittable: typeof r.submittable === 'boolean' ? r.submittable : base.submittable,
    };
    return section;
  });
  return out.some((s) => s.submittable) ? out : out.map((s) => ({ ...s, submittable: defaultSection(s.key)!.submittable }));
}

/** Sections nobody can submit to without JavaScript: that form is built ahead of time and offers only the built-in categories. */
export const noScriptDeadEnds = (list: readonly Section[]): Section[] =>
  list.filter((s) => !s.added && s.submittable && requiresArea(s.key) && !visibleAreas(s).some((a) => defaultSection(s.key)!.areas!.some((d) => d.key === a.key)));

/** True when this section still carries the built-in name, so built-in wording that names it is in use. */
export const carriesDefaultName = (section: Section): boolean => {
  if (section.added) return false;
  const was = defaultSection(section.key);
  return !!was && section.label === was.label && section.short === was.short;
};

/** A section as posted: a new category has no key yet. */
export interface SectionInput { key: string; label: string; short: string; blurb: string; submittable: boolean; areas: { key: string; label: string; hidden: boolean }[] }

export const keyFromName = (name: string) => name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[’']/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, SECTION_LIMITS.areaKey - 4).replace(/-+$/g, '') || 'category';

/**
 * The strict check before saving. Throws a sentence a person can act on. `current` is what is saved now: every category in
 * it must still be there (they are hidden, never removed, so a key is never reused). A new category gets its key from its
 * name, once; `isTaken` says whether some other address already uses a word.
 */
export function normalizeSections(input: readonly SectionInput[], current: readonly Section[], isTaken: (key: string) => boolean = () => false): Section[] {
  const have = current.map((s) => s.key);
  if (input.length !== have.length || !have.every((k) => input.filter((s) => s.key === k).length === 1)) throw new Error('The form does not hold every section. Reload the page.');
  const used = new Set<string>([...RESERVED_AREA_KEYS, ...SECTION_KEYS, ...have, ...current.flatMap((s) => (s.areas ?? []).map((a) => a.key))]);
  const labels = new Map<string, string>(), shorts = new Map<string, string>();
  const text = (value: string, max: number, what: string) => {
    const v = cleanSectionText(value, max);
    if (v === null) throw new Error(`${what} must be one line of plain text, 1 to ${max} characters.`);
    return v;
  };
  const unique = (seen: Map<string, string>, value: string, what: string) => {
    const id = labelIdentity(value), other = seen.get(id);
    if (other !== undefined) throw new Error(`${what} “${value}” is used twice. Each needs its own name (capital letters and spaces don’t make a difference).`);
    seen.set(id, value);
  };
  const out = input.map((raw): Section => {
    const key = raw.key, now = current.find((s) => s.key === key)!, name = now.label;
    const required = now.areaRequired ?? requiresArea(key);
    const label = text(raw.label, SECTION_LIMITS.label, `The name of ${name}`);
    const short = text(raw.short, SECTION_LIMITS.short, `The short name of ${name}`);
    const blurb = text(raw.blurb, SECTION_LIMITS.blurb, `The description of ${name}`);
    unique(labels, label, 'The section name');
    unique(shorts, short, 'The short name');
    const have = now.areas ?? [];
    for (const a of have) if (!raw.areas.some((x) => x.key === a.key)) throw new Error(`A category of ${label} is missing from the form. Categories are hidden, never removed. Reload the page.`);
    const names = new Map<string, string>(), keys = new Set<string>();
    const areas: Area[] = [];
    for (const a of raw.areas) {
      if (!a.key && !a.label.trim()) continue; // an empty new row
      const areaLabel = text(a.label, SECTION_LIMITS.areaLabel, `A category name in ${label}`);
      unique(names, areaLabel, `In ${label}, the category name`);
      let areaKey = a.key;
      if (areaKey) {
        if (!have.some((x) => x.key === areaKey) || keys.has(areaKey)) throw new Error(`The form holds a category ${label} does not have. Reload the page.`);
      } else {
        const base = keyFromName(areaLabel);
        areaKey = base;
        for (let n = 2; used.has(areaKey) || isTaken(areaKey); n++) areaKey = `${base}-${n}`;
        used.add(areaKey);
      }
      keys.add(areaKey);
      areas.push({ key: areaKey, label: areaLabel, ...(a.hidden ? { hidden: true } : {}) });
    }
    if (areas.length > SECTION_LIMITS.areas) throw new Error(`${label} can have at most ${SECTION_LIMITS.areas} categories.`);
    if (required && !areas.some((a) => !a.hidden)) throw new Error(`${label} needs at least one category that is not hidden.`);
    return { key, label, short, blurb, ...(areas.length ? { areas } : {}), submittable: !!raw.submittable, ...(now.added ? { added: true, areaRequired: required } : {}) };
  });
  if (!out.some((s) => s.submittable)) throw new Error('Keep at least one section open to submissions from the public.');
  return out;
}

/** One canonical form of a definitions list, for comparing. */
export const sectionsJson = (list: readonly Section[]) => JSON.stringify({ sections: list.map((s) => ({ key: s.key, label: s.label, short: s.short, blurb: s.blurb, submittable: s.submittable, areas: (s.areas ?? []).map((a) => ({ key: a.key, label: a.label, hidden: !!a.hidden })) })) });

const KNOWN_FIELDS = ['key', 'label', 'short', 'blurb', 'areas', 'submittable'];
/** The stored sections this version has no definition for (a newer version added them), with their place in the list. */
function unknownStored(raw: string | undefined): { at: number; item: Record<string, unknown> }[] {
  let list: unknown;
  try { list = record(JSON.parse(raw ?? '')).sections; } catch { return []; }
  return (Array.isArray(list) ? list : []).flatMap((value, at) => {
    const item = record(value);
    return typeof item.key === 'string' && !(SECTION_KEYS as readonly string[]).includes(item.key) ? [{ at, item }] : [];
  });
}
export const unknownSectionKeys = (raw: string | undefined): string[] => unknownStored(raw).map((u) => u.item.key as string);

/**
 * What a save stores: sectionsJson(next), plus everything already stored that this version does not know (whole sections,
 * and extra fields of the sections it does know). With nothing unknown stored the text is exactly sectionsJson(next).
 */
export function sectionsJsonKeeping(raw: string | undefined, next: readonly Section[]): string {
  let before: Record<string, unknown> = {};
  try { before = record(JSON.parse(raw ?? '')); } catch { /* nothing readable to keep */ }
  const old = (Array.isArray(before.sections) ? before.sections : []).map(record);
  const list: Record<string, unknown>[] = (JSON.parse(sectionsJson(next)) as { sections: Record<string, unknown>[] }).sections.map((s) => ({
    ...s,
    ...Object.fromEntries(Object.entries(old.find((o) => o.key === s.key) ?? {}).filter(([name]) => !KNOWN_FIELDS.includes(name))),
  }));
  for (const { at, item } of unknownStored(raw)) list.splice(Math.min(at, list.length), 0, item);
  const { sections: _replaced, ...rest } = before;
  return JSON.stringify({ ...rest, sections: list });
}

export interface SectionChange { field: string; text: string }
/** What would change, as field names (for the audit log) and sentences (for the person saving). */
export function sectionChanges(from: readonly Section[], to: readonly Section[]): SectionChange[] {
  const out: SectionChange[] = [];
  const order = (l: readonly Section[]) => l.map((s) => s.key).join();
  if (order(from) !== order(to)) out.push({ field: 'order', text: `Section order: ${to.map((s) => s.label).join(', ')}.` });
  for (const s of to) {
    const old = from.find((o) => o.key === s.key)!;
    if (old.label !== s.label) out.push({ field: `${s.key}.label`, text: `“${old.label}” is renamed to “${s.label}”.` });
    if (old.short !== s.short) out.push({ field: `${s.key}.short`, text: `${s.label}: short name “${old.short}” becomes “${s.short}”.` });
    if (old.blurb !== s.blurb) out.push({ field: `${s.key}.blurb`, text: `${s.label}: new description “${s.blurb}”` });
    if (old.submittable !== s.submittable) out.push({ field: `${s.key}.submittable`, text: s.submittable ? `${s.label}: the public can submit to it.` : `${s.label}: closed to submissions from the public.` });
    const before = old.areas ?? [], after = s.areas ?? [];
    for (const a of after) {
      const was = before.find((b) => b.key === a.key);
      if (!was) out.push({ field: `${s.key}.areas`, text: `${s.label}: new category “${a.label}” at /${s.key}/${a.key}/${a.hidden ? ' (hidden)' : ''}. This address is fixed.` });
      else {
        if (was.label !== a.label) out.push({ field: `${s.key}.areas`, text: `${s.label}: category “${was.label}” is renamed to “${a.label}” (its address stays /${s.key}/${a.key}/).` });
        if (!!was.hidden !== !!a.hidden) out.push({ field: `${s.key}.areas`, text: a.hidden ? `${s.label}: category “${a.label}” is hidden from new stories. Stories that have it keep it.` : `${s.label}: category “${a.label}” is offered again.` });
      }
    }
    const kept = (l: typeof after) => l.filter((a) => before.some((b) => b.key === a.key) && after.some((b) => b.key === a.key)).map((a) => a.key).join();
    if (kept(before) !== kept(after)) out.push({ field: `${s.key}.areas`, text: `${s.label}: category order ${after.map((a) => a.label).join(', ')}.` });
  }
  return out;
}

/** The /admin/sections form. Sections come in the order of the repeated `section` field. A typed "new category" box is added as a row. */
export function readSectionsForm(form: FormData, known: readonly string[] = SECTION_KEYS): SectionInput[] {
  const text = (name: string) => { const v = form.get(name); return typeof v === 'string' ? v : ''; };
  const keys = form.getAll('section').filter((k): k is string => typeof k === 'string' && known.includes(k));
  return [...new Set(keys)].map((key) => {
    const areas: SectionInput['areas'] = [];
    for (let i = 0; i < SECTION_LIMITS.areas * 2 && form.has(`areaLabel.${key}.${i}`); i++) {
      areas.push({ key: text(`areaKey.${key}.${i}`), label: text(`areaLabel.${key}.${i}`), hidden: form.has(`areaHidden.${key}.${i}`) });
    }
    const added = text(`new.${key}`).trim();
    if (added) areas.push({ key: '', label: added, hidden: false });
    return { key, label: text(`label.${key}`), short: text(`short.${key}`), blurb: text(`blurb.${key}`), submittable: form.has(`submittable.${key}`), areas };
  });
}

export const sectionInputs = (list: readonly Section[]): SectionInput[] => list.map((s) => ({ key: s.key, label: s.label, short: s.short, blurb: s.blurb, submittable: s.submittable, areas: (s.areas ?? []).map((a) => ({ key: a.key, label: a.label, hidden: !!a.hidden })) }));

/** A description as readers see it: the built-in one says "conference" and "church" the organization's way, a written one is as typed. */
export const saidBlurb = (s: { key: string; blurb: string }, org: Organization): string =>
  (s.blurb === DEFAULT_SECTIONS.find((d) => d.key === s.key)?.blurb ? placeWords(s.blurb, org) : s.blurb);
/** The built-in descriptions, for the pages built ahead of time. */
export const builtInBlurbs = (): string[] => DEFAULT_SECTIONS.map((s) => s.blurb);
