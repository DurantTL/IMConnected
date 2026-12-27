// Fonts, styles and style sets of the public site (issue #282, part one). Pure: also read by tests.
// Each choice is one data attribute on <html>; the CSS is public/site-design/site-design.css and the font files beside it,
// linked only when something is chosen. '' always means today's look, which adds nothing at all to a page.
// A new choice needs a field here, rules in the CSS, and a label; the settings screen and tests follow this list.
import { HEAD_FONTS, TEXT_FONTS } from './site-fonts.ts';

/** Raise when public/site-design/site-design.css changes, so a cache never keeps the old one (the test holds them together). */
export const DESIGN_CSS_VERSION = '0fb70b19';

export interface DesignField {
  key: DesignKey;
  /** The <html> attribute, after data-sd-. */
  attr: string;
  label: string;
  group: 'fonts' | 'styles';
  /** value and words; the first is today's ('') */
  options: readonly (readonly [string, string])[];
}
export type DesignKey = 'headFont' | 'textFont' | 'headWeight' | 'headSize' | 'headSpacing' | 'headCaps' | 'card' | 'corners' | 'photoShape' | 'photoFrame' | 'titles' | 'dividers' | 'header' | 'buttons' | 'spacing' | 'background';
/** Only what differs from today's look. */
export type Design = Partial<Record<DesignKey, string>>;

const fontOptions = (fonts: typeof HEAD_FONTS) => [['', 'Today’s lettering'] as const, ...fonts.map((f) => [f.key, f.label] as const)];
export const DESIGN_FIELDS: readonly DesignField[] = [
  { key: 'headFont', attr: 'head', label: 'Headlines', group: 'fonts', options: fontOptions(HEAD_FONTS) },
  { key: 'textFont', attr: 'text', label: 'Text', group: 'fonts', options: fontOptions(TEXT_FONTS) },
  { key: 'headWeight', attr: 'weight', label: 'Headline weight', group: 'fonts', options: [['', 'Today’s'], ['regular', 'Regular'], ['bold', 'Bold'], ['heavy', 'Extra bold']] },
  { key: 'headSize', attr: 'size', label: 'Headline size', group: 'fonts', options: [['', 'Normal'], ['smaller', 'Smaller'], ['larger', 'Larger']] },
  { key: 'headSpacing', attr: 'tracking', label: 'Headline letter spacing', group: 'fonts', options: [['', 'Today’s'], ['tight', 'Tighter'], ['wide', 'Wider']] },
  { key: 'headCaps', attr: 'caps', label: 'Headline capitals', group: 'fonts', options: [['', 'As typed'], ['upper', 'ALL CAPITALS'], ['small', 'Small capitals']] },
  { key: 'card', attr: 'card', label: 'Story cards', group: 'styles', options: [['', 'Today’s'], ['lined', 'Lined'], ['boxed', 'Boxed'], ['plain', 'Plain'], ['block', 'Photo on a color block']] },
  { key: 'corners', attr: 'corners', label: 'Corners', group: 'styles', options: [['', 'Today’s'], ['square', 'Square'], ['soft', 'Soft'], ['round', 'Round']] },
  { key: 'photoShape', attr: 'photo', label: 'Photo shape', group: 'styles', options: [['', 'Today’s'], ['panorama', 'Very wide'], ['wide', 'Wide'], ['standard', 'Standard photo'], ['square', 'Square'], ['tall', 'Tall']] },
  { key: 'photoFrame', attr: 'frame', label: 'Photo frame', group: 'styles', options: [['', 'None'], ['line', 'Thin line'], ['mat', 'White border'], ['shadow', 'Soft shadow'], ['tilt', 'Tilted snapshot']] },
  { key: 'titles', attr: 'titles', label: 'Section titles', group: 'styles', options: [['', 'Today’s'], ['under', 'Line below'], ['rule', 'Line beside'], ['center', 'Centered'], ['box', 'Color block']] },
  { key: 'dividers', attr: 'dividers', label: 'Between parts', group: 'styles', options: [['', 'Today’s'], ['line', 'Thin line'], ['short', 'Short thick line'], ['dots', 'Three dots'], ['zig', 'Zigzag']] },
  { key: 'header', attr: 'header', label: 'Top of the page', group: 'styles', options: [['', 'Today’s'], ['center', 'Centered'], ['white', 'On white'], ['brand', 'In the site color']] },
  { key: 'buttons', attr: 'buttons', label: 'Links and buttons', group: 'styles', options: [['', 'Today’s'], ['pill', 'Pill'], ['outline', 'Outline'], ['under', 'Underlined words'], ['block', 'Solid with a hard shadow']] },
  { key: 'spacing', attr: 'spacing', label: 'Space between parts', group: 'styles', options: [['cozy', 'Cozy'], ['', 'Today’s'], ['airy', 'Airy']] },
  { key: 'background', attr: 'bg', label: 'Page background', group: 'styles', options: [['white', 'White'], ['', 'Today’s paper'], ['tint', 'Light tint of the site color']] },
];
const FIELD = new Map(DESIGN_FIELDS.map((f) => [f.key as string, f]));
export const isOption = (key: string, value: unknown) => typeof value === 'string' && !!FIELD.get(key)?.options.some(([v]) => v === value);

