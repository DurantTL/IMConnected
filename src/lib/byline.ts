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

// Letters of other alphabets that look like Latin ones, in lower case.
const CONFUSABLE: Record<string, string> = { а: 'a', в: 'b', е: 'e', к: 'k', м: 'm', н: 'h', о: 'o', р: 'p', с: 'c', т: 't', у: 'y', х: 'x', і: 'i', ј: 'j', ѕ: 's', ԁ: 'd', ԛ: 'q', ԝ: 'w', һ: 'h', α: 'a', β: 'b', ε: 'e', ι: 'i', κ: 'k', ν: 'v', ο: 'o', ρ: 'p', τ: 't', υ: 'u', χ: 'x', ɡ: 'g' };
const UNSEEN = /[\p{Default_Ignorable_Code_Point}\p{Cf}]/gu;

/**
 * What a name looks like to a reader: no accents, nothing invisible, look-alike letters as Latin ones. Only for warning a
 * reviewer (issue #219); it never decides what links.
 */
export function lookalikeKey(name: string): string {
  return name.replace(UNSEEN, '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/[^\u0000-\u007f]/gu, (c) => CONFUSABLE[c] ?? LETTERS[c] ?? c).replace(/[’']/g, "'").replace(/\s+/g, ' ').trim();
}
export const hasUnseenCharacters = (name: string): boolean => name.search(UNSEEN) !== -1;
export const mixesAlphabets = (name: string): boolean => [/\p{Script=Latin}/u, /\p{Script=Cyrillic}/u, /\p{Script=Greek}/u, /\p{Script=Armenian}/u, /\p{Script=Cherokee}/u].filter((re) => re.test(name)).length > 1;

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
