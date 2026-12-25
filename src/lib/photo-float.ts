// Image modules with a chosen width or start line (issue #220). Import-free: the server renders with it and the editor's
// script clamps with the same functions. The CSS below is added to a page only when its story uses one of the two, so
// every other page stays exactly as it was. No script runs for readers.
//
// The start line is a float with `margin-top` and `shape-outside`, so the text above the photo uses the whole column. CSS
// can't compare that offset with the height of the text beside it, so it is limited here, from the Markdown of the
// paragraphs after the photo: a LOWER bound of their lines, wrapped word by word with saved letter widths in a column a
// little wider than the story's (zoom, narrower windows and the photo itself only add lines). A photo can therefore start
// higher than asked, never below the end of that text.
import type { StoryBlock } from './story-blocks';

/**
 * The column the estimate wraps in, in `ch`: the story column is 66ch at most, the rest is a margin for kerning.
 */
const COLUMN_CH = 67;
/**
 * Text beside a photo keeps at least 14em (about 30 characters a line; a phone's whole column is about 18em); the gap is
 * 1.5em; a floated or narrowed photo keeps 8em. In the story column (about 33em) a left or right photo is therefore drawn
 * between about 24% and 53%, whatever width is stored.
 */
const TEXT_EM = 14, GAP_EM = 1.5, PHOTO_EM = 8;

export const floated = (b: StoryBlock): boolean => b.type === 'image' && (b.placement === 'left' || b.placement === 'right');
const sizedWidth = (b: StoryBlock): boolean => b.type === 'image' && !!b.width && b.placement !== 'wide' && b.placement !== 'full';
/** True when the page needs PHOTO_SIZE_CSS. */
export const usesPhotoSize = (blocks?: readonly StoryBlock[]): boolean => !!blocks?.some((b) => sizedWidth(b) || floated(b) && !!b.linesDown);

/** The space between two paragraphs, in lines, at the least. */
const PARAGRAPH_GAP = 0.4;

/**
 * Advance widths in hundredths of `ch` (the width of "0"), rounded down, for the characters in FACE_CHARS: Source Serif 4
 * at 400 (the site's reading face), its italic, Times (measured on Liberation Serif, which has its widths), and Georgia,
 * the fallback when the web font does not load: the narrower of its roman and italic, measured on Gelasio, a free face made
 * with its widths. Georgia's "0" is wide, so more of its letters fit a column measured in `ch`. Bold is wider than all.
 */
export const FACE_CHARS = " !\"#$%&'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_`abcdefghijklmnopqrstuvwxyz{|}~\u2018\u2019\u201c\u201d\u2013\u2014\u2026";
export const FACES: readonly (readonly number[])[] = [
  [45,56,71,102,98,175,140,35,58,58,87,103,50,61,50,50,100,100,100,100,100,100,100,100,100,100,58,58,103,103,103,80,161,135,119,125,135,120,113,137,155,72,72,133,114,178,145,142,116,142,130,100,122,140,134,191,128,126,110,54,49,53,103,99,77,101,114,97,114,101,65,103,120,61,56,110,61,180,121,109,115,112,85,87,67,117,107,157,107,108,91,59,56,58,103,42,42,82,82,99,157,152], // roman
  [44,56,83,107,98,170,133,49,61,61,91,101,49,59,49,48,100,100,100,100,100,100,100,100,100,100,57,57,101,101,101,86,167,131,114,114,131,112,105,127,146,69,64,129,106,177,140,128,105,128,123,93,112,137,119,170,126,109,104,52,49,52,101,97,76,102,97,78,103,81,57,93,106,59,50,92,55,161,110,96,100,94,78,70,65,111,95,145,103,94,91,61,55,61,101,46,46,85,85,97,154,148], // italic
  [50,66,81,100,100,166,155,36,66,66,100,112,50,66,50,55,100,92,100,100,100,100,100,100,100,100,55,55,112,112,112,88,184,144,133,133,144,122,111,144,144,66,77,144,122,177,144,144,111,144,133,111,122,144,144,188,144,144,122,66,55,66,93,100,66,88,100,88,100,88,63,100,100,55,55,100,55,155,100,100,100,100,66,77,55,100,100,144,100,100,88,96,40,96,108,51,51,88,88,100,200,200], // Times
  [39,53,67,104,99,133,115,35,61,61,76,104,43,60,43,76,100,70,91,89,92,86,92,80,97,92,50,50,104,104,104,77,151,109,106,104,122,106,97,118,132,63,84,113,98,151,124,119,99,119,114,91,100,123,108,158,115,100,98,61,76,61,104,104,81,82,90,73,93,76,50,82,91,47,47,85,46,143,96,87,93,90,66,70,56,93,80,120,81,80,72,70,61,70,104,31,31,62,62,104,139,131], // Georgia
];
const N = FACES.length;
const AT = new Map([...FACE_CHARS].map((c, i) => [c, i]));
/** A straight quote may be drawn curly, or not: the narrowest of the three. */
const QUOTES: Record<string, string> = { '"': '"“”', "'": "'‘’" };