/** Sets fill in the choices; each can still be changed. A set names every non-default choice it makes, and no color. */
export const STYLE_SETS: readonly { key: string; label: string; hint: string; design: Design }[] = [
  { key: 'journal', label: 'Journal', hint: 'News serif, ruled cards, a quiet white page.', design: { headFont: 'newsreader', card: 'lined', corners: 'square', titles: 'under', dividers: 'line', header: 'center', background: 'white' } },
  { key: 'broadsheet', label: 'Broadsheet', hint: 'Newspaper headlines, thin rules, tight columns.', design: { headFont: 'playfair-display', textFont: 'source-serif-4', card: 'lined', corners: 'square', photoShape: 'standard', titles: 'rule', dividers: 'line', header: 'white', buttons: 'outline', spacing: 'cozy', background: 'white' } },
  { key: 'modern', label: 'Modern', hint: 'Open space, round corners, a clean sans.', design: { headFont: 'outfit', textFont: 'work-sans', headWeight: 'bold', headSpacing: 'tight', card: 'plain', corners: 'round', photoShape: 'standard', header: 'white', buttons: 'pill', spacing: 'airy', background: 'white' } },
  { key: 'bold', label: 'Bold', hint: 'Heavy headlines on solid blocks of color.', design: { headFont: 'archivo', textFont: 'libre-franklin', headWeight: 'heavy', headSpacing: 'tight', card: 'block', corners: 'square', titles: 'box', dividers: 'short', header: 'brand', buttons: 'block' } },
  { key: 'poster', label: 'Poster', hint: 'Tall capitals and square photos, like an event wall.', design: { headFont: 'bebas-neue', textFont: 'open-sans', headSize: 'larger', headSpacing: 'wide', card: 'boxed', corners: 'square', photoShape: 'square', titles: 'under', dividers: 'short', header: 'brand', buttons: 'block', background: 'tint' } },
  { key: 'warm', label: 'Warm', hint: 'Soft serif, white photo borders, a gentle tint.', design: { headFont: 'fraunces', textFont: 'nunito', card: 'boxed', corners: 'round', photoShape: 'standard', photoFrame: 'mat', titles: 'center', dividers: 'dots', header: 'center', buttons: 'pill', background: 'tint' } },
  { key: 'bookish', label: 'Bookish', hint: 'Book faces, centered titles, plenty of air.', design: { headFont: 'libre-baskerville', textFont: 'lora', headSize: 'smaller', card: 'plain', corners: 'square', titles: 'center', dividers: 'dots', header: 'center', buttons: 'under', spacing: 'airy' } },
  { key: 'scrapbook', label: 'Scrapbook', hint: 'Handwritten headlines and tilted snapshots.', design: { headFont: 'caveat', textFont: 'atkinson-hyperlegible', headWeight: 'bold', headSize: 'larger', card: 'plain', corners: 'soft', photoShape: 'standard', photoFrame: 'tilt', titles: 'under', dividers: 'zig', buttons: 'pill', background: 'tint' } },
];
export const designSame = (a: Design, b: Design) => DESIGN_FIELDS.every((f) => (a[f.key] ?? '') === (b[f.key] ?? ''));
export const setOf = (design: Design) => STYLE_SETS.find((s) => designSame(s.design, design))?.key ?? (designSame({}, design) ? 'today' : '');

