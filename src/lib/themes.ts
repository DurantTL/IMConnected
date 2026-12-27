// Color themes (issue #196): the fixed list and the rules. Pure and import-free, so the test reads it directly.
// The color VALUES live only in src/styles/global.css (the `[data-theme=…]` token blocks); there is no free color picker.
import { designAttrs, designHead, readDesign, type Design } from './site-design.ts';

export const THEME_KEYS = ['current', 'wheat', 'cedar', 'brick'] as const;
export type ThemeKey = (typeof THEME_KEYS)[number];
export const DEFAULT_THEME: ThemeKey = 'current';

export const THEME_INFO: Record<ThemeKey, { label: string; note: string }> = {
  current: { label: 'Current', note: 'Teal and mint, the colors the site has today.' },
  wheat: { label: 'Wheat', note: 'A warm, muted gold. It sits easily beside indoor photos and flyers with yellow or cream in them.' },
  cedar: { label: 'Cedar', note: 'A deep evergreen with soft sage. Quiet beside outdoor photos, camp and Pathfinder pictures.' },
  brick: { label: 'Brick', note: 'A soft red clay, like an older church building. Warm beside portraits and group photos.' },
};

/** `design`: fonts and styles (issue #282), left out entirely for today's look. */
export interface Appearance { version: number; theme: ThemeKey; sectionAccents: boolean; design?: Design }
export const defaultAppearance = (): Appearance => ({ version: 0, theme: DEFAULT_THEME, sectionAccents: false });

/** The stored row (or the one a page is stamped with) as an appearance. */
export function appearanceOf(r: { version: number; theme: string; section_accents: number; design?: string }): Appearance {
  const { design } = readDesign(r.design);
  return { version: r.version, theme: readableTheme(r.theme), sectionAccents: r.section_accents === 1, ...(Object.keys(design).length ? { design } : {}) };
}

const isTheme = (v: unknown): v is ThemeKey => typeof v === 'string' && (THEME_KEYS as readonly string[]).includes(v);
/** For saving: anything that is not exactly a known theme is refused. */
export function normalizeTheme(v: unknown): ThemeKey {
  if (!isTheme(v)) throw new Error('Choose one of the listed color themes.');
  return v;
}
/** For reading: anything unknown is the Current theme. */
export const readableTheme = (v: unknown): ThemeKey => (isTheme(v) ? v : DEFAULT_THEME);

/** The attributes of <html>. Current without section accents has none, so those pages are exactly as they always were. */
export function appearanceAttrs(a: Pick<Appearance, 'theme' | 'sectionAccents' | 'design'>): Record<string, string> {
  return {
    ...(a.theme === DEFAULT_THEME ? {} : { 'data-theme': a.theme }),
    ...(a.sectionAccents ? { 'data-section-accents': 'on' } : {}),
    ...designAttrs(a.design),
  };
}

/** Put the same attributes (and a site design's stylesheets) on an already rendered (prerendered) page. Returns null when there is nothing to add or no <html> tag. */
export function stampHtml(html: string, a: Pick<Appearance, 'theme' | 'sectionAccents' | 'design'>): string | null {
  const attrs = Object.entries(appearanceAttrs(a)).map(([k, v]) => ` ${k}="${v}"`).join('');
  if (!attrs) return null;
  const tag = /<html\b[^>]*/i.exec(html);
  return tag ? designHead(html.slice(0, tag.index + tag[0].length) + attrs + html.slice(tag.index + tag[0].length), a.design) : null;
}
