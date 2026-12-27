// The one generator (issue #275): an edition becomes email HTML and a plain text version. Pure, for the server and the
// browser. Tables and inline styles only, 600px wide, web-safe lettering, no script; every word is escaped here and every
// link goes through safeLink(). #276's adapters replace the two markers with their service's own fields.
//
// Every look is drawn by the same few parts (name line, story, heading, quote, button, line, end) with its own colors from
// LOOKS. Each pair of word and background color goes through say(), so the checklist knows exactly what is hard to read.
import { parseRich, type Cell } from './canvas-markdown.ts';
import { contrast } from './design-color.ts';
import {
  textOn, FONTS, LOOKS, NO_PIC, SIZE_WARNING, TYPE_NAMES, lookOf, newBlock, noMergeTags, safeLink, videoLink, wearLook,
  DEFAULT_SETTINGS, type Block, type EditionData, type Font, type Pic, type Settings,
} from './newsletter-data.ts';

export const UNSUBSCRIBE_MARKER = '{{unsubscribe_url}}';
export const POSTAL_MARKER = '{{postal_address}}';

export interface StoryInfo {
  slug: string; title: string; summary: string; url: string; group: string; groupName: string; eventDate: string;
  /** The language it is written in when that is not the site's own; '' otherwise. */
  lang?: string;
}
export interface EmailContext {
  /** The public site's address, with no slash at the end. */
  site: string;
  /** Where the pictures are: the public address when exported, the dashboard's own while editing. */
  pictures: string;
  orgName: string; publisher: string; email: string;
  /** The edition's group, by name; '' for none. */
  group: string;
  /** The date line, as typed: "December 2026" */
  month: string;
  /** The site's language. */
  lang?: string;
  /** null or absent: no longer on the site. */
  stories: Record<string, StoryInfo | null>;
}
export interface EmailDoc { subject: string; preview: string; data: EditionData }

