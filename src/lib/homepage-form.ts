// Reading the home page layout form (issue #155, #192). /admin/homepage and its preview (/admin/homepage/preview) read the same
// fields, so the rules live here: key.<i>, visible.<i> and section.<i> per block, and the front page design.
import { isRailKey, type HomepageBlock } from './homepage-layout.ts';

export const HOMEPAGE_FORM_MAX_BLOCKS = 30;

/** The blocks in a submitted form, in order (unchecked "Show" boxes are hidden blocks). Not validated: callers normalize. */
export function readHomepageBlocks(form: FormData): HomepageBlock[] {
  const blocks: HomepageBlock[] = [];
  for (let i = 0; i < HOMEPAGE_FORM_MAX_BLOCKS; i++) {
    const key = form.get(`key.${i}`);
    if (key === null) continue;
    if (typeof key !== 'string') throw new Error('Each home page block needs a key.');
    const section = form.get(`section.${i}`);
    blocks.push({ key, visible: form.has(`visible.${i}`), ...(isRailKey(key) ? { section: typeof section === 'string' ? section : '' } : {}) });
  }
  return blocks;
}

/** The submitted design, or `fallback` when the form carries none (an older form keeps the stored design). Not validated. */
export const readHomepageDesignField = (form: FormData, fallback: string): unknown => form.has('design') ? form.get('design') : fallback;
