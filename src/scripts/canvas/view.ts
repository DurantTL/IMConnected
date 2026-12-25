// The canvas's text on the page: building the editable elements from characters, reading them back, and the caret
// (issue #221). Elements are built one node at a time; stored text is never set as HTML.
import { isLinkUrl, writeRich, type Bold, type Cell, type Italic, type Link, type Para } from '../../lib/canvas-markdown';
import { parasOf, toCells } from '../../lib/canvas-ops';
import type { StoryBlock } from '../../lib/story-blocks';

/** The elements the caret can be in: a paragraph, a heading or a list item. */
export const UNIT = '[data-unit]';

/** Fills one unit with its characters. */
export function fill(doc: Document, unit: HTMLElement, cells: readonly Cell[]): void {
  unit.replaceChildren();
  interface Frame { el: Node; key: unknown }
  const stack: Frame[] = [{ el: unit, key: null }];
  let text = '';
  let raw: HTMLElement | null = null;
  const flush = () => {
    if (!text) return;
    (raw ?? stack[stack.length - 1].el).appendChild(doc.createTextNode(text));
    text = '';
  };
  for (const cell of cells) {
    const wanted: { key: unknown; make: () => Element }[] = [];
    if (cell.a) wanted.push({ key: cell.a, make: () => { const a = doc.createElement('a'); if (isLinkUrl(cell.a!.href)) a.setAttribute('href', cell.a!.href); a.tabIndex = -1; if (cell.a!.inner) a.dataset.inner = ''; return a; } });
    if (cell.b) wanted.push({ key: cell.b, make: () => { const el = doc.createElement('strong'); el.dataset.d = cell.b!; return el; } });
    if (cell.i) wanted.push({ key: cell.i === '*' ? 'i*' : 'i_', make: () => { const el = doc.createElement('em'); el.dataset.d = cell.i!; return el; } });
    let same = 0;
    while (same < wanted.length && stack[same + 1]?.key === wanted[same].key) same++;
    if (same !== wanted.length || stack.length !== wanted.length + 1) {
      flush();
      raw = null;
      stack.length = same + 1;
      for (let i = same; i < wanted.length; i++) {
        const el = wanted[i].make();
        stack[stack.length - 1].el.appendChild(el);
        stack.push({ el, key: wanted[i].key });
      }
    }
    if (cell.s !== undefined && cell.s === cell.c) {
      // Characters written bare that would otherwise be escaped: kept together so they are written the same way again.
      if (!raw) { flush(); raw = doc.createElement('span'); raw.dataset.raw = ''; stack[stack.length - 1].el.appendChild(raw); }
      text += cell.c;
      continue;
    }
    if (raw) { flush(); raw = null; }
    if (cell.c === '\n') {
      flush();
      if (cell.br !== undefined) { const br = doc.createElement('br'); br.dataset.br = cell.br; stack[stack.length - 1].el.appendChild(br); }
      else { const span = doc.createElement('span'); span.dataset.soft = ''; span.textContent = ' '; stack[stack.length - 1].el.appendChild(span); }
    } else if (cell.s !== undefined) {
      flush();
      const span = doc.createElement('span');
      span.dataset.src = cell.s;
      span.dataset.c = cell.c;
      span.textContent = cell.c;
      stack[stack.length - 1].el.appendChild(span);
    } else text += cell.c;
  }
  flush();
  // An empty line, or one ending in a break, needs something for the caret to stand on.
  if (!cells.length || cells[cells.length - 1].c === '\n') { const br = doc.createElement('br'); br.dataset.filler = ''; unit.appendChild(br); }
  unit.toggleAttribute('data-empty', !cells.length);
}