const ENT: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '{': '&#123;', '}': '&#125;' };
export const esc = (s: string): string => s.replace(/[&<>"'{}]/g, (c) => ENT[c]);
/** Words on their way into the email: escaped, and never a service's merge tag. */
const words = (s: string): string => esc(noMergeTags(s));

const WIDTH = 600;
const OPEN = 'role="presentation" border="0" cellpadding="0" cellspacing="0"';
const TABLE = `<table ${OPEN} width="100%" style="border-collapse:collapse;">`;
const EMPTY = 'font-size:0;line-height:0;';

export const storyWords = (b: Block, story: StoryInfo, button: string) => ({ title: b.title || story.title, summary: b.summary || story.summary, button: b.label || button });
export const eventLine = (day: string, lang = 'en'): string => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).toLocaleDateString(lang === 'en' ? 'en-US' : lang, { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric' }) : '';
};
/** What describes a block's picture: what a person wrote here, else what came with that very photo. */
export const altOf = (b: Block): string => b.alt || b.pic.alt;

// ---------- text ----------
function cellsHtml(cells: readonly Cell[], linkColor: string): string {
  let out = '';
  for (let i = 0; i < cells.length;) {
    const at = cells[i];
    let j = i, run = '';
    while (j < cells.length && cells[j].a === at.a && !!cells[j].b === !!at.b && !!cells[j].i === !!at.i) { run += cells[j].c; j++; }
    let html = words(run).replace(/\n/g, '<br>');
    if (at.i) html = `<em>${html}</em>`;
    if (at.b) html = `<strong>${html}</strong>`;
    const href = at.a ? safeLink(at.a.href) : '';
    out += href ? `<a href="${esc(href)}" style="color:${linkColor};text-decoration:underline;">${html}</a>` : html;
    i = j;
  }
  return out;
}

/** A text block's paragraphs. Marks the canvas subset reads are drawn; anything else is shown exactly as typed. */
function paragraphs(text: string, style: string, linkColor: string): string {
  const rich = parseRich(text);
  const list = rich ? rich.filter((para) => para.cells.length).map((para) => cellsHtml(para.cells, linkColor))
    : text.split(/\n{2,}/).filter((s) => s.trim()).map((s) => words(s).replace(/\n/g, '<br>'));
  return list.map((html, i) => `<p style="margin:0 0 ${i < list.length - 1 ? 16 : 0}px;${style}">${html}</p>`).join('');
}
function plainParagraphs(text: string): string {
  const rich = parseRich(text);
  if (!rich) return text;
  return rich.filter((para) => para.cells.length).map((para) => {
    let out = '', href = '';
    for (let i = 0; i < para.cells.length; i++) {
      const c = para.cells[i];
      out += c.c;
      if (c.a && para.cells[i + 1]?.a !== c.a && (href = safeLink(c.a.href))) out += ` (${href.replace(/^mailto:/, '')})`;
    }
    return out;
  }).join('\n\n');
}

/** Mail servers may cut a line after 998 bytes: break between tags, else at a space, never inside an entity. */
export function foldLines(html: string): string {
  const out: string[] = [];
  for (const line of html.replace(/(<\/?(?:table|tr|td|p|h2|div)\b[^<>]*>)(?=<)/g, '$1\n').split('\n')) {
    let from = 0, bytes = 0, space = -1, quoted = false, tag = false, safe = -1;
    for (let i = 0; i < line.length; i++) {
      const c = line.charCodeAt(i), ch = line[i];
      bytes += c < 128 ? 1 : c < 2048 ? 2 : c >= 0xd800 && c < 0xe000 ? 2 : 3;
      if (tag && ch === '"') quoted = !quoted;
      else if (!quoted && ch === '<') tag = true;
      else if (!quoted && ch === '>') tag = false;
      if (ch === ' ') { space = i; if (!quoted) safe = i; }
      if (bytes < 900) continue;
      // A space outside a quoted value first, then any space, then (one endless word) right here.
      const cut = safe > from ? safe : space > from ? space : -1;
      if (cut < 0 && (tag || /&[^;\s]{0,8}$/.test(line.slice(from, i + 1)) || (c >= 0xd800 && c < 0xdc00))) continue;
      out.push(line.slice(from, cut < 0 ? i + 1 : cut));
      from = cut < 0 ? i + 1 : cut + 1;
      bytes = new TextEncoder().encode(line.slice(from, i + 1)).length;
      space = safe = -1;
    }
    out.push(line.slice(from));
  }
  return out.join('\n');
}

// ---------- drawing ----------
export interface Pair { block: number; what: string; fg: string; bg: string }
type Side = 'left' | 'center' | 'right';
/** How a look sets its headlines: the first story, the others, line height, and more. */
const HEADLINES: Record<string, { lead: number; next: number; heading: number; quote: number; line: number; more: string }> = {
  classic: { lead: 40, next: 25, heading: 22, quote: 26, line: 1.18, more: 'font-weight:bold;' },
  bright: { lead: 38, next: 24, heading: 24, quote: 27, line: 1.15, more: 'font-weight:bold;' },
  bold: { lead: 56, next: 32, heading: 34, quote: 34, line: 1.06, more: 'font-weight:900;letter-spacing:-1px;' },
  hand: { lead: 36, next: 27, heading: 25, quote: 24, line: 1.38, more: 'font-weight:bold;' },
  poster: { lead: 60, next: 33, heading: 38, quote: 36, line: 1.1, more: 'font-weight:normal;text-transform:uppercase;letter-spacing:1px;' },
  calm: { lead: 42, next: 30, heading: 26, quote: 28, line: 1.24, more: 'font-weight:normal;' },
  letter: { lead: 24, next: 20, heading: 20, quote: 17, line: 1.35, more: 'font-weight:bold;' },
};
const TILES = ['#d6f0ea', '#ffe58a', '#ffd9cc', '#d9e8ff'];

// The longest word must fit on one line, also where the look's own font is missing and a wider one stands in (no phone has
// Impact, for one), so letters are counted wide. Outlook for Windows widens the whole email instead of breaking a word.
const WIDE: Record<string, number> = { poster: 0.78, bold: 0.74, letter: 0.62 };
/** The longest run of letters a browser would not break. Scripts written without spaces and web addresses don't count. */
function longestWord(text: string): number {
  const plain = text.replace(/\S+:\/\/\S+|www\.\S+|\S+@\S+/g, ' ').replace(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/gu, ' ');
  return Math.max(1, ...plain.split(/[\s/\-\u2010-\u2015|]+/).map((w) => w.length));
}
/** Never under `least`: past that a word breaks instead. */
function wordFit(text: string, size: number, room: number, wide: number, least = 12): number {
  return Math.max(Math.min(least, size), Math.min(size, Math.floor(room / (longestWord(text) * wide))));
}
/** Large words may go on a new line after a slash, which browsers don't do by themselves. */
const large = (text: string): string => words(text).replace(/\/(?=[^\s/<])/g, '/<wbr>');
/** A headline stays clearly larger than the words under it. */
const LEAST = 19;
const nameSize = (look: string, name: string, size: number, line: number): number => wordFit(name, size, line, look === 'calm' ? 1.1 : WIDE[look] ?? 0.66);
/** `caps`: set in capitals, and in some looks spaced out. */
const headSize = (look: string, text: string, size: number, room: number, caps = false): number => wordFit(text, size, room, look === 'poster' ? WIDE.poster : caps ? 0.94 : WIDE[look] ?? 0.6, LEAST);
/** Large words get a phone size of their own, in steps. */
const PHONE = [36, 30, 24, 21, LEAST];
function phoneClass(look: string, text: string, size: number, caps = false): string {
  const fits = headSize(look, text, 36, look === 'hand' || look === 'bright' || look === 'poster' ? 236 : 264, caps);
  const step = PHONE.find((x) => x <= fits) ?? LEAST;
  return size > step ? ` class="b${step}"` : '';
}

function draw(doc: EmailDoc, ctx: EmailContext): { rows: string; head: string; foot: string; pairs: Pair[] } {
  const s = doc.data.settings;
  const L = lookOf(s), key = L.key, H = HEADLINES[key];
  const font = FONTS[s.font].stack, body = FONTS[L.body].stack;
  const lang = ctx.lang || 'en';
  const middle = key === 'calm';
  /** Words this file writes itself are English. */
  const english = lang === 'en' ? '' : ' lang="en"';
  const pairs: Pair[] = [];
  let at = 0;
  /** `color` where it can be read on `bg`, else the look's own words, else plain dark or white. */
  const on = (color: string, bg: string, or: string = L.ink): string => (contrast(color, bg) >= 4.5 ? color : contrast(or, bg) >= 4.5 ? or : textOn(bg));
  const say = (color: string, bg: string, what = 'words'): string => { pairs.push({ block: at, what, fg: color, bg }); return `color:${color};`; };
  const letters = (stack: string, size: number, line: number, align: Side | '' = '', more = '') => `font-family:${stack};font-size:${size}px;line-height:${line}px;${align ? `text-align:${align};` : ''}${more}`;
  const p = (html: string, style: string, below = 12, attr = '') => `<p${attr} style="margin:0 0 ${below}px;${style}">${html}</p>`;
  const side = (b: Block, usual: Side = middle ? 'center' : 'left'): Side => (b.align === 'auto' ? usual : b.align);
  const cell = (html: string, style: string, bg = '', more = '') => `<td${bg ? ` bgcolor="${bg}"` : ''}${more} style="${bg ? `background-color:${bg};` : ''}${style}">${html}</td>`;
  const box = (html: string, style: string, bg = '') => `${TABLE}<tr>${cell(html, style, bg)}</tr></table>`;
  /** One full row of the email. */
  const row = (html: string, o: { bg?: string; pad?: number; top?: number; bottom?: number; align?: Side; lang?: string; style?: string } = {}) =>
    `<tr>${cell(html, `padding:${o.top ?? 0}px ${o.pad ?? L.pad}px ${o.bottom ?? 0}px;${o.align ? `text-align:${o.align};` : ''}${o.style ?? ''}`, o.bg ?? '', `${(o.pad ?? L.pad) ? ' class="px"' : ''}${o.align ? ` align="${o.align}"` : ''}${o.lang ? ` lang="${esc(o.lang)}"` : ''}`)}</tr>\n`;

  /** `most`: a smaller limit than the room it stands in. */
  function picture(pic: Pic, alt: string, room: number, link = '', align: Side = 'left', most = room): string {
    if (!pic.file) return '';
    const mat = key === 'hand' ? 11 : key === 'letter' ? 7 : 0;
    const w = Math.max(1, Math.min(room - 2 * mat, most, pic.w || room));
    const h = Math.max(1, Math.round((pic.h / (pic.w || 1)) * w));
    const img = `<img src="${esc(ctx.pictures + pic.file)}" width="${w}" height="${h}" alt="${words(alt)}" border="0" style="display:block;width:100%;max-width:${w}px;height:auto;border:0;">`;
    const shown = link ? `<a href="${esc(link)}">${img}</a>` : img;
    if (!mat) return w < room ? `<table ${OPEN} width="${w}" align="${align}" style="width:100%;max-width:${w}px;"><tr><td>${shown}</td></tr></table>` : shown;
    // A snapshot: a white edge, wider below, as from an instant camera (or a thin one, tucked into the letter).
    const edge = key === 'hand' ? 'padding:10px 10px 28px;border:1px solid #dccaa6;' : 'padding:6px;border:1px solid #c3c7cd;';
    return `<table ${OPEN} width="${w + 2 * mat}" align="${align}" style="width:100%;max-width:${w + 2 * mat}px;"><tr>${cell(shown, edge, '#ffffff')}</tr></table>`;
  }

  /** The space around the words belongs to the link, so all of the button can be tapped; the cell carries it for Outlook. */
  function button(label: string, href: string, bg: string, align: Side, own = ''): string {
    const main = own || (contrast(s.color, bg) >= 1.3 ? s.color : contrast(s.accent, bg) >= 1.3 ? s.accent : textOn(bg));
    const open = !own && (key === 'calm' || key === 'hand' || key === 'letter');
    const fill = open ? bg : main;
    const ink = open ? on(main, bg) : textOn(main);
    const line = open ? (key === 'hand' ? `2px dashed ${ink}` : key === 'letter' ? `2px solid ${ink}` : `1px solid ${ink}`) : `1px solid ${fill}`;
    const [stack, size, more] = key === 'poster' ? [font, 21, 'text-transform:uppercase;letter-spacing:1px;'] : key === 'bright' ? [font, 17, 'font-weight:bold;'] : key === 'calm' ? [body, 17, 'letter-spacing:1px;'] : [body, 17, 'font-weight:bold;'];
    const round = key === 'bright' ? 26 : key === 'hand' ? 8 : 0;
    const [v, h] = key === 'bold' ? [16, 30] : [13, 26];
    const type = `${letters(stack, size, 24, 'center', more)}${say(ink, fill, 'the button')}text-decoration:none;`;
    const inner = href ? `<a href="${esc(href)}" style="display:block;padding:${v}px ${h}px;${type}">${words(label)}</a>` : `<span style="display:block;padding:${v}px ${h}px;${type}">${words(label)}</span>`;
    return `<table ${OPEN} align="${align}" style="border-collapse:separate;"><tr>${cell(inner, `border:${line};border-radius:${round}px;mso-padding-alt:${v}px ${h}px;`, fill, ' align="center"')}</tr></table>`;
  }
  function storyLink(label: string, url: string, bg: string, align: Side, color: string): string {
    if (key === 'bold' || key === 'letter' || key === 'classic') {
      const ink = color || on(s.color, bg);
      return `<p style="margin:0;${letters(body, key === 'letter' ? 16 : 17, 24, align, 'font-weight:bold;')}"><a href="${esc(url)}" style="display:inline-block;padding:10px 0;${say(ink, bg, 'the link')}text-decoration:underline;">${words(label)}${key === 'classic' ? '' : '&nbsp;&#8594;'}</a></p>`;
    }
    return button(label, url, bg, align);
  }

  function line(kind: 'part' | 'story'): string {
    const rule = (style: string) => box('&nbsp;', `${style}${EMPTY}`);
    if (key === 'classic') return rule(kind === 'part' ? `border-top:3px double ${s.color};` : 'border-top:1px solid #c5beb0;');
    if (key === 'bright') return `<table ${OPEN} width="96" align="left"><tr>${cell('&nbsp;', `height:8px;${EMPTY}`, contrast(s.accent, L.paper) >= 1.2 ? s.accent : s.color, ' width="96" height="8"')}</tr></table>`;
    if (key === 'bold') return rule(`border-top:${kind === 'part' ? 8 : 4}px solid ${L.ink};`);
    if (key === 'hand') return rule('border-top:2px dashed #b99a6b;');
    if (key === 'poster') return rule(`border-top:4px solid ${s.color};`);
    if (key === 'calm') return `<table ${OPEN} width="56" align="center"><tr>${cell('&nbsp;', `border-top:1px solid ${s.accent};${EMPTY}`, '', ' width="56"')}</tr></table>`;
    return p('&#42; &#42; &#42;', `${letters(body, 18, 24, 'center')}${say(on(s.accent, L.paper), L.paper)}`, 0);
  }

  // ---------- stories ----------
  interface Copy { head: string; rest: string }
  function copy(b: Block, story: StoryInfo, bg: string, lead: boolean, align: Side, room: number): Copy {
    const w = storyWords(b, story, s.button);
    const url = safeLink(story.url);
    const ink = b.color || on(L.ink, bg);
    const quiet = b.color || on(L.muted, bg, ink);
    const size = headSize(key, w.title, b.size || (lead ? H.lead : H.next), room);
    const titleInk = b.color || (key === 'hand' || key === 'letter' || (key === 'classic' && lead) || (key === 'poster' && lead) ? on(s.color, bg) : ink);
    const under = key === 'letter' ? 'underline' : 'none';
    const when = story.eventDate ? eventLine(story.eventDate, story.lang || lang) : '';
    return {
      head: (story.groupName ? p(words(story.groupName), `${letters(body, 14, 20, align, `font-weight:bold;${key === 'classic' || key === 'calm' ? 'text-transform:uppercase;letter-spacing:2px;' : ''}`)}${say(key === 'classic' && !b.color ? on(s.accent, bg, quiet) : quiet, bg)}`, 8) : '')
        + `<h2${phoneClass(key, w.title, size)} style="margin:0 0 ${lead ? 14 : 8}px;${letters(font, size, Math.round(size * H.line), align, H.more)}"><a href="${esc(url)}" style="${say(titleInk, bg, 'the title')}text-decoration:${under};">${large(w.title)}</a></h2>`,
      rest: (when ? p(words(when), `${letters(body, 16, 24, align, 'font-weight:bold;')}${say(b.color || on(key === 'poster' ? s.color : L.ink, bg), bg)}`, 8) : '')
        + (w.summary ? p(words(w.summary), `${letters(body, lead && key !== 'letter' ? L.size + 1 : L.size, L.line, align)}${say(ink, bg)}`, 14) : '')
        + storyLink(w.button, url, bg, align, b.color),
    };
  }
  const photoOf = (b: Block): Pic | null => (s.photos && b.place !== 'none' && b.pic.file ? b.pic : null);
  const tileOf = (n: number, lead: boolean): string => (key === 'bright' ? (lead ? s.color : TILES[(n + (s.lead ? 3 : 0)) % 4]) : key === 'poster' && n % 2 ? '#3a2c24' : '');

  function storyRow(b: Block, story: StoryInfo, n: number, follows: boolean): string {
    const lead = s.lead && n === 0;
    const tile = b.bg || tileOf(n, lead);
    const bleed = !b.bg && (key === 'poster' || (key === 'bright' && lead));
    const bg = tile || L.paper;
    const room = bleed ? WIDTH : WIDTH - 2 * L.pad;
    const inside = bleed ? L.pad : tile ? 22 : 0;
    const align = side(b);
    const photo = photoOf(b);
    const url = safeLink(story.url), alt = altOf(b) || storyWords(b, story, '').title;
    const auto = lead ? (s.style === 'headline' ? 'below' : 'top') : ({ rows: 'left', columns: 'left', headline: 'below', zigzag: n % 2 ? 'right' : 'left', numbered: 'right', stacked: 'top', letter: 'right' } as const)[s.style];
    const place = b.place === 'auto' || b.place === 'none' ? auto : b.place;
    // The number stands beside the words, in the headline lettering.
    const counted = s.style === 'numbered';
    const beside = !!photo && place !== 'top' && place !== 'below';
    const across = room - 2 * inside, wide = Math.round(across * (key === 'letter' ? 0.34 : key === 'hand' ? 0.44 : counted ? 0.32 : 0.4));
    const { head, rest } = copy(b, story, bg, lead, align, across - (beside ? wide + 22 : 0) - (counted ? 76 : 0));
    const withNumber = (html: string, width: number) => (counted
      ? `${TABLE}<tr><td class="stack num" valign="top" width="76" style="width:76px;${letters(font, 72, 72)}${say(b.color || on(s.color, bg), bg, 'the number')}">${n + 1}</td><td class="stack" valign="top" width="${width - 76}">${html}</td></tr></table>` : html);
    let html: string;
    if (!photo) html = box(withNumber(head + rest, room - 2 * inside), `padding:${tile ? 24 : 0}px ${inside}px ${tile ? 26 : 0}px;`);
    else if (place === 'top') {
      const full = !!tile || key === 'classic' || key === 'poster';
      html = `${TABLE}<tr>${cell(picture(photo, alt, room, url, 'center'), full && tile ? '' : 'padding:0 0 18px;', '', ' align="center"')}</tr><tr>${cell(withNumber(head + rest, room - 2 * inside), `padding:${tile || bleed ? 24 : 0}px ${inside}px ${tile || bleed ? 28 : 0}px;`, '', inside && bleed ? ' class="px"' : '')}</tr></table>`;
    } else if (place === 'below') {
      html = `${TABLE}<tr>${cell(withNumber(head, room - 2 * inside), `padding:${tile ? 24 : 0}px ${inside}px 6px;`)}</tr><tr>${cell(picture(photo, alt, room, url), 'padding:0 0 16px;')}</tr><tr>${cell(rest, `padding:0 ${inside}px ${tile ? 26 : 0}px;`)}</tr></table>`;
    } else {
      const pic = `<td class="stack side${place === 'right' ? ' after' : ''}" valign="top" width="${wide}" style="width:${wide}px;padding:4px 0 14px;">${picture(photo, alt, wide, url)}</td>`;
      const gap = `<td class="gap" width="22" style="width:22px;${EMPTY}">&nbsp;</td>`;
      const text = `<td class="stack" valign="top">${withNumber(head + rest, across - wide - 22)}</td>`;
      html = box(`${TABLE}<tr>${place === 'right' ? text + gap + pic : pic + gap + text}</tr></table>`, `padding:${tile || bleed ? 26 : 0}px ${inside}px ${tile || bleed ? 26 : 0}px;`);
    }
    const air = Math.round((b.space / 2) * (key === 'calm' ? 2.6 : 1.6));
    const before = follows && !tile && !bleed ? row(line('story'), { top: air, bottom: key === 'bold' ? 4 : 8 }) : '';
    if (bleed) return row(html, { bg, pad: 0, lang: story.lang });
    return before + row(tile ? box(html, '', tile) : html, { top: air, bottom: air, lang: story.lang });
  }

  /** Two stories side by side, each over its own photo. */
  function pairRow(list: readonly { b: Block; story: StoryInfo; n: number }[]): string {
    const wide = Math.floor((WIDTH - 2 * L.pad - 18) / 2);
    const cells = list.map(({ b, story, n }) => {
      at = b.id;
      const tile = b.bg || tileOf(n, false), bg = tile || L.paper;
      const { head, rest } = copy(b, story, bg, false, side(b), wide - (tile ? 40 : 0));
      const photo = photoOf(b);
      const inner = (photo ? `<tr>${cell(picture(photo, altOf(b) || storyWords(b, story, '').title, wide, safeLink(story.url), 'center'), tile ? '' : 'padding:0 0 14px;', '', ' class="side"')}</tr>` : '')
        + `<tr>${cell(head + rest, tile ? 'padding:20px 20px 24px;' : '')}</tr>`;
      return cell(`${TABLE}${inner}</table>`, `width:${wide}px;`, tile, ` class="stack" valign="top" width="${wide}"${story.lang ? ` lang="${esc(story.lang)}"` : ''}`);
    });
    const air = Math.round((Math.max(...list.map((x) => x.b.space)) / 2) * 1.3);
    return row(`${TABLE}<tr>${cells.join(`<td class="between" width="18" style="width:18px;${EMPTY}">&nbsp;</td>`)}</tr></table>`, { top: air, bottom: air });
  }

  // ---------- the other blocks ----------
  function blockRow(b: Block): string {
    const bg = b.bg || L.paper;
    const ink = b.color || on(L.ink, bg);
    const quiet = b.color || on(L.muted, bg, ink);
    const link = b.color || on(s.color, bg);
    const air = Math.round((b.space / 2) * (middle ? 2.4 : key === 'poster' || key === 'bright' ? 2.6 : 1.6));
    const room = WIDTH - 2 * L.pad - (b.bg ? 44 : 0);
    const align = side(b);
    const put = (html: string) => (html ? row(b.bg ? box(html, 'padding:20px 22px;', b.bg) : html, { top: air, bottom: air }) : '');
    /** A band from edge to edge. */
    const band = (html: string, color: string, v = 22) => row(html, { bg: color, top: v, bottom: v });
    if (b.type === 'text') {
      const size = b.size || L.size;
      const note = key === 'hand' && !b.bg;
      const paper = note ? '#fff0b3' : bg;
      const html = paragraphs(b.text, `${letters(body, size, b.size ? Math.round(size * 1.6) : L.line, align)}${b.text ? say(note ? b.color || on(L.ink, paper) : ink, paper) : ''}`, b.text.includes('](') ? (say(b.color || on(s.color, paper), paper, 'a link'), b.color || on(s.color, paper)) : link);
      return html && note ? row(box(html, 'padding:20px 22px;border:1px solid #e3cc78;', paper), { top: air, bottom: air }) : put(html);
    }
    if (b.type === 'heading') {
      if (!b.text) return '';
      const caps = !b.bg && (key === 'classic' || key === 'bold' || key === 'letter');
      const size = headSize(key, b.text, b.size || H.heading, room - (key === 'bright' || key === 'hand' ? 70 : 0), caps);
      const h2 = (color: string, back: string, where: Side, more = '') => `<h2${phoneClass(key, b.text, size, caps)} style="margin:0;${letters(font, size, Math.round(size * (key === 'calm' ? 1.3 : H.line + 0.06)), where, H.more + more)}${say(b.color || color, back)}">${large(b.text)}</h2>`;
      if (b.bg) return put(h2(ink, bg, align));
      if (key === 'classic') return put(box(h2(on(s.color, bg), bg, side(b, 'center'), 'text-transform:uppercase;letter-spacing:3px;'), `border-top:1px solid ${s.color};border-bottom:1px solid ${s.color};padding:9px 0;`));
      if (key === 'bright') return put(`<table ${OPEN} align="${align}"><tr>${cell(h2(textOn(s.accent), s.accent, align), 'padding:9px 20px 10px;border-radius:0 22px 22px 0;', s.accent)}</tr></table>`);
      if (key === 'bold') return put(box(h2(on(s.color, bg), bg, align, 'text-transform:uppercase;'), `border-top:10px solid ${L.ink};padding:14px 0 0;`));
      if (key === 'hand') return put(`<table ${OPEN} align="center"><tr>${cell(h2(textOn(s.accent), s.accent, 'center'), 'padding:4px 34px 6px;', s.accent)}</tr></table>`);
      if (key === 'poster') return band(h2(textOn(s.color), s.color, align), s.color, 16);
      if (key === 'calm') return put(`${line('story')}<div style="clear:both;${EMPTY}height:22px;">&nbsp;</div>${h2(on(s.color, bg), bg, align, 'font-style:italic;')}`);
      return put(h2(ink, bg, align, 'text-transform:uppercase;letter-spacing:1px;'));
    }
    if (b.type === 'button') return b.label ? put(button(b.label, safeLink(b.url), bg, side(b, key === 'letter' || key === 'bold' ? 'left' : 'center'), b.color)) : '';
    if (b.type === 'quote') {
      if (!b.text) return '';
      const size = headSize(key, b.text, b.size || H.quote, room - 60);
      const said = (color: string, back: string, where: Side, more = '') => p(large(b.text).replace(/\n/g, '<br>'), `${letters(font, size, Math.round(size * (H.line + 0.16)), where, more)}${say(b.color || color, back)}`, b.who ? 10 : 0, phoneClass(key, b.text, size))
        + (b.who ? p(`&#8212;&nbsp;${words(b.who)}`, `${letters(body, 16, 24, where)}${say(b.color || on(L.muted, back, color), back)}`, 0) : '');
      if (b.bg) return put(said(ink, bg, align));
      if (key === 'classic') return put(box(said(on(s.accent, bg), bg, side(b, 'center'), 'font-style:italic;'), `border-top:3px double ${s.accent};border-bottom:3px double ${s.accent};padding:20px 24px;`));
      if (key === 'bright') return band(said(textOn(s.accent), s.accent, align, 'font-weight:bold;'), s.accent, 28);
      if (key === 'bold') return put(box(said(ink, bg, align, 'font-weight:900;letter-spacing:-1px;'), `border-left:14px solid ${s.color};padding:2px 0 4px 22px;`));
      if (key === 'hand') return put(box(said(on(s.color, bg), bg, side(b, 'center')), 'border:2px dashed #b99a6b;padding:20px 24px;'));
      if (key === 'poster') return band(said(textOn(s.accent), s.accent, align, 'text-transform:uppercase;letter-spacing:1px;'), s.accent, 30);
      if (key === 'calm') return put(said(on(s.color, bg), bg, align, 'font-style:italic;'));
      return put(box(said(ink, bg, align), `border-left:2px solid ${s.accent};padding:0 0 0 24px;`));
    }
    if (b.type === 'video') {
      const url = videoLink(b.url, ctx.site), label = b.label || 'Watch the video';
      const poster = picture(b.pic, altOf(b) || label, room, url, middle ? 'center' : 'left');
      const said = url ? `<a href="${esc(url)}" style="display:inline-block;padding:10px 0;${say(link, bg, 'the link')}text-decoration:underline;">&#9654;&nbsp;${words(label)}</a>` : `&#9654;&nbsp;${words(label)}`;
      return put((poster ? box(poster, 'padding:0 0 6px;') : '') + p(said, `${letters(body, 18, 26, align, 'font-weight:bold;')}${say(ink, bg)}`, 0));
    }
    if (b.type === 'sponsor') {
      if (!b.label && !b.pic.file) return '';
      const url = safeLink(b.url);
      const name = b.label ? (url ? `<a href="${esc(url)}" style="${say(link, bg, 'the link')}text-decoration:underline;">${words(b.label)}</a>` : words(b.label)) : '';
      const shown = picture(b.pic, altOf(b) || b.label, room - 40, url, 'center', 320);
      const edge = key === 'hand' ? '2px dashed #b99a6b' : key === 'bold' ? `2px solid ${L.ink}` : `1px solid ${on(L.muted, bg, ink)}`;
      return put(`${TABLE}<tr>${cell(p(english ? '<span lang="en">Sponsor</span>' : 'Sponsor', `${letters(body, 14, 20, 'center', 'letter-spacing:1px;')}${say(quiet, bg)}`, 10)
        + (shown ? box(shown, 'padding:0 0 10px;') : '') + (name ? p(name, `${letters(body, 18, 26, 'center', 'font-weight:bold;')}${say(ink, bg)}`, 0) : ''), `border:${edge};padding:18px 20px;`, '', ' align="center"')}</tr></table>`);
    }
    if (b.type === 'social') {
      const links = b.links.map((l) => ({ label: l.label, url: safeLink(l.url) })).filter((l) => l.url && l.label);
      return links.length ? put(p(links.map((l) => `<a href="${esc(l.url)}" style="display:inline-block;padding:10px 12px;${say(link, bg, 'a link')}text-decoration:underline;">${words(l.label)}</a>`).join(' '), letters(body, 17, 24, side(b, 'center'), 'font-weight:bold;'), 0)) : '';
    }
    if (b.type === 'divider') return b.bg ? put(line('part')) : row(line('part'), { top: air + 4, bottom: air + 4 });
    if (b.type === 'picture' || b.type === 'design') {
      const whole = !b.bg && (key === 'poster' || key === 'bright');
      const html = picture(b.pic, altOf(b), whole ? WIDTH : room, safeLink(b.url), 'center');
      return whole && html ? row(html, { pad: 0, top: air, bottom: air, align: 'center' }) : put(html);
    }
    return '';
  }

  // ---------- the name line and the end ----------
  const name = noMergeTags(ctx.orgName);
  const issue = noMergeTags([ctx.group ? `${ctx.group} edition` : '', ctx.month].filter(Boolean).join(' · '));
  const fit = (size: number) => nameSize(key, name, name.length > 26 ? Math.round(size * 0.6) : name.length > 14 ? Math.round(size * 0.78) : size, WIDTH - 2 * L.pad - (key === 'hand' ? 40 : 0));
  const title = (size: number, ratio: number, color: string, bg: string, align: Side, more = '') => `<p class="mast" style="margin:0;${letters(font, fit(size), Math.round(fit(size) * ratio), align, more)}${say(color, bg, 'the name line')}">${esc(name)}</p>`;
  const dated = (color: string, bg: string, align: Side, stack = body, size = 16, more = '') => (issue ? `<p style="margin:0;${letters(stack, size, Math.round(size * 1.5), align, more)}${say(color, bg, 'the date line')}">${esc(issue)}</p>` : '');
  function head(): string {
    const { paper, ink, muted } = L, main = on(s.color, paper);
    if (key === 'classic') return row(title(54, 1.12, main, paper, 'center', 'font-weight:bold;'), { top: 34, bottom: 18, align: 'center' })
      + row(box(dated(ink, paper, 'center', body, 16, 'font-style:italic;') || '&nbsp;', `border-top:4px double ${s.color};border-bottom:1px solid ${s.color};padding:8px 0;`), { bottom: 14 });
    if (key === 'bright') return row(title(58, 1, textOn(s.accent), s.accent, 'left', 'font-weight:bold;letter-spacing:-1px;'), { bg: s.accent, top: 38, bottom: 26 })
      + (issue ? row(dated(textOn(s.color), s.color, 'left', body, 16, 'font-weight:bold;'), { bg: s.color, top: 9, bottom: 9 }) : '');
    if (key === 'bold') return row('&nbsp;', { bg: ink, pad: 0, style: `height:14px;${EMPTY}` })
      + row(`${TABLE}<tr><td class="stack" valign="bottom">${title(28, 1.1, on(s.color, paper), paper, 'left', 'font-weight:900;letter-spacing:-1px;')}</td><td class="stack" valign="bottom">${dated(muted, paper, 'right', body, 16, 'font-weight:bold;')}</td></tr></table>`, { top: 20, bottom: 26 });
    if (key === 'hand') return row(box(title(50, 1.3, main, paper, 'center', 'font-weight:bold;') + dated(ink, paper, 'center', font, 18), 'border:2px dashed #b99a6b;padding:16px 18px 18px;'), { top: 26, bottom: 14 });
    if (key === 'poster') return row(title(92, 1.02, textOn(s.color), s.color, 'left', 'text-transform:uppercase;'), { bg: s.color, top: 30, bottom: 22 })
      + (issue ? row(dated(on(s.color, paper), paper, 'left', font, 21, 'text-transform:uppercase;letter-spacing:2px;'), { top: 14, bottom: 14 }) : '');
    if (key === 'calm') return row(title(22, 1.5, main, paper, 'center', 'letter-spacing:5px;text-transform:uppercase;') + dated(muted, paper, 'center', body, 17, 'font-style:italic;'), { top: 58, bottom: 34, align: 'center' });
    // An airmail envelope's edge, then a letterhead.
    const stripe = [s.accent, paper, s.color, paper];
    return row(`${TABLE}<tr>${Array.from({ length: 24 }, (_, i) => cell('&nbsp;', `height:12px;${EMPTY}`, stripe[i % 4], ' width="25" height="12"')).join('')}</tr></table>`, { pad: 0 })
      + row(title(26, 1.3, main, paper, 'right', 'font-weight:bold;') + (ctx.email ? p(words(ctx.email), `${letters(body, 16, 24, 'right')}${say(muted, paper)}`, 22) : '') + dated(ink, paper, 'left', body, 16), { top: 34, bottom: 18 });
  }
  function foot(): string {
    const [bg, ink] = key === 'bright' ? [s.color, textOn(s.color)] : key === 'bold' ? [L.ink, L.paper] : key === 'poster' ? [s.color, textOn(s.color)] : [L.paper, on(L.muted, L.paper)];
    const align: Side = key === 'bold' || key === 'letter' || key === 'poster' || key === 'bright' ? 'left' : 'center';
    const type = letters(body, 15, 24, align) + say(ink, bg, 'the end');
    const small = p(words([ctx.publisher, ctx.email].filter(Boolean).join(' · ')), type, 4)
      + p(`<a href="${UNSUBSCRIBE_MARKER}" style="display:inline-block;padding:11px 0;color:${ink};text-decoration:underline;"${english}>Unsubscribe</a>`, type, 0) + p(POSTAL_MARKER, type, 0);
    const signed = key === 'letter' ? row(p(esc(name), `${letters(FONTS.hand.stack, 30, 44, 'left')}${say(on(s.color, L.paper), L.paper)}`, 0), { top: 18, bottom: 20 }) : '';
    const edge = key === 'classic' ? `border-top:4px double ${s.color};` : key === 'hand' ? 'border-top:2px dashed #b99a6b;' : key === 'letter' || key === 'calm' ? `border-top:1px solid ${key === 'calm' ? s.accent : '#c3c7cd'};` : '';
    return signed + (key === 'poster' || key === 'bright' || key === 'bold' ? '' : row('&nbsp;', { style: EMPTY, top: 10 })) + row(edge ? box(small, `${edge}padding:20px 0 0;`) : small, { bg, top: edge ? 0 : 26, bottom: 30 });
  }

  // ---------- all of it ----------
  let rows = '', n = 0;
  const list = doc.data.blocks;
  const storyAt = (i: number): StoryInfo | null => (list[i]?.type === 'story' ? ctx.stories[list[i].slug] ?? null : null);
  let follows = false;
  for (let i = 0; i < list.length; i++) {
    const b = list[i], story = storyAt(i);
    at = b.id;
    if (b.type === 'story') {
      if (!story) continue;
      const next = storyAt(i + 1);
      const free = (x: Block) => x.place === 'auto' || x.place === 'top' || x.place === 'none';
      if (s.style === 'columns' && !(s.lead && n === 0) && next && free(b) && free(list[i + 1])) {
        rows += pairRow([{ b, story, n }, { b: list[i + 1], story: next, n: n + 1 }]);
        n += 2; i++;
      } else rows += storyRow(b, story, n++, follows);
      follows = true;
      continue;
    }
    const html = blockRow(b);
    if (html) { rows += html; follows = false; }
  }
  at = 0;
  return { head: head(), rows, foot: foot(), pairs };
}

export function emailHtml(doc: EmailDoc, ctx: EmailContext): string {
  const L = lookOf(doc.data.settings);
  const { head, rows, foot } = draw(doc, ctx);
  // The preheader: the preview line, then blank characters so a mail list doesn't go on into the first block.
  const pre = doc.preview ? `<div style="display:none;max-height:0;max-width:0;overflow:hidden;opacity:0;mso-hide:all;font-size:1px;line-height:1px;color:${L.page};">${words(doc.preview)}${'&#8199;&#847; '.repeat(40)}</div>\n` : '';
  const around = L.key === 'bold' || L.key === 'poster' ? 0 : 24;
  return foldLines(`<!DOCTYPE html>
<html lang="${esc(ctx.lang || 'en')}" xmlns="http://www.w3.org/1999/xhtml">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<title>${words(doc.subject || ctx.orgName)}</title>
<!--[if mso]><style>table{border-collapse:collapse}h2,p,a,td{mso-line-height-rule:exactly}</style><![endif]-->
<style>@media only screen and (max-width:599px){.wrap{width:100%!important}.stack{display:block!important;width:100%!important;box-sizing:border-box!important}.stack table{float:none!important}.gap{display:none!important}.between{display:block!important;width:100%!important;height:18px!important}.side img,.side table{width:100%!important;max-width:100%!important;height:auto!important}.px{padding-left:20px!important;padding-right:20px!important}.mast{font-size:${nameSize(L.key, noMergeTags(ctx.orgName), L.key === 'poster' ? 52 : L.key === 'calm' ? 18 : L.key === 'letter' || L.key === 'bold' ? 24 : 36, L.key === 'hand' ? 240 : 300)}px!important;line-height:1.2!important}${PHONE.map((x) => `.b${x}{font-size:${x}px!important;line-height:1.2!important}`).join('')}.num{padding:0 0 10px!important}.after{padding-top:20px!important}}</style>
</head>
<body style="margin:0;padding:0;background-color:${L.page};">
${pre}${TABLE}<tr><td align="center" bgcolor="${L.page}" style="background-color:${L.page};padding:${around}px 0;">
<!--[if mso]><table ${OPEN} width="600" align="center"><tr><td><![endif]-->
<table ${OPEN} class="wrap" width="100%" bgcolor="${L.paper}" style="border-collapse:collapse;max-width:600px;margin:0 auto;word-break:break-word;overflow-wrap:anywhere;background-color:${L.paper};color:${L.ink};">
${head}${rows}${foot}</table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr></table>
</body>
</html>
`);
}

// ---------- the look picker ----------
/** A small made-up picture (a field, hills and a sun) for the look picker. */
const SCENE = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 12 8"><path fill="#9fc6cf" d="M0 0h12v8H0z"/><circle cx="9" cy="2.4" r="1.1" fill="#f7d774"/><path fill="#557f74" d="M0 5l3-2 3 2 3-1.6L12 5v3H0z"/><path fill="#8a9a45" d="M0 6.2l12-.9V8H0z"/></svg>')}#`;
/** What the look picker shows: the generator's own email for a few made-up words, with nothing in it to press. */
export function lookSample(key: string, settings: Settings, orgName: string): string {
  const file = `${'0'.repeat(64)}.jpg`;
  const story = (id: number) => ({ ...newBlock('story', id), slug: `s${id}`, pic: { ...NO_PIC, full: file, file, w: 1200, h: 800, alt: '-' } });
  const data = wearLook({ settings: { ...DEFAULT_SETTINGS, color: settings.color, accent: settings.accent, own: settings.own }, blocks: [story(1), { ...newBlock('heading', 2), text: 'This week' }, story(3), story(4)], next: 5 }, key);
  const info = (title: string): StoryInfo => ({ slug: '', title, summary: 'A few warm words about the day and the people in it.', url: 'https://example.invalid/', group: '', groupName: '', eventDate: '' });
  return emailHtml({ subject: '', preview: '', data }, { site: 'https://example.invalid', pictures: SCENE, orgName, publisher: '', email: '', group: '', month: 'Today', stories: { s1: info('A table for everyone'), s3: info('Singing on the hill'), s4: info('New seats, old friends') } })
    .replace(/<(\/?)a\b[^>]*?(?:\sstyle="([^"]*)")?>/g, (_m, close: string, style?: string) => (close ? '</span>' : `<span style="${style ?? ''}">`))
    .replace('<body style="', '<body style="overflow:hidden;');
}
export const lookSamples = (settings: Settings, orgName: string): Record<string, string> => Object.fromEntries(LOOKS.map((l) => [l.key, lookSample(l.key, settings, orgName)]));

/** The plain text version: what each block says, with its links written out. */
export function emailText(doc: EmailDoc, ctx: EmailContext): string {
  const s = doc.data.settings;
  const out: string[] = [noMergeTags([ctx.orgName, ctx.group ? `${ctx.group} edition` : '', ctx.month].filter(Boolean).join(' · '))];
  for (const b of doc.data.blocks) {
    const url = safeLink(b.url);
    let part: (string | false)[] = [];
    if (b.type === 'story') {
      const story = ctx.stories[b.slug];
      if (story) { const w = storyWords(b, story, s.button); part = [w.title.toUpperCase(), !!story.eventDate && eventLine(story.eventDate, story.lang || ctx.lang), w.summary, `${w.button}: ${safeLink(story.url)}`]; }
    } else if (b.type === 'text') part = [plainParagraphs(b.text)];
    else if (b.type === 'heading') part = [!!b.text && `== ${b.text} ==`];
    else if (b.type === 'button') part = [!!b.label && !!url && `${b.label}: ${url}`];
    else if (b.type === 'quote') part = [!!b.text && `"${b.text}"`, !!b.who && `- ${b.who}`];
    else if (b.type === 'video') { const v = videoLink(b.url, ctx.site); part = [!!v && `${b.label || 'Watch the video'}: ${v}`]; }
    else if (b.type === 'sponsor') part = [!!b.label && `Sponsor: ${b.label}`, !!b.label && url];
    else if (b.type === 'social') part = b.links.map((l) => !!safeLink(l.url) && !!l.label && `${l.label}: ${safeLink(l.url)}`);
    else if (b.type === 'divider') part = ['----------'];
    else if (b.type === 'picture' || b.type === 'design') part = [!!b.pic.file && !!altOf(b) && `[Picture: ${altOf(b)}]`, url];
    const words = part.filter(Boolean).join('\n');
    if (words) out.push(noMergeTags(words));
  }
  out.push([noMergeTags([ctx.publisher, ctx.email].filter(Boolean).join(' · ')), `Unsubscribe: ${UNSUBSCRIBE_MARKER}`, POSTAL_MARKER].filter(Boolean).join('\n'));
  return out.join('\n\n') + '\n';
}

export interface Check { text: string; block: number; kind: 'subject' | 'alt' | 'story' | 'link' | 'picture' | 'size' | 'color' | 'empty' }
export const byteSize = (html: string): number => new TextEncoder().encode(html).length;

/** Pairs of word and background colors in this very email that are hard to read (under 4.5 to 1), each named once. */
export function hardToRead(doc: EmailDoc, ctx: EmailContext): { block: number; what: string; ratio: number }[] {
  const seen = new Set<string>();
  return draw(doc, ctx).pairs.flatMap((pair) => {
    const ratio = contrast(pair.fg, pair.bg), id = `${pair.block}:${pair.what}`;
    if (ratio >= 4.5 || seen.has(id)) return [];
    seen.add(id);
    return [{ block: pair.block, what: pair.what, ratio: Math.floor(ratio * 10) / 10 }];
  });
}

/** What to put right before using an edition. Nothing here stops a save. */
export function checklist(doc: EmailDoc, ctx: EmailContext, bytes = byteSize(emailHtml(doc, ctx))): Check[] {
  const out: Check[] = [];
  const { blocks, settings } = doc.data;
  const at = (id: number) => { const i = blocks.findIndex((b) => b.id === id); return i < 0 ? '' : `Block ${i + 1} (${TYPE_NAMES[blocks[i].type]})`; };
  if (!doc.subject) out.push({ kind: 'subject', block: 0, text: 'Add a subject line.' });
  if (!blocks.length) out.push({ kind: 'empty', block: 0, text: 'Add a story or a block.' });
  for (const b of blocks) {
    const add = (kind: Check['kind'], text: string) => out.push({ kind, block: b.id, text: `${at(b.id)}: ${text}` });
    const badLink = (url: string, ok: boolean) => { if (url && !ok) add('link', 'the link must be a full address starting with https://, http:// or mailto:.'); };
    let shown = !!b.pic.file;
    if (b.type === 'story') {
      const story = ctx.stories[b.slug];
      shown &&= settings.photos && b.place !== 'none' && !!story;
      if (!story) add('story', 'this story is no longer on the site, so it is left out. Remove it.');
      else if (settings.photos && b.place !== 'none' && !b.pic.file && b.pic.from) add('picture', 'its photo isn’t ready for email, so it shows without one.');
    }
    if (shown && b.pic.raw) add('picture', 'its photo is still the full-size original, which is slow to open and can look wrong in Outlook. Open this edition with JavaScript turned on, wait for the photos to be made ready, then save.');
    if (b.type === 'picture' && !b.pic.file) add('picture', 'choose a picture.');
    if (b.type === 'design' && !b.pic.file) add('picture', 'choose a design.');
    if (shown && !altOf(b) && !((b.type === 'sponsor' || b.type === 'video') && b.label)) add('alt', 'describe the picture for people who can’t see it.');
    if (b.type === 'button') { badLink(b.url, !!safeLink(b.url)); if (!b.label || !b.url) add('empty', 'give the button words and a link.'); }
    if (b.type === 'picture' || b.type === 'design' || b.type === 'sponsor') badLink(b.url, !!safeLink(b.url));
    if (b.type === 'video') {
      if (!b.url) add('link', 'add the video link.');
      else if (!videoLink(b.url, ctx.site)) add('link', 'use a YouTube or Vimeo address, or a page of this site, starting with https://.');
    }
    if (b.type === 'social') b.links.forEach((l) => { badLink(l.url, !!safeLink(l.url)); if (l.url && !l.label) add('empty', 'give every link a name.'); });
    if (b.type === 'text') for (const m of b.text.matchAll(/\]\(([^)\s]*)\)/g)) if (!safeLink(m[1])) add('link', 'a link in the words is not a full address.');
    if ((b.type === 'text' || b.type === 'heading' || b.type === 'quote') && !b.text) add('empty', 'has no words yet.');
  }
  for (const h of hardToRead(doc, ctx)) out.push({ kind: 'color', block: h.block, text: `${at(h.block) || 'The design'}: the colors of ${h.what} are hard to read (${h.ratio} to 1; aim for 4.5).` });
  if (bytes > SIZE_WARNING) out.push({ kind: 'size', block: 0, text: `The email is ${Math.round(bytes / 1024)} KB. Gmail cuts off messages above 102 KB, so remove some blocks.` });
  return out;
}
