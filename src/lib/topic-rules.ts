// Pure rules for topics and story series (issue #190). Only byline.ts is imported, so server, browser and tests share them.
import { bylineKey } from './byline.ts';

export const TOPICS_MAX = 5;
export const PART_MAX = 99;
export const TAG_LIMITS = { name: 80, description: 600 };

/** A name as compared: case, spacing and Unicode form make no second topic or series. */
export const tagNameKey = (name: string): string => bylineKey(name).normalize('NFKC').toUpperCase().toLowerCase().replace(/\s+/g, '').normalize('NFKC');

/** The ids in a stored or posted value (a JSON array, a comma list or an array): positive whole numbers, once each, in order. */
export function tagIds(value: unknown): number[] {
  let list: unknown = value;
  if (typeof value === 'string') {
    if (value.startsWith('[')) { try { list = JSON.parse(value); } catch { return []; } }
    else list = value.split(',');
  }
  if (!Array.isArray(list)) return [];
  const ids = list.map((v) => (typeof v === 'number' ? v : /^[1-9]\d{0,11}$/.test(String(v)) ? Number(v) : 0)).filter((n) => Number.isSafeInteger(n) && n > 0);
  return [...new Set(ids)].sort((a, b) => a - b);
}

/** A part number as typed: 1 to 99, null for a blank box, undefined for anything else. */
export function partNumber(value: string): number | null | undefined {
  const v = value.trim();
  if (!v) return null;
  return /^[1-9]\d?$/.test(v) ? Number(v) : undefined;
}