/** The characters an element holds, whatever the browser did to it while typing. */
export function read(root: Node, whole = true): Cell[] {
  const cells: Cell[] = [];
  const links = new Map<Element, Link>();
  const walk = (node: Node, format: { b?: Bold; i?: Italic; a?: Link; raw?: boolean }) => {
    if (node.nodeType === 3) {
      for (const c of node.nodeValue ?? '') {
        if (c === '\u200b') continue;
        const cell: Cell = { c };
        if (format.b) cell.b = format.b;
        if (format.i) cell.i = format.i;
        if (format.a) cell.a = format.a;
        if (format.raw) cell.s = c;
        cells.push(cell);
      }
      return;
    }
    if (node.nodeType !== 1 && node.nodeType !== 11) return;
    const el = node as HTMLElement;
    if (node.nodeType === 1 && notWords(el)) return;
    const tag = node.nodeType === 1 ? el.tagName : '';
    const next = { ...format };
    if (tag === 'BR') {
      if (el.dataset.filler !== undefined) return;
      // A break the browser added by itself at the end only holds the line open.
      if (el.dataset.br === undefined && whole && !el.nextSibling && el.parentNode === root) return;
      cells.push({ c: '\n', br: el.dataset.br ?? '\\', ...(format.a ? { a: format.a } : {}) });
      return;
    }
    if (tag === 'STRONG' || tag === 'B') next.b = (el.dataset.d as Bold) ?? next.b ?? '**';
    if (tag === 'EM' || tag === 'I') next.i = (el.dataset.d as Italic) ?? next.i ?? '*';
    if (tag === 'A') {
      let link = links.get(el);
      if (!link) {
        const href = el.getAttribute('href') ?? '';
        link = isLinkUrl(href) ? { href, ...(el.dataset.inner !== undefined ? { inner: true } : {}) } : undefined;
        // Two halves of one link (the browser split it) are one link again.
        const last = cells[cells.length - 1]?.a;
        if (link && last?.href === link.href && el.previousSibling?.nodeName === 'A') link = last;
        if (link) links.set(el, link);
      }
      next.a = link;
    }
    if (tag === 'SPAN') {
      // Only while the span still holds nothing but its own character: a break typed inside it must not be lost.
      if (el.dataset.soft !== undefined && el.textContent === ' ' && !el.firstElementChild) { cells.push({ c: '\n', ...(format.a ? { a: format.a } : {}) }); return; }
      if (el.dataset.src !== undefined && el.textContent === el.dataset.c && !el.firstElementChild) {
        cells.push({ c: el.dataset.c!, s: el.dataset.src, ...(format.b ? { b: format.b } : {}), ...(format.i ? { i: format.i } : {}), ...(format.a ? { a: format.a } : {}) });
        return;
      }
      if (el.dataset.raw !== undefined) next.raw = true;
    }
    for (const child of node.childNodes) walk(child, next);
  };
  walk(root, {});
  return cells;
}

/** True when the browser left something `fill` would not have made, so the element should be built again. */
export const untidy = (unit: Element): boolean => !!unit.querySelector(':not(a, strong, em, br, span[data-src], span[data-soft], span[data-raw]), span[data-src] > br, span[data-soft] > br');

/** How many characters come before a point inside a unit. Counted in place: a long line is not copied. */
export function offsetIn(unit: Element, node: Node, offset: number): number {
  const range = unit.ownerDocument.createRange();
  try { range.setStart(node, offset); } catch { return 0; }
  range.collapse(true);
  const walker = unit.ownerDocument.createTreeWalker(unit, 5 /* elements and text */);
  let count = 0;
  for (let next = walker.nextNode(); next; next = walker.nextNode()) {
    if (next.nodeType === 3) {
      if (next === node) return count + Array.from(next.nodeValue!.slice(0, offset)).length;
      if (range.comparePoint(next, 0) >= 0) break;
      count += Array.from(next.nodeValue!.replace(/\u200b/g, '')).length;
    } else if (next.nodeName === 'BR' && (next as HTMLElement).dataset.filler === undefined) {
      if (range.comparePoint(next, 0) >= 0) break;
      count++;
    }
  }
  return count;
}

/** The point `offset` characters into a unit. */
export function pointIn(unit: Element, offset: number): { node: Node; offset: number } {
  const walker = unit.ownerDocument.createTreeWalker(unit, 5 /* elements and text */);
  let left = offset;
  let last: { node: Node; offset: number } = { node: unit, offset: 0 };
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.nodeType === 3) {
      const chars = Array.from(node.nodeValue ?? '');
      if (left <= chars.length) return { node, offset: chars.slice(0, left).join('').length };
      left -= chars.length;
      last = { node, offset: node.nodeValue!.length };
    } else if (node.nodeName === 'BR' && (node as HTMLElement).dataset.filler === undefined) {
      const parent = node.parentNode!;
      const index = Array.prototype.indexOf.call(parent.childNodes, node);
      if (left === 0) return { node: parent, offset: index };
      left -= 1;
      last = { node: parent, offset: index + 1 };
    }
  }
  return last;
}

// ---------------------------------------------------------------- modules

const look = (el: HTMLElement, block: StoryBlock) => {
  el.dataset.moduleId = block.id;
  if (block.align) el.dataset.align = block.align; else delete el.dataset.align;
  if (block.spacing) el.dataset.spacing = block.spacing; else delete el.dataset.spacing;
};

/** The units of one module element, in order. */
export const unitsIn = (el: Element): HTMLElement[] => (el.matches(UNIT) ? [el as HTMLElement] : Array.from(el.querySelectorAll<HTMLElement>(`:scope > ${UNIT}`)));

