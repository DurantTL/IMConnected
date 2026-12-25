// Pasted content reduced to what stories allow (issue #221): paragraphs, headings, quotes, lists, bold, italic and links.
// The HTML is read into a detached document that runs and loads nothing; only characters and those formats come out.
// Nothing pasted is ever put on the page as HTML.
import { linkHref, type Cell, type Link } from '../../lib/canvas-markdown';
import type { Piece } from '../../lib/canvas-ops';
import { paragraphs } from './view';

/** `lost` names what the story can't hold where it went, to be said. */
export interface Pasted { pieces: Piece[]; pictures: number; lost: string[] }

const HEADING_MAX = 300;

const SKIP = new Set(['SCRIPT', 'STYLE', 'HEAD', 'META', 'LINK', 'TITLE', 'TEMPLATE', 'NOSCRIPT', 'IFRAME', 'OBJECT', 'EMBED', 'SVG', 'MATH', 'BUTTON', 'SELECT', 'INPUT', 'TEXTAREA', 'O:P', 'V:IMAGEDATA', 'V:SHAPE', 'V:SHAPETYPE', 'W:SDTPR', 'XML']);
const PICTURE = new Set(['IMG', 'PICTURE', 'VIDEO', 'AUDIO', 'CANVAS']);
const BLOCK = new Set(['P', 'DIV', 'SECTION', 'ARTICLE', 'HEADER', 'FOOTER', 'MAIN', 'ASIDE', 'NAV', 'FIGURE', 'FIGCAPTION', 'TABLE', 'TBODY', 'THEAD', 'TFOOT', 'TR', 'DL', 'DT', 'DD', 'CENTER', 'ADDRESS', 'PRE', 'BODY', 'HTML', 'FORM', 'FIELDSET', 'HR']);
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007f\u2028\u2029]/g;

interface Format { b: boolean; i: boolean; a?: Link }

/** Word marks list paragraphs with a class or an mso-list style, and types the bullet itself. */
const wordListItem = (el: Element) => /mso-list\s*:(?!\s*ignore)/i.test(el.getAttribute('style') ?? '') || /(^|\s)MsoList(Paragraph|Bullet|Number)/i.test(el.getAttribute('class') ?? '');
const wordIgnored = (el: Element) => /mso-list\s*:\s*ignore/i.test(el.getAttribute('style') ?? '');
const hidden = (el: Element) => /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden|mso-hide\s*:\s*all)/i.test(el.getAttribute('style') ?? '');
const BULLET = /^\s*(?:[•·‣◦▪■□●○§ØüÞ*-]|\(?(?:\d{1,3}|[a-z]|[ivx]{1,5})[.)])[\s\u00a0]+/i;

