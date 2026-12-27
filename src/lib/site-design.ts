// Fonts, styles and style sets of the public site (issue #282, part one). Pure: also read by tests.
// Each choice is one data attribute on <html>; the CSS is public/site-design/site-design.css and the font files beside it,
// linked only when something is chosen. '' always means today's look, which adds nothing at all to a page.
// A new choice needs a field here, rules in the CSS, and a label; the settings screen and tests follow this list.
import { HEAD_FONTS, TEXT_FONTS } from './site-fonts.ts';

/** Raise when public/site-design/site-design.css changes, so a cache never keeps the old one (the test holds them together). */
export const DESIGN_CSS_VERSION = 'c8d99863';

/** Raise when public/site-design/motion.css or motion.js changes (the test holds them together). */
export const MOTION_CSS_VERSION = 'f56abae6';
export const MOTION_JS_VERSION = '945403bd';

export interface DesignField {
  key: DesignKey;
  /** The <html> attribute, after data-sd-. */
  attr: string;
  label: string;
  group: 'fonts' | 'styles' | 'motion';
  /** value and words; the first is today's ('') */
  options: readonly (readonly [string, string])[];
}
export type DesignKey = 'headFont' | 'textFont' | 'headWeight' | 'headSize' | 'headSpacing' | 'headCaps' | 'card' | 'corners' | 'photoShape' | 'photoFrame' | 'titles' | 'dividers' | 'header' | 'buttons' | 'spacing' | 'background' | MotionKey;
export type MotionKey = 'moStill' | 'moEnter' | 'moWords' | 'moSettle' | 'moDrift' | 'moHover' | 'moGrow';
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
  // Motion (issue #283). These become data-mo-* attributes, never data-sd-*, so choosing one changes no font or style.
  { key: 'moStill', attr: 'still', label: 'All movement', group: 'motion', options: [['', 'Allowed'], ['still', 'Off: a still page']] },
  { key: 'moEnter', attr: 'enter', label: 'How page parts come in', group: 'motion', options: [['', 'Today’s'], ['none', 'Just appearing'], ['fade', 'Fading in'], ['rise', 'Rising'], ['slide', 'Sliding in'], ['grow', 'Growing']] },
  { key: 'moWords', attr: 'words', label: 'Headline arrives word by word', group: 'motion', options: [['', 'No'], ['on', 'Yes']] },
  { key: 'moSettle', attr: 'settle', label: 'Main photo slowly settles', group: 'motion', options: [['', 'Today’s (feature stories only)'], ['on', 'Every main photo'], ['none', 'Never']] },
  { key: 'moDrift', attr: 'drift', label: 'Photos drift as you scroll', group: 'motion', options: [['', 'No'], ['on', 'Yes']] },
  { key: 'moHover', attr: 'hover', label: 'When pointing at or pressing a story', group: 'motion', options: [['', 'Today’s'], ['none', 'Nothing'], ['line', 'Underline it'], ['lift', 'Lift it'], ['zoom', 'Zoom the photo']] },
  { key: 'moGrow', attr: 'grow', label: 'Story photo grows into the story', group: 'motion', options: [['', 'Yes (today’s)'], ['off', 'No']] },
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
/** Motion choices (issue #283): "None", "Gentle", "Lively", "Cinematic" and today's. Each fills in the fields below it. */
export const MOTION_SETS: readonly { key: string; label: string; hint: string; design: Design }[] = [
  { key: 'today', label: 'As it is today', hint: 'The small movements the site has now.', design: {} },
  { key: 'none', label: 'None', hint: 'A still page. Nothing moves, not even buttons.', design: { moStill: 'still' } },
  { key: 'gentle', label: 'Gentle', hint: 'Parts fade in; a pointed-at story is underlined.', design: { moEnter: 'fade', moHover: 'line' } },
  { key: 'lively', label: 'Lively', hint: 'Parts rise, headlines arrive word by word, stories lift.', design: { moEnter: 'rise', moWords: 'on', moHover: 'lift' } },
  { key: 'cinematic', label: 'Cinematic', hint: 'Parts grow in, photos settle and drift.', design: { moEnter: 'grow', moWords: 'on', moSettle: 'on', moDrift: 'on', moHover: 'zoom' } },
];
const same = (a: Design, b: Design, group: (g: DesignField['group']) => boolean) => DESIGN_FIELDS.every((f) => !group(f.group) || (a[f.key] ?? '') === (b[f.key] ?? ''));
const isStyle = (g: DesignField['group']) => g !== 'motion';
/** The fonts and styles are the same (motion is chosen separately). */
export const designSame = (a: Design, b: Design) => same(a, b, isStyle);
export const setOf = (design: Design) => STYLE_SETS.find((s) => designSame(s.design, design))?.key ?? (designSame({}, design) ? 'today' : '');
export const motionSetOf = (design: Design) => MOTION_SETS.find((s) => same(s.design, design, (g) => g === 'motion'))?.key ?? '';
/** `design` with its motion choices kept and its fonts and styles replaced by `styles`, or the other way round. */
export function mergeGroup(design: Design, chosen: Design, motion: boolean): Design {
  const out: Design = {};
  for (const f of DESIGN_FIELDS) {
    const v = ((f.group === 'motion') === motion ? chosen : design)[f.key];
    if (v) out[f.key] = v;
  }
  return out;
}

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

