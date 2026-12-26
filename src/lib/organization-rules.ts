// The rules for the organization details (issue #255). Pure and safe in the browser: the defaults are in site.ts, the
// saved row is read and written by organization.ts. Every value is one line of plain text, stored raw and escaped where
// it is shown.
import { SITE } from './site.ts';
import { navigationHref } from './site-navigation.ts';

export type Organization = typeof SITE;
export const DEFAULT_ORGANIZATION: Readonly<Organization> = SITE;
export type OrganizationKey = keyof Organization;

/** In the order they are shown, with the longest each may be. */
export const ORGANIZATION_FIELDS: readonly { key: OrganizationKey; label: string; max: number; optional?: true; added?: true }[] = [
  { key: 'name', label: 'Site name', max: 40 },
  { key: 'tagline', label: 'Tagline', max: 100 },
  { key: 'description', label: 'Description', max: 240 },
  { key: 'publisher', label: 'Publisher', max: 100 },
  { key: 'publisherUrl', label: 'Publisher web address', max: 200 },
  { key: 'contactEmail', label: 'Contact email', max: 254 },
  { key: 'timeZone', label: 'Time zone', max: 64 },
  { key: 'placeOne', label: 'One place is called', max: 30 },
  { key: 'placeMany', label: 'Several places are called', max: 30 },
  // `added`: a form opened before the field existed does not post it, and keeps what is saved. Area served is also the
  // header's edition label, so it is no longer than one may be.
  { key: 'areaServed', label: 'Area served', max: 40, optional: true, added: true },
  { key: 'orgWord', label: 'What the organization is called', max: 30, added: true },
];

/** The zones offered: what this runtime knows, and UTC. */
export const timeZones = (): string[] => [...new Set([...Intl.supportedValuesOf('timeZone'), 'UTC'])].sort();
/** A zone this runtime can use (lenient: a saved name it no longer lists still works). Safe inside a script string. */
export function usableZone(v: unknown): v is string {
  if (typeof v !== 'string' || !/^[A-Za-z][A-Za-z0-9_+\-/]{0,63}$/.test(v)) return false;
  try { new Intl.DateTimeFormat('en-US', { timeZone: v }); return true; } catch { return false; }
}