function tagFor(block: StoryBlock): string {
  return block.type === 'text' ? 'DIV' : block.type === 'quote' ? 'BLOCKQUOTE' : block.type === 'list' ? 'UL' : block.level === 3 ? 'H3' : 'H2';
}
const unitContent = (block: StoryBlock): { cells: Cell[]; para?: Para }[] =>
  block.type === 'text' || block.type === 'quote' ? parasOf(block).map((para) => ({ cells: para.cells, para }))
    : block.type === 'list' ? ((block.items?.length ? block.items : ['']) as string[]).map((item) => ({ cells: toCells(item) }))
      : [{ cells: toCells(block.text ?? '') }];

/** Two or more line breaks in a row, with words on both sides, make a new paragraph, as they read. */
export function paragraphs(cells: Cell[]): Cell[][] {
  const out: Cell[][] = [[]];
  let breaks: Cell[] = [];
  const words = (list: Cell[]) => list.some((c) => c.c !== ' ' && c.c !== '\n');
  for (const cell of cells) {
    if (cell.c === '\n' || breaks.length && cell.c === ' ') { breaks.push(cell); continue; }
    if (breaks.filter((c) => c.c === '\n').length > 1 && words(out[out.length - 1])) out.push([]);
    else out[out.length - 1].push(...breaks);
    breaks = [];
    out[out.length - 1].push(cell);
  }
  out[out.length - 1].push(...breaks);
  return out;
}

const BLOCKS = 'p, div, h1, h2, h3, h4, h5, h6, ul, ol, li, blockquote, pre, table, tr, td, th, section, article, header, footer, aside, nav, figure, figcaption, dl, dt, dd';
/**
 * The one rule for what is not words, for reading a line and for taking in loose text alike: widgets, which say they
 * can't be typed in, and what is never shown. Anything else, whatever its name, holds words.
 */
const notWords = (el: Element) => el.getAttribute('contenteditable') === 'false' || /^(SCRIPT|STYLE|TEMPLATE|NOSCRIPT)$/.test(el.tagName);
/** Words a node puts on the page. */
const hasWords = (node: Node) => !(node.nodeType === 1 && notWords(node as Element)) && !!node.textContent!.replace(/\u200b/g, '').trim();
/** After its words are taken: what can go. A tool's own empty element or widget stays, or the tool only adds it again. */
const spent = (node: Node, had: Set<Node>) => had.has(node) || !(node.nodeType === 1 && (notWords(node as Element) || (node as Element).tagName.includes('-')));

/** A node's content as runs of inline nodes, one for each paragraph its block elements make. */
function runs(nodes: Iterable<Node>): Node[][] {
  const out: Node[][] = [[]];
  const end = () => { if (out[out.length - 1].length) out.push([]); };
  for (const node of nodes) {
    if (node.nodeType === 1 && notWords(node as Element)) continue;
    if (node.nodeType === 1 && ((node as Element).matches(BLOCKS) || (node as Element).querySelector(BLOCKS))) { end(); out.push(...runs(node.childNodes)); end(); }
    else if (node.nodeType === 1 || node.nodeType === 3) out[out.length - 1].push(node);
  }
  return out.filter((run) => run.some((n) => n.textContent!.replace(/\u200b/g, '').trim()));
}

/**
 * A browser tool may put paragraphs inside a line, or loose text beside the lines. Both are made into lines of their own,
 * so that all of it is read and saved. True when something was moved.
 */
export function regroup(doc: Document, module: HTMLElement, again: (words: string) => boolean = () => false): boolean {
  const unitOf = (run: Node[], tag: string) => { const unit = doc.createElement(tag); unit.dataset.unit = ''; unit.append(...run); return unit; };
  if (module.matches(UNIT)) {
    // A heading is one line.
    if (!module.querySelector(BLOCKS)) return false;
    module.replaceChildren(...runs([...module.childNodes]).flatMap((run, i) => (i ? [doc.createTextNode(' '), ...run] : run)));
    return true;
  }
  const tag = module.tagName === 'UL' ? 'li' : 'p';
  let moved = false;
  let loose: Node[] = [];
  const settle = (before: Node | null) => {
    const had = new Set(loose.filter(hasWords));
    for (const run of runs(loose)) {
      if (again(run.map((n) => n.textContent).join(''))) continue;
      module.insertBefore(unitOf(run, tag), before);
      moved = true;
    }
    for (const node of loose) if (node.parentNode === module && spent(node, had)) module.removeChild(node);
    loose = [];
  };
  for (const node of [...module.childNodes]) {
    const unit = node.nodeType === 1 && (node as Element).matches(UNIT) ? node as HTMLElement : null;
    if (!unit) { loose.push(node); continue; }
    settle(unit);
    if (!unit.querySelector(BLOCKS)) continue;
    const [first = [], ...more] = runs([...unit.childNodes]);
    unit.replaceChildren(...first);
    let after: ChildNode | null = unit.nextSibling;
    for (const run of more) module.insertBefore(unitOf(run, tag), after);
    moved = true;
  }
  settle(null);
  return moved;
}