/** One character: its width in each face, and whether a line may break before or after it. */
interface Glyph { w: number[]; kind: 'char' | 'space' | 'zero' | 'alone'; before: boolean; after: boolean }
const glyphs = new Map<string, Glyph>();
function glyph(c: string): Glyph {
  let g = glyphs.get(c);
  if (g) return g;
  const flat = (n: number) => FACES.map(() => n);
  const table = (ch: string) => FACES.map((face) => Math.min(...[...(QUOTES[ch] ?? ch)].map((q) => face[AT.get(q)!])) / 100);
  const base = /\p{Script=Latin}/u.test(c) ? c.normalize('NFD')[0] : c; // an accented letter is as wide as its base
  let w: number[], kind: Glyph['kind'] = 'char';
  if (/[ \t\r\n\f\v\u2000-\u2006\u2008-\u200a\u3000]/.test(c)) { w = table(' '); kind = 'space'; }
  else if (c === '\u200b') { w = flat(0); kind = 'space'; }
  else if (/[\p{M}\p{Cf}\p{Emoji_Modifier}\ufe00-\ufe0f]/u.test(c)) { w = flat(0); kind = 'zero'; }
  else if (/[\u00a0\u2007\u202f]/.test(c)) w = table(' '); // no break here
  else if (AT.has(base)) w = table(base);
  // Scripts written without spaces can break between any two characters.
  else if (/[\u3000-\u303f\uff01-\uff0f\uff1a-\uff20]/.test(c)) { w = flat(0.9); kind = 'alone'; }
  else if (/[\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\uff10-\uff60]|\p{Script=Han}/u.test(c)) { w = flat(1.5); kind = 'alone'; }
  else if (/[\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u.test(c)) { w = flat(0.25); kind = 'alone'; }
  // Anything else unknown is counted narrow: too few lines is the safe side.
  else if (/[\p{Script=Arabic}\p{Script=Devanagari}\p{Script=Bengali}\p{Script=Tamil}]/u.test(c)) w = flat(0.25);
  else if (/\p{Extended_Pictographic}/u.test(c)) w = flat(0.9);
  else w = flat(/\p{L}|\p{N}/u.test(c) ? 0.4 : 0.3);
  g = { w, kind, before: /[([{—]/.test(c), after: /[-‐‒–—/\\?!%|)\]}]/.test(c) };
  glyphs.set(c, g);
  return g;
}

/**
 * The pieces a line may break between, two numbers for each face: the spaces before it, then its widths.
 * (One flat list: this runs as the editor's fields change, over text of 20,000 characters.)
 */
function pieces(text: string): number[] {
  const out: number[] = [];
  const gap = FACES.map(() => 0), wide = FACES.map(() => 0);
  let open = false;
  const end = () => { if (open) { out.push(...gap, ...wide); gap.fill(0); wide.fill(0); open = false; } };
  for (const c of text.normalize('NFC')) {
    const g = glyph(c), w = g.w;
    if (g.kind === 'zero') continue;
    // Several spaces in a row (an invisible character may sit between them) count as one.
    if (g.kind === 'space') { end(); for (let f = 0; f < N; f++) gap[f] = Math.max(gap[f], w[f]); continue; }
    if (g.before || g.kind === 'alone') end();
    open = true;
    for (let f = 0; f < N; f++) wide[f] += w[f];
    if (g.after || g.kind === 'alone') end();
  }
  end();
  return out;
}

/** The fewest width the text has in any face, in `ch`. */
export function widthCh(text: string): number {
  const all = pieces(text);
  const total = FACES.map(() => 0);
  for (let i = 0; i < all.length; i += 2 * N) for (let f = 0; f < N; f++) total[f] += (i ? all[i + f] : 0) + all[i + N + f];
  return Math.min(...total);
}

/** A Markdown paragraph as a reader sees it, never longer; null when it can't be told safely. */
function visible(source: string): string | null {
  const out = source
    .replace(/\[\^[^\][]*\](?!\()/g, '') // a footnote mark; with (…) after it, it is a link
    .replace(/\[([^[\]]*)\]\((?:[^()"']|"[^"]*"|'[^']*'|\([^()]*\))*\)/g, '$1')
    .replace(/\]\[[^\]]*\]/g, ']');
  if (out.includes('](')) return null; // a link this can't read: its address must not count as text
  const text = out
    .replace(/&nbsp;/g, '\u00a0').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, '.')
    .replace(/\\([!-/:-@[-`{-~])/g, '$1')
    .replace(/[*_~`[\]]/g, '').replace(/\.\.\./g, '.').replace(/---?/g, '-')
    .replace(/[ \t\r\n\f\v]+/g, ' ').trim();
  // Code is set smaller, in a fixed width: its wide letters are narrower than the reading face's.
  return source.includes('`') ? text.replace(/[mwMWA-Z@%&—]/g, 'i') : text;
}

/**
 * The plain paragraphs a piece of Markdown starts with, as text. `whole` is false when something else follows them (a
 * heading, list, quote, code, table, image or rule): the run of text beside a photo ends there. When in doubt it ends.
 */
export function paragraphsOf(markdown: string): { texts: string[]; whole: boolean } {
  const texts: string[] = [];
  let lines: string[] = [];
  const flush = (): boolean => {
    if (!lines.length) return true;
    const source = lines.join(' ');
    lines = [];
    if (source.startsWith('[') && source.includes(']:')) return false; // a link definition, perhaps over two lines
    const text = visible(source);
    if (text) texts.push(text);
    return text !== null;
  };
  const source = markdown.replace(/^\ufeff/, '');
  if (source.startsWith('+++')) return { texts, whole: false }; // a block of settings, not text
  for (const line of source.split(/\r\n?|\n/)) {
    if (!line.trim()) { if (!flush()) return { texts, whole: false }; continue; }
    // A line of = or - under text makes it a heading; dashes, bars and colons under text can make it a table.
    if (lines.length && (/^ {0,3}=+\s*$/.test(line) || /^[\s|:-]+$/.test(line) && line.includes('-'))) return { texts, whole: false };
    // A picture ends the run, and so does the text it is part of: that may be a heading underlined further down.
    if (line.includes('![')) return { texts, whole: false };
    if (!lines.length && /^(?: {4}| {0,3}\t)/.test(line)
      || /^ {0,3}(?:#{1,6}(?:\s|$)|>|```|~~~|[-+*](?:\s|$)|\d{1,9}[.)](?:\s|$)|\||\[[^\]]*\]:|([-*_])(?:\s*\1){2,}\s*$)/.test(line)) { flush(); return { texts, whole: false }; }
    lines.push(line.trim().replace(/\\$/, '')); // a backslash at the end is a line break, not a character
  }
  return { texts, whole: flush() };
}

// The editor asks about the same paragraphs on every step of a drag: a count is worked out once (the oldest is forgotten).
const counted = new Map<string, number>();
/** The fewest lines one paragraph's text can take in the column: words wrapped in each face, the smallest count. */
export function fewestLines(text: string): number {
  const known = counted.get(text);
  if (known !== undefined) return known;
  if (counted.size >= 500) counted.delete(counted.keys().next().value!);
  const made = wrap(text);
  counted.set(text, made);
  return made;
}
function wrap(text: string): number {
  const all = pieces(text);
  let fewest = Infinity;
  for (let f = 0; f < N; f++) {
    let lines = 1, at = 0;
    for (let i = 0; i < all.length; i += 2 * N) {
      const gap = all[i + f], w = all[i + N + f];
      if (at && at + gap + w <= COLUMN_CH) { at += gap + w; continue; }
      if (at) lines++;
      // A word longer than a line is broken anywhere (overflow-wrap).
      const more = Math.max(0, Math.ceil(w / COLUMN_CH) - 1);
      lines += more;
      at = w - more * COLUMN_CH;
    }
    fewest = Math.min(fewest, lines);
  }
  return fewest;
}
/** The lowest line a photo may start on beside these paragraphs: the last line of the run, at the latest. */
export const startLimit = (texts: readonly string[]): number =>
  texts.length ? Math.max(0, Math.floor(texts.reduce((n, t) => n + fewestLines(t), 0) + PARAGRAPH_GAP * (texts.length - 1) - 1)) : 0;

/** Where a left or right photo with a chosen start line really starts, and why when that is higher than chosen. */
export interface PhotoStart { lines: number; chosen: number; held?: 'short' | 'no-text' | 'row' }

/**
 * By module id. The text beside a photo is every plain paragraph of the paragraph modules after it, up to the first
 * heading, list, quote, other module, photo or the end of the story. Of several photos in a row only the first can start
 * lower (the others already begin below it). The caller puts PHOTO_CLEAR before a photo that starts lower, so an earlier
 * photo never reaches into its text (how tall that one is can't be known here).
 */
export function photoStarts(blocks: readonly StoryBlock[]): Map<string, PhotoStart> {
  const out = new Map<string, PhotoStart>();
  for (const [i, b] of blocks.entries()) {
    if (!floated(b) || !b.linesDown) continue;
    const chosen = b.linesDown;
    if (i > 0 && floated(blocks[i - 1])) { out.set(b.id, { lines: 0, chosen, held: 'row' }); continue; }
    const texts: string[] = [];
    let at = i + 1;
    while (blocks[at] && floated(blocks[at])) at++;
    for (; blocks[at]?.type === 'text'; at++) {
      const found = paragraphsOf(blocks[at].text || '');
      texts.push(...found.texts);
      if (!found.whole) break;
    }
    const lines = Math.min(chosen, startLimit(texts));
    out.set(b.id, { lines, chosen, ...(lines < chosen ? { held: texts.length ? 'short' as const : 'no-text' as const } : {}) });
  }
  return out;
}

/** What the editor says when a photo can't start as low as chosen; empty when it can. */
export function startNote(start: PhotoStart | undefined): string {
  if (!start?.held) return '';
  if (start.held === 'row') return 'Starts at the top: only the first of several photos in a row can start lower.';
  if (start.held === 'no-text') return `Starts at the top, not at line ${start.chosen}: there is no paragraph right after the photo.`;
  return `Starts ${start.lines ? `at line ${start.lines}` : 'at the top'}: the text after it is too short for line ${start.chosen}.`;
}

/** Ends every earlier float. It has no height and, where the earlier photo has already ended, changes nothing. */
export const PHOTO_CLEAR = '<div class="story-photo-clear" style="clear:both"></div>';

/** The attributes on the figure. Empty for a module that uses neither, so its markup is unchanged. */
export function photoSizeAttrs(b: StoryBlock, lines: number): string {
  // A start line that had to be held at the top still marks the photo, so it keeps the same room for the text.
  const width = sizedWidth(b) ? b.width! : 0, down = floated(b) && !!b.linesDown;
  if (!width && !down) return '';
  return `${width ? ' data-photo-width' : ''}${down ? ' data-photo-lines' : ''} style="${width ? `--photo-w:${width};` : ''}${down ? `--photo-lines:${lines};` : ''}"`;
}

const figure = '.prose .story-module-image.story-module-image';
const sized = `${figure}:is([data-photo-width],[data-photo-lines])`;
/**
 * Below 768px nothing here floats: photos are full width between paragraphs. From 768px a photo floats only while the column
 * holds it beside TEXT_EM of text (a container query in em, so large text counts); otherwise it takes the whole column.
 */
export const PHOTO_SIZE_CSS = `.prose{container:story/inline-size}.prose .story-module-text{overflow-wrap:anywhere}.prose .story-section{clear:both}${sized}~.story-module-image[data-placement]{clear:both}`
  + `@media(min-width:768px){${figure}[data-photo-width]:not([data-placement]){width:calc(var(--photo-w)*1%);min-width:${PHOTO_EM}em;margin-inline:auto}`
  + `${sized}[data-placement]{float:none;width:auto;margin-inline:0}`
  + `@container story (min-width:${PHOTO_EM + TEXT_EM + GAP_EM}em){${sized}[data-placement]{clear:both;width:max(${PHOTO_EM}em,min(calc(var(--photo-w,45)*1%),100% - ${TEXT_EM + GAP_EM}em))}`
  + `${sized}[data-placement=left]{float:left;margin-right:${GAP_EM}em}${sized}[data-placement=right]{float:right;margin-left:${GAP_EM}em}`
  + `${figure}[data-photo-lines][data-placement]{margin-top:calc(var(--photo-lines)*1lh + .3em);shape-outside:inset(calc(var(--photo-lines)*1lh + .15em) 0 0 0)}}}`
  // On paper the column can be wider than the estimate allows for (landscape Feature and Photo essay): start at the top.
  + `@media print{${figure}[data-photo-lines][data-placement]{margin-top:.3em;shape-outside:none}}`;
/** The private preview is its own document: give its column the reader's measure, so the text breaks as it will on the story. */
export const PHOTO_SIZE_PREVIEW_CSS = 'article>.prose{max-width:66ch;margin-inline:auto;font:1.07rem/1.7 \'Source Serif 4\',Georgia,serif}:where(article>.prose) figure{margin:0}article>.prose p{margin:0 0 1.15em}article>.prose::after{content:"";display:block;clear:both}';