// Plain address only, as the header and footer's contact email.
export const EMAIL = /^[A-Za-z0-9._+-]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+$/;
// Control, line and invisible format characters (the joiners real text needs are kept).
const HIDDEN = /(?![\u200C\u200D])[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

/** The address in the one form the header, footer and menu accept and store (their own rule), or null. */
function publisherHref(value: string): string | null {
  try {
    const typed = value.replace(/^https:/i, 'https:'), href = navigationHref(typed);
    if (!/^https:\/\//.test(typed) || !new URL(href).hostname.includes('.')) return null;
    return /^https:\/\/[^/?#]+\/$/.test(href) && !typed.endsWith('/') ? href.slice(0, -1) : href;
  } catch { return null; }
}

/** Why a value is refused, or '' when it is fine. `value` is already trimmed; `zone` is the saved time zone. */
function problem(key: OrganizationKey, label: string, max: number, value: string, zone = ''): string {
  if (!value) return ORGANIZATION_FIELDS.find((f) => f.key === key)?.optional ? '' : `${label} cannot be empty.`;
  if (!value.isWellFormed() || HIDDEN.test(value)) return `${label} must be one line of plain text.`;
  if (value.length > max) return `${label} must be at most ${max} characters.`;
  if (key === 'orgWord' && !/^\p{L}[\p{L}\p{M}'’ -]*$/u.test(value)) return `${label} must be a word or short phrase in letters, such as union or school.`;
  if (key === 'contactEmail' && !EMAIL.test(value)) return 'Contact email must be an email address like name@example.org.';
  // A saved zone this runtime no longer lists (it renames some) may stay.
  if (key === 'timeZone' && !timeZones().includes(value) && !(value === zone && usableZone(value))) return 'Choose a time zone from the list.';
  if (key === 'publisherUrl') {
    const href = publisherHref(value);
    if (!href || href.length > max || value.includes('`')) {
      return 'Publisher web address must be a full address starting with https://, such as https://example.org, and not one under /admin or /api.';
    }
  }
  return '';
}

/** Strict, for a save: every field, trimmed, or the first reason it is refused. */
export function normalizeOrganization(input: Record<string, unknown>, zone = ''): { ok: true; value: Organization } | { ok: false; error: string; field: OrganizationKey } {
  const value = {} as Organization;
  for (const f of ORGANIZATION_FIELDS) {
    const v = typeof input[f.key] === 'string' ? (input[f.key] as string).trim() : '';
    const error = problem(f.key, f.label, f.max, v, zone);
    if (error) return { ok: false, error, field: f.key };
    value[f.key] = f.key === 'publisherUrl' ? publisherHref(v)! : v;
  }
  return { ok: true, value };
}

/** Lenient, for reading: a part that is missing or no good is the default; an unreadable row is all defaults. */
export function readOrganizationRow(config: string | null | undefined): Organization {
  let raw: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(config ?? '{}') as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) raw = parsed as Record<string, unknown>;
  } catch { /* the defaults */ }
  const out = { ...DEFAULT_ORGANIZATION };
  for (const f of ORGANIZATION_FIELDS) {
    const v = typeof raw[f.key] === 'string' ? (raw[f.key] as string).trim() : null;
    if (v !== null && (v || f.optional) && (f.key === 'timeZone' ? usableZone(v) : !problem(f.key, f.label, f.max, v))) out[f.key] = f.key === 'publisherUrl' ? publisherHref(v)! : v;
  }
  return out;
}

export const isDefaultOrganization = (org: Organization): boolean => ORGANIZATION_FIELDS.every((f) => org[f.key] === SITE[f.key]);

const capital = (w: string) => w.replace(/^\p{Ll}/u, (c) => c.toUpperCase());
// No lookbehind here: this file is also in the browser, and Safari before 16.4 refuses a script that has one.
const titleCase = (w: string) => w.replace(/[\p{L}\p{M}'’-]+/gu, (word, at: number) =>
  (at && at + word.length < w.length && /^(?:of|the|and|for|in|de|del|la|y)$/.test(word) ? word : capital(word)));
/** "a union", "an hour", "an SDA Union": by sound, as far as the first letters tell. */
const article = (a: string, word: string) =>
  a + (/^(?:hour|honou?r|honest|heir)/i.test(word) || (/^\p{Lu}{2,}\b/u.test(word) ? /^[AEFHILMNORSX]/ : /^(?!uni(?!n)|eu|one\b|once|us[ae]|ut[ei])[aeiou]/i).test(word) ? 'n' : '');

/**
 * A sentence of the site's own (never anything a person typed) with "church", "churches" and "conference" said the
 * organization's way, keeping the capital, "a"/"an", and not saying the same word twice ("Schools and schools").
 */
export function placeWords(text: string, org: Organization): string {
  const places = org.placeOne !== SITE.placeOne || org.placeMany !== SITE.placeMany, named = org.orgWord !== SITE.orgWord;
  if (!places && !named) return text;
  // "Campus" is lower-cased inside a sentence; several words ("Adventist School") may hold a name and stay as typed.
  const lower = (w: string) => (/^\p{Lu}\p{Ll}[^ ]*$/u.test(w) ? w[0].toLowerCase() + w.slice(1) : w);
  return text
    .replace(/\b(?:([Aa]) )?(?:([Cc])hurch(es)?|([Cc])onference)\b/g, (found, a: string | undefined, c: string | undefined, many: string | undefined, o: string | undefined, at: number) => {
      if (c ? !places : !named) return found;
      // The organization's word is as typed ("Seventh-day Adventist union") where the sentence is lower-case. A capital
      // "Conference" inside a sentence is part of a name ("Across the School District"); at the start it is not.
      const said = c ? (c === 'C' ? (many ? org.placeMany : org.placeOne) : lower(many ? org.placeMany : org.placeOne))
        : o === 'c' ? org.orgWord : at ? titleCase(org.orgWord) : capital(org.orgWord);
      return `${a ? `${article(a, said)} ` : ''}${said}`;
    })
    .replace(/(^|[^\p{L}])(\p{L}+)(?:, | and | or | & )\2(?![\p{L}])/giu, '$1$2');
}

/** "… from across Iowa and Missouri." or, when no area is given, without it. The area is as typed. */
export const fromAcross = (sentence: string, org: Organization): string =>
  `${sentence}${org.areaServed ? ` from across ${org.areaServed.replace(/\.$/, '')}` : ''}.`;
/** The home page's line over the headline; a magazine is not "the magazine story magazine". */
export const storyMagazine = (org: Organization): string =>
  /magazine/i.test(org.orgWord) ? 'The story magazine' : placeWords('The conference story magazine', org);