/** Text a tool put between the parts: each piece with the part it follows (null at the start), taken off the page. */
export function looseText(container: Element, seen: Set<string>): { after: string | null; cells: Cell[][] }[] {
  const out: { after: string | null; cells: Cell[][] }[] = [];
  let after: string | null = null;
  let loose: Node[] = [];
  const settle = () => {
    const had = new Set(loose.filter(hasWords));
    const found = runs(loose);
    if (found.length) out.push({ after, cells: found.map((run) => { const line = container.ownerDocument.createElement('span'); line.append(...run); return read(line); }) });
    for (const node of loose) if (node.parentNode && spent(node, had)) node.parentNode.removeChild(node);
    loose = [];
  };
  for (const node of [...container.childNodes]) {
    const el = node.nodeType === 1 ? node as HTMLElement : null;
    const known = el && (el.dataset.moduleId ?? el.dataset.section);
    // A second element claiming to be the same part is a tool's copy: nothing would ever read it.
    if (known && !seen.has(known)) { seen.add(known); settle(); after = known; }
    else if (!el?.matches('.story-photo-clear, .cv-action, .cv-empty, .story-section-column')) loose.push(node);
  }
  settle();
  return out;
}

/** What a module element now says, in the stored form, written by the same writer every edit uses. */
export function readModule(el: Element, block: StoryBlock): { text?: string; items?: string[]; simplified: boolean; reshaped?: boolean } {
  const units = unitsIn(el);
  if (block.type === 'heading') return { text: units.map((u) => read(u).map((c) => (c.c === '\n' ? ' ' : c.c)).join('')).join(' '), simplified: false };
  if (block.type === 'list') return { items: units.map((u) => read(u).map((c) => (c.c === '\n' ? ' ' : c.c)).join('')), simplified: false };
  let reshaped = false;
  const written = writeRich(units.flatMap((u) => {
    const parts = paragraphs(read(u));
    if (parts.length > 1) reshaped = true;
    return parts.map((cells, i) => ({ cells, ...(i === 0 && u.dataset.lead ? { lead: u.dataset.lead } : {}), ...(i === parts.length - 1 && u.dataset.trail ? { trail: u.dataset.trail } : {}) }));
  }));
  return { text: written.text, simplified: written.simplified, reshaped };
}

/** True when the element already says what the module holds. */
export function says(el: Element, block: StoryBlock): boolean {
  const now = readModule(el, block);
  if (block.type === 'list') return JSON.stringify(now.items) === JSON.stringify(block.items?.length ? block.items : ['']);
  return now.text === (block.text ?? '') && (block.type !== 'heading' || el.tagName === (block.level === 3 ? 'H3' : 'H2'));
}

/**
 * The element of an editable module: the one already there when it says the same (so typing and the caret are left
 * alone), otherwise a new one.
 */
export function textModule(doc: Document, block: StoryBlock, existing: HTMLElement | undefined, editable: boolean): HTMLElement {
  if (existing && existing.dataset.canvas === 'text' && existing.tagName === tagFor(block) && says(existing, block)) { look(existing, block); return existing; }
  const el = doc.createElement(tagFor(block).toLowerCase());
  el.className = block.type === 'text' ? 'story-module story-module-text' : 'story-module';
  el.dataset.canvas = 'text';
  look(el, block);
  const units = unitContent(block);
  const placeholder = block.type === 'heading' ? 'Heading' : block.type === 'quote' ? 'Quote' : block.type === 'list' ? 'List item' : editable ? 'Write, or type / to add' : '';
  const make = (unit: HTMLElement, content: { cells: Cell[]; para?: Para }) => {
    unit.dataset.unit = '';
    unit.dataset.placeholder = placeholder;
    if (content.para?.lead) unit.dataset.lead = content.para.lead;
    if (content.para?.trail) unit.dataset.trail = content.para.trail;
    fill(doc, unit, content.cells);
  };
  if (block.type === 'heading') make(el, units[0]);
  else for (const content of units) { const unit = doc.createElement(block.type === 'list' ? 'li' : 'p'); make(unit, content); el.append(unit); }
  return el;
}