export function readHtml(html: string): Pasted {
  const doc = new DOMParser().parseFromString(html, 'text/html'); // inert: no script runs and nothing is fetched
  const pieces: Piece[] = [];
  let pictures = 0;
  const lost = new Set<string>();
  let cells: Cell[] = [];
  let kind: 'para' | 'heading' | 'quote' | 'item' = 'para';
  let level: 2 | 3 = 2;
  let quotation = 0; // which outermost blockquote the words are in
  let items: string[] | null = null;

  const flush = () => {
    // Spaces as a browser would show them: runs collapse, none at the ends of a line.
    const out: Cell[] = [];
    for (const cell of cells) {
      const last = out[out.length - 1];
      if (cell.c === ' ' && (!last || last.c === ' ' || last.c === '\n')) continue;
      if (cell.c === '\n') { while (out.length && out[out.length - 1].c === ' ') out.pop(); }
      out.push(cell);
    }
    while (out.length && /^[ \n]$/.test(out[out.length - 1].c)) out.pop();
    while (out.length && out[0].c === '\n') out.shift();
    cells = [];
    const words = out.map((c) => (c.c === '\n' ? ' ' : c.c)).join('').trim();
    if (!words) return;
    // Headings and lists are plain words. (A heading is bold already, so bold in one is no loss.)
    const losing = () => { if (out.some((c) => c.a)) lost.add('links'); if (out.some((c) => c.i || kind === 'item' && c.b)) lost.add('bold and italic'); };
    if (kind === 'item') { losing(); (items ??= []).push(words); return; }
    endList();
    if (kind === 'heading' && Array.from(words).length <= HEADING_MAX) { losing(); pieces.push({ type: 'heading', level, text: words }); return; }
    if (kind === 'heading') lost.add('heading');
    // Two breaks in a row are a new paragraph.
    for (const part of paragraphs(out)) {
      while (part.length && /^[ \n]$/.test(part[part.length - 1].c)) part.pop();
      if (part.length) pieces.push(kind === 'quote' ? { type: 'quote', cells: part, group: quotation } : { type: 'para', cells: part });
    }
  };
  const endList = () => { if (items) { pieces.push({ type: 'list', items }); items = null; } };

  function text(value: string, format: Format, pre: boolean) {
    const clean = value.replace(CONTROL, '').replace(/[\t\r\u00a0]/g, ' ');
    for (const c of pre ? clean : clean.replace(/[ \n]+/g, ' ')) {
      cells.push({ c, ...(c === '\n' ? { br: '\\' } : {}), ...(format.b && c !== '\n' ? { b: '**' as const } : {}), ...(format.i && c !== '\n' ? { i: '*' as const } : {}), ...(format.a ? { a: format.a } : {}) });
    }
  }

  function walk(node: Node, format: Format, pre: boolean, depth: number) {
    if (node.nodeType === 3) { text(node.nodeValue ?? '', format, pre); return; }
    if (node.nodeType !== 1 || depth > 200) return; // comments and the rest
    const el = node as Element;
    const tag = el.tagName.toUpperCase();
    if (PICTURE.has(tag)) { pictures++; return; }
    if (SKIP.has(tag) || hidden(el) || wordIgnored(el)) return;
    if (tag === 'BR') { if (el.getAttribute('class') !== 'Apple-interchange-newline') cells.push({ c: '\n', br: '\\' }); return; }

    const next: Format = { ...format };
    const style = el.getAttribute('style') ?? '';
    if (tag === 'B' || tag === 'STRONG') next.b = true;
    if (tag === 'I' || tag === 'EM' || tag === 'CITE') next.i = true;
    // Google Docs wraps everything in <b style="font-weight:normal"> and marks words with styled spans.
    const weight = /(?:^|;)\s*font-weight\s*:\s*([a-z0-9]+)/i.exec(style)?.[1];
    if (weight) next.b = /^(bold|bolder|[6-9]00)$/i.test(weight);
    const slant = /(?:^|;)\s*font-style\s*:\s*([a-z]+)/i.exec(style)?.[1];
    if (slant) next.i = /^(italic|oblique)$/i.test(slant);
    if (tag === 'A') {
      const address = el.getAttribute('href') ?? '';
      const href = linkHref(address);
      if (!href && address.trim() && !address.startsWith('#')) lost.add('links');
      next.a = href ? { href } : undefined;
    }

    const heading = /^H([1-6])$/.exec(tag);
    const listItem = tag === 'LI' || ((tag === 'P' || tag === 'DIV') && wordListItem(el));
    const block = BLOCK.has(tag) || heading || listItem || tag === 'BLOCKQUOTE' || tag === 'UL' || tag === 'OL';
    if (!block) {
      for (const child of el.childNodes) walk(child, next, pre, depth + 1);
      if (tag === 'TD' || tag === 'TH') cells.push({ c: ' ' });
      return;
    }
    flush();
    const before = kind, beforeLevel = level;
    if (heading) { kind = 'heading'; level = Number(heading[1]) <= 2 ? 2 : 3; next.b = false; }
    else if (listItem) kind = 'item';
    else if (tag === 'BLOCKQUOTE') { if (kind !== 'quote') quotation++; kind = 'quote'; }
    const start = cells.length;
    for (const child of el.childNodes) walk(child, next, pre || tag === 'PRE', depth + 1);
    // Word's typed bullet, where it was not marked to be ignored.
    if (listItem && tag !== 'LI') {
      const typed = BULLET.exec(cells.slice(start).map((c) => c.c).join(''));
      if (typed) cells.splice(start, Array.from(typed[0]).length);
    }
    flush();
    kind = before;
    level = beforeLevel;
    if (tag === 'UL' || tag === 'OL') endList();
  }

  walk(doc.body, { b: false, i: false }, false, 0);
  flush();
  endList();
  return { pieces, pictures, lost: [...lost] };
}

/** What to say about formats a paste could not keep. */
export function lostWords(lost: readonly string[]): string {
  const formats = lost.filter((l) => l !== 'heading');
  return [
    lost.includes('heading') ? `A pasted heading was longer than ${HEADING_MAX} characters, so it went in as a paragraph.` : '',
    formats.length ? `Some ${formats.join(' and ')} could not be kept.` : '',
  ].filter(Boolean).join(' ');
}

/** Plain text: blank lines part paragraphs, single new lines stay new lines. */
export function readText(value: string): Piece[] {
  return value.replace(/\r\n?/g, '\n').replace(CONTROL, '').replace(/\t/g, ' ').split(/\n[ \n]*\n/).flatMap((part) => {
    const lines = part.split('\n').map((l) => l.trim()).filter(Boolean);
    if (!lines.length) return [];
    const cells: Cell[] = [];
    lines.forEach((line, i) => { if (i) cells.push({ c: '\n', br: '\\' }); for (const c of line) cells.push({ c }); });
    return [{ type: 'para' as const, cells }];
  });
}

/** Text as typed into a one-line field: no line breaks. Spaces at the ends are kept, as they may join words. */
export const oneLine = (value: string) => value.replace(CONTROL, '').replace(/[\r\n\t]+/g, ' ');
