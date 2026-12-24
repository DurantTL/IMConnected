// Pure rules for bylines and profile addresses (issue #184). No imports, so the server, the browser and the tests share them.

/** Characters nobody can see, as the profile names have them removed: two names that look the same are the same name. */
const INVISIBLE = /[\u00AD\u200B\u200E\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/g;

/** A name as compared: canonical Unicode (so "é" typed two ways is one name), nothing invisible and no spaces at the ends. Case matters. */
export const bylineKey = (name: string): string => name.replace(INVISIBLE, '').normalize('NFC').trim();

/** Is the typed byline one of these names? This, not the stored id alone, is what lets a byline link to a profile. */
export function sameByline(typed: string, names: readonly string[]): boolean {
  const key = bylineKey(typed);
  return key !== '' && names.some((n) => bylineKey(n) === key);
}

const LETTERS: Record<string, string> = { ø: 'o', ł: 'l', đ: 'd', ð: 'd', þ: 'th', æ: 'ae', œ: 'oe', ß: 'ss', ı: 'i' };

/** An address from a name: accents removed, ascii only, at most 60 characters. A name with nothing usable becomes "author". */
export function profileSlugBase(name: string, fallback: string): string {
  return name
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[øłđðþæœßı]/g, (c) => LETTERS[c])
    .replace(/[’']/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/, '') || fallback;
}

export const PROFILE_SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
export const validProfileSlug = (slug: string | undefined): slug is string => !!slug && slug.length <= 80 && PROFILE_SLUG.test(slug);