const chosenOnes = (design: Design | undefined, motion: boolean) => DESIGN_FIELDS.filter((f) => (f.group === 'motion') === motion && !!design?.[f.key] && isOption(f.key, design[f.key]));
/** The attributes of <html>; none at all for today's look. */
export function designAttrs(design: Design | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [motion, mark] of [[false, 'sd'], [true, 'mo']] as const) {
    const fields = chosenOnes(design, motion);
    if (!fields.length) continue;
    out[`data-${mark}`] = '1';
    for (const f of fields) out[`data-${mark}-${f.attr}`] = design![f.key]!;
  }
  return out;
}
/** True when a font is chosen: then every font of the page comes from this server, and the Google links are left out. */
export const ownFonts = (design: Design | undefined) => !!(design?.headFont || design?.textFont);
/** The stylesheets a page with this design needs, in order; none for today's look. */
export function designStylesheets(design: Design | undefined): string[] {
  const font = (key: string | undefined, file: 'head' | 'text', list: typeof HEAD_FONTS) => (list.some((f) => f.key === key) ? [`/site-design/fonts/${key}/${file}.css`] : []);
  return [
    ...(chosenOnes(design, false).length ? [
      `/site-design/site-design.css?v=${DESIGN_CSS_VERSION}`,
      ...(ownFonts(design) ? ['/site-design/fonts/today.css', ...font(design!.headFont, 'head', HEAD_FONTS), ...font(design!.textFont, 'text', TEXT_FONTS)] : []),
    ] : []),
    ...(chosenOnes(design, true).length ? [`/site-design/motion.css?v=${MOTION_CSS_VERSION}`] : []),
  ];
}
/** The motion script a page with motion choices loads (plain, before any other script), or nothing. */
export const motionScript = (design: Design | undefined): string | undefined => (chosenOnes(design, true).length ? `/site-design/motion.js?v=${MOTION_JS_VERSION}` : undefined);
/** Which of the site's own movements a choice replaces (issue #283). All false for today's look. */
export const motionReplaces = (design: Design | undefined) => {
  const still = design?.moStill === 'still';
  return { entrances: still || !!design?.moEnter, transitions: still, photoGrow: still || design?.moGrow === 'off' };
};
/** The same on a built page: the stylesheets before </head>, no Google font links once a font is chosen, and without the site's own movement scripts that a motion choice replaces. */
export function designHead(html: string, design: Design | undefined): string {
  const script = motionScript(design);
  const links = designStylesheets(design).map((h) => `<link rel="stylesheet" href="${h}">`).join('') + (script ? `<script src="${script}"></script>` : '');
  if (!links) return html;
  let out = ownFonts(design) ? html.replace(/<link\b[^>]*\bhref="https:\/\/fonts\.(?:googleapis|gstatic)\.com[^"]*"[^>]*>\s*/g, '') : html;
  const replaced = motionReplaces(design);
  const without = (mark: string, find: RegExp) => { out = out.replace(find, (tag) => (tag.includes(mark) ? '' : tag)); };
  if (replaced.photoGrow) without("'story-photo'", /<script>(?:(?!<\/script>)[\s\S])*<\/script>/g);
  if (replaced.entrances) without('[data-reveal]', /<script type="module">(?:(?!<\/script>)[\s\S])*<\/script>/g);
  if (replaced.transitions) without('@view-transition', /<style>(?:(?!<\/style>)[\s\S])*<\/style>/g);
  return out.replace('</head>', () => `${links}</head>`);
}