export interface StoredDesign {
  design: Design;
  /** What is stored that this version does not know (a later release's): shown as today's and kept unless replaced. */
  unknown: Record<string, unknown>;
}
/** For reading: never throws. */
export function readDesign(json: unknown): StoredDesign {
  const design: Design = {}, unknown: Record<string, unknown> = {};
  let v: unknown;
  try { v = typeof json === 'string' && json ? JSON.parse(json) : {}; } catch { return { design, unknown: { '': json } }; }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return { design, unknown: { '': json } };
  for (const [key, value] of Object.entries(v as Record<string, unknown>)) {
    if (!FIELD.has(key) || !isOption(key, value)) unknown[key] = value;
    else if (value) design[key as DesignKey] = value as string;
  }
  return { design, unknown };
}
/** For saving: every field given must be one of its options. */
export function normalizeDesign(input: Partial<Record<string, unknown>>): Design {
  const out: Design = {};
  for (const f of DESIGN_FIELDS) {
    const v = input[f.key] ?? '';
    if (!isOption(f.key, v)) throw new Error(`Choose one of the listed options for “${f.label}”.`);
    if (v) out[f.key] = v as string;
  }
  return out;
}
/** What is written: today's look is nothing. Unknown stored values stay unless the person chose over them or replaced them. */
export function designJson(design: Design, unknown: Record<string, unknown>, replace = false): string {
  const kept = replace ? {} : Object.fromEntries(Object.entries(unknown).filter(([k]) => k && !design[k as DesignKey]));
  const all: Record<string, unknown> = { ...kept };
  for (const f of DESIGN_FIELDS) if (design[f.key]) all[f.key] = design[f.key];
  return Object.keys(all).length ? JSON.stringify(all) : '';
}

/** The attributes of <html>; none at all for today's look. */
export function designAttrs(design: Design | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of DESIGN_FIELDS) {
    const v = design?.[f.key];
    if (v && isOption(f.key, v)) out[`data-sd-${f.attr}`] = v;
  }
  return Object.keys(out).length ? { 'data-sd': '1', ...out } : out;
}
/** True when a font is chosen: then every font of the page comes from this server, and the Google links are left out. */
export const ownFonts = (design: Design | undefined) => !!(design?.headFont || design?.textFont);
/** The stylesheets a page with this design needs, in order; none for today's look. */
export function designStylesheets(design: Design | undefined): string[] {
  if (!Object.keys(designAttrs(design)).length) return [];
  const font = (key: string | undefined, file: 'head' | 'text', list: typeof HEAD_FONTS) => (list.some((f) => f.key === key) ? [`/site-design/fonts/${key}/${file}.css`] : []);
  return [
    `/site-design/site-design.css?v=${DESIGN_CSS_VERSION}`,
    ...(ownFonts(design) ? ['/site-design/fonts/today.css', ...font(design!.headFont, 'head', HEAD_FONTS), ...font(design!.textFont, 'text', TEXT_FONTS)] : []),
  ];
}
/** The same on a built page: the stylesheets before </head>, and no Google font links once a font is chosen. */
export function designHead(html: string, design: Design | undefined): string {
  const links = designStylesheets(design).map((h) => `<link rel="stylesheet" href="${h}">`).join('');
  if (!links) return html;
  const out = ownFonts(design) ? html.replace(/<link\b[^>]*\bhref="https:\/\/fonts\.(?:googleapis|gstatic)\.com[^"]*"[^>]*>\s*/g, '') : html;
  return out.replace('</head>', () => `${links}</head>`);
}
