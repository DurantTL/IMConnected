// Pure rules for page addresses (issue #189): /pages/<slug>/. Safe in the browser and in tests.
import { profileSlugBase } from './byline';

export const PAGE_SLUG_MAX = 60;
const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
/** Words kept back so a page address can never be taken for a part of the site or a later route under /pages/. */
export const RESERVED_PAGE_SLUGS = ['404', '500', 'admin', 'api', 'edit', 'index', 'media', 'new', 'page', 'pages', 'preview'];

/** An address from what was typed (or the title): accents removed, ascii, hyphens. '' when nothing usable is left. */
export const pageSlugFrom = (text: string): string => profileSlugBase(text, '');
export const validPageSlug = (slug: unknown): slug is string => typeof slug === 'string' && slug.length <= PAGE_SLUG_MAX && SLUG.test(slug);
