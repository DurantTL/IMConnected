// What the new editor does to the module list (issue #221): splitting, joining, deleting a selection, pasting, changing a
// paragraph's kind, inserting and moving. Pure: every function takes blocks and returns new blocks plus where the caret
// goes. The stored format is the module format the classic editor writes; nothing here adds to it.
import { isRich, parseRich, writeRich, type Cell, type Para } from './canvas-markdown.ts';
import { findStoryBlockLocation, type StoryBlock } from './story-blocks.ts';

/** A paragraph of a Paragraph or Quote module, a heading, or one list item: the things the canvas types into. */
export type UnitKind = 'para' | 'quote' | 'heading' | 'item';
/** `offset` counts characters (code points). `index` is the paragraph or item; 0 otherwise. */
export interface Caret { id: string; index: number; offset: number }
export interface Edit {
  blocks: StoryBlock[];
  caret: Caret | null;
  /** Said to the person, when something happened that they might not have seen. */
  message?: string;
  /** Parts without words that were taken away along with a selection. */
  removed?: StoryBlock['type'][];
}
/** Pasted content, already reduced to what stories allow. */
export type Piece =
  | { type: 'para'; cells: Cell[] }
  | { type: 'heading'; level: 2 | 3; text: string }
  /** Paragraphs of one quotation share `group`: they go into one Quote module. */
  | { type: 'quote'; cells: Cell[]; group?: number }
  | { type: 'list'; items: string[] };

export type NewId = () => string;

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
export const toCells = (text: string): Cell[] => Array.from(text, (c) => ({ c }));
export const cellText = (cells: readonly Cell[]): string => cells.map((x) => (x.c === '\n' ? ' ' : x.c)).join('');

/** Can this module's words be typed into on the page? Everything else is shown as readers see it. */
export function editable(block: StoryBlock): boolean {
  if (block.type === 'text' || block.type === 'quote') return rich(block.text ?? '');
  if (block.type === 'heading') return !/[\n\r]/.test(block.text ?? '');
  if (block.type === 'list') return (block.items ?? []).every((item) => typeof item === 'string' && !/[\n\r]/.test(item));
  return false;
}

// Asked of every paragraph on every redraw (and every step of a drag): each text is parsed for this once.
const parsed = new Map<string, boolean>();
function rich(text: string): boolean {
  let known = parsed.get(text);
  if (known !== undefined) return known;
  if (parsed.size >= 500) parsed.delete(parsed.keys().next().value!);
  parsed.set(text, known = isRich(text));
  return known;
}

/** A module's words as lists of characters, one per unit. */
export function unitsOf(block: StoryBlock): { kind: UnitKind; cells: Cell[] }[] {
  if (block.type === 'text' || block.type === 'quote') {
    const kind: UnitKind = block.type === 'text' ? 'para' : 'quote';
    return (parseRich(block.text ?? '') ?? []).map((p) => ({ kind, cells: p.cells }));
  }
  if (block.type === 'heading') return [{ kind: 'heading', cells: toCells(block.text ?? '') }];
  if (block.type === 'list') return ((block.items?.length ? block.items : ['']) as string[]).map((item) => ({ kind: 'item', cells: toCells(item) }));
  return [];
}

export function parasOf(block: StoryBlock): Para[] {
  return parseRich(block.text ?? '') ?? [{ cells: [] }];
}
const plain = (cells: readonly Cell[]) => cells.map((x) => x.c).join('');
const marked = (cells: readonly Cell[]) => cells.some((x) => x.b || x.i || x.a);

/** Stores paragraphs in a text or quote module. Returns a message when a format had to give way. */
export function setParas(block: StoryBlock, paras: Para[]): string | undefined {
  const written = writeRich(paras.length ? paras : [{ cells: [] }]);
  block.text = written.text;
  return written.simplified ? 'Some formatting could not be kept there. The words are all there.' : undefined;
}

/** Module ids in reading order, sections before their children. */
export function order(blocks: readonly StoryBlock[]): { block: StoryBlock; container: string }[] {
  const out: { block: StoryBlock; container: string }[] = [];
  const walk = (list: readonly StoryBlock[], container: string) => {
    for (const block of list) {
      if (block.type === 'section') (block.content ?? []).forEach((column, i) => walk(column, `${block.id}:${i}`));
      else out.push({ block, container });
    }
  };
  walk(blocks, 'root');
  return out;
}
const at = (blocks: StoryBlock[], id: string) => findStoryBlockLocation(blocks, id);
const get = (blocks: StoryBlock[], id: string) => { const l = at(blocks, id); return l ? l.siblings[l.index] : undefined; };
const look = (block: StoryBlock) => ({ ...(block.align ? { align: block.align } : {}), ...(block.spacing ? { spacing: block.spacing } : {}) });
const textBlock = (id: string, paras: Para[], from?: StoryBlock): { block: StoryBlock; message?: string } => {
  const block: StoryBlock = { id, type: 'text', text: '', ...(from ? look(from) : {}) };
  return { block, message: setParas(block, paras) };
};
/** The last place the caret can go in a module, or null for one that can't be typed into. */
export function endOf(block: StoryBlock): Caret | null {
  if (!editable(block)) return null;
  const units = unitsOf(block);
  return { id: block.id, index: units.length - 1, offset: units[units.length - 1].cells.length };
}
export const startOf = (block: StoryBlock): Caret | null => (editable(block) ? { id: block.id, index: 0, offset: 0 } : null);

/** Enter. */
export function split(input: StoryBlock[], caret: Caret, newId: NewId): Edit | null {
  const blocks = clone(input);
  const found = at(blocks, caret.id);
  if (!found) return null;
  const block = found.siblings[found.index];
  if (block.type === 'text' || block.type === 'quote') {
    const paras = parasOf(block), para = paras[caret.index];
    if (!para) return null;
    // Enter on an empty last line of a quote leaves the quote.
    if (block.type === 'quote' && !para.cells.length && caret.index === paras.length - 1) {
      if (paras.length > 1) { paras.pop(); setParas(block, paras); const next = textBlock(newId(), [{ cells: [] }]).block; found.siblings.splice(found.index + 1, 0, next); return { blocks, caret: { id: next.id, index: 0, offset: 0 } }; }
      block.type = 'text';
      return { blocks, caret: { id: block.id, index: 0, offset: 0 } };
    }
    const left = para.cells.slice(0, caret.offset), right = para.cells.slice(caret.offset);
    while (left.length && left[left.length - 1].c === '\n') left.pop();
    while (right.length && right[0].c === '\n') right.shift();
    paras.splice(caret.index, 1, { cells: left, ...(para.lead ? { lead: para.lead } : {}) }, { cells: right, ...(para.trail ? { trail: para.trail } : {}) });
    const message = setParas(block, paras);
    return { blocks, caret: { id: block.id, index: caret.index + 1, offset: 0 }, message };
  }
  if (block.type === 'heading') {
    const chars = Array.from(block.text ?? '');
    if (caret.offset === 0 && chars.length) {
      const before = textBlock(newId(), [{ cells: [] }]).block;
      found.siblings.splice(found.index, 0, before);
      return { blocks, caret: { id: block.id, index: 0, offset: 0 } };
    }
    block.text = chars.slice(0, caret.offset).join('');
    const next = textBlock(newId(), [{ cells: toCells(chars.slice(caret.offset).join('')) }]);
    found.siblings.splice(found.index + 1, 0, next.block);
    return { blocks, caret: { id: next.block.id, index: 0, offset: 0 }, message: next.message };
  }
  if (block.type === 'list') {
    const items = (block.items?.length ? [...block.items] : ['']) as string[];
    const item = items[caret.index];
    if (item === undefined) return null;
    if (!item) {
      // Enter on an empty item leaves the list, keeping what comes after it as a list.
      const after = items.slice(caret.index + 1);
      block.items = items.slice(0, caret.index);
      const next = textBlock(newId(), [{ cells: [] }]).block;
      const added: StoryBlock[] = [next];
      if (after.length) added.push({ id: newId(), type: 'list', items: after, ...look(block) });
      found.siblings.splice(found.index + (block.items.length ? 1 : 0), block.items.length ? 0 : 1, ...added);
      return { blocks, caret: { id: next.id, index: 0, offset: 0 } };
    }
    if (items.length >= 50) return { blocks: input, caret, message: 'A list can have at most 50 items.' };
    const chars = Array.from(item);
    items.splice(caret.index, 1, chars.slice(0, caret.offset).join(''), chars.slice(caret.offset).join(''));
    block.items = items;
    return { blocks, caret: { id: block.id, index: caret.index + 1, offset: 0 } };
  }
  return null;
}

/** Shift+Enter: a new line in the same paragraph. In a list it makes a new item; a heading stays one line. */
export function lineBreak(input: StoryBlock[], caret: Caret, newId: NewId): Edit | null {
  const block = get(input, caret.id);
  if (!block) return null;
  if (block.type === 'list') return split(input, caret, newId);
  if (block.type !== 'text' && block.type !== 'quote') return null;
  return insertCells(input, caret, [{ c: '\n', br: '\\' }]);
}

/** Types or pastes characters (with their formats) at the caret. */
export function insertCells(input: StoryBlock[], caret: Caret, cells: Cell[]): Edit | null {
  const blocks = clone(input);
  const block = get(blocks, caret.id);
  if (!block) return null;
  const moved = { ...caret, offset: caret.offset + cells.length };
  if (block.type === 'text' || block.type === 'quote') {
    const paras = parasOf(block), para = paras[caret.index];
    if (!para) return null;
    para.cells.splice(caret.offset, 0, ...cells);
    return { blocks, caret: moved, message: setParas(block, paras) };
  }
  const words = cellText(cells);
  if (block.type === 'heading') {
    const chars = Array.from(block.text ?? '');
    chars.splice(caret.offset, 0, ...Array.from(words));
    block.text = chars.join('');
    return { blocks, caret: moved };
  }
  if (block.type === 'list') {
    const items = (block.items?.length ? [...block.items] : ['']) as string[];
    const chars = Array.from(items[caret.index] ?? '');
    chars.splice(caret.offset, 0, ...Array.from(words));
    items[caret.index] = chars.join('');
    block.items = items;
    return { blocks, caret: moved };
  }
  return null;
}

/** Takes one unit out of its module; a module left with nothing is removed. `true` when the module went too. */
function removeUnit(blocks: StoryBlock[], id: string, index: number): boolean {
  const found = at(blocks, id)!;
  const block = found.siblings[found.index];
  if (block.type === 'text' || block.type === 'quote') {
    const paras = parasOf(block);
    paras.splice(index, 1);
    if (paras.length) { setParas(block, paras); return false; }
  } else if (block.type === 'list') {
    const items = [...(block.items ?? [])] as string[];
    items.splice(index, 1);
    if (items.length) { block.items = items; return false; }
  }
  found.siblings.splice(found.index, 1);
  return true;
}

/** A paragraph in place of one unit: splits a heading, quote or list off as needed. Returns where it is. */
function toParagraph(blocks: StoryBlock[], id: string, index: number, newId: NewId): { id: string; index: number; message?: string } {
  const found = at(blocks, id)!;
  const block = found.siblings[found.index];
  if (block.type === 'text') return { id, index };
  if (block.type === 'heading') {
    block.type = 'text';
    delete block.level;
    const message = setParas(block, [{ cells: toCells(block.text ?? '') }]);
    return { id, index: 0, message };
  }
  const units = unitsOf(block);
  const before = units.slice(0, index), after = units.slice(index + 1);
  const made = textBlock(newId(), [{ cells: units[index].cells }], block);
  const part = (list: typeof units, partId: string): StoryBlock => {
    if (block.type === 'list') return { id: partId, type: 'list', items: list.map((u) => plain(u.cells)), ...look(block) };
    const quote: StoryBlock = { id: partId, type: 'quote', text: '', ...look(block) };
    setParas(quote, list.map((u) => ({ cells: u.cells })));
    return quote;
  };
  const out: StoryBlock[] = [];
  if (before.length) out.push(part(before, block.id));
  out.push(made.block);
  if (after.length) out.push(part(after, before.length ? newId() : block.id));
  found.siblings.splice(found.index, 1, ...out);
  return { id: made.block.id, index: 0, message: made.message };
}

/** Backspace at the start of a paragraph, heading or list item. */
export function joinBackward(input: StoryBlock[], caret: Caret, newId: NewId): Edit | null {
  const blocks = clone(input);
  const found = at(blocks, caret.id);
  if (!found) return null;
  const block = found.siblings[found.index];
  // A heading, quote or list item becomes text first.
  if (block.type === 'heading' || block.type === 'quote' && caret.index === 0 || block.type === 'list' && caret.index === 0) {
    const what = block.type === 'heading' ? 'Heading turned into text.' : 'Turned into text.';
    const now = toParagraph(blocks, caret.id, caret.index, newId);
    return { blocks, caret: { id: now.id, index: now.index, offset: 0 }, message: now.message ?? what };
  }
  if (caret.index > 0) {
    if (block.type === 'list') {
      const items = [...(block.items ?? [])] as string[];
      const offset = Array.from(items[caret.index - 1]).length;
      items.splice(caret.index - 1, 2, items[caret.index - 1] + items[caret.index]);
      block.items = items;
      return { blocks, caret: { id: block.id, index: caret.index - 1, offset } };
    }
    const paras = parasOf(block);
    const previous = paras[caret.index - 1], para = paras[caret.index];
    const offset = previous.cells.length;
    paras.splice(caret.index - 1, 2, { cells: [...previous.cells, ...para.cells], ...(previous.lead ? { lead: previous.lead } : {}), ...(para.trail ? { trail: para.trail } : {}) });
    return { blocks, caret: { id: block.id, index: caret.index - 1, offset }, message: setParas(block, paras) };
  }
  // The first paragraph of a module: join what is before it, in the same column.
  const previous = found.siblings[found.index - 1];
  const paras = parasOf(block);
  const empty = !paras[0].cells.length;
  if (!previous) {
    if (empty && paras.length === 1 && found.siblings.length > 1) {
      found.siblings.splice(found.index, 1);
      return { blocks, caret: startOf(found.siblings[0]), message: 'Empty paragraph removed.' };
    }
    return { blocks: input, caret };
  }
  const target = endOf(previous);
  if (empty) {
    const gone = removeUnit(blocks, block.id, 0);
    return { blocks, caret: target ?? (gone ? { id: previous.id, index: -1, offset: 0 } : { id: block.id, index: 0, offset: 0 }), message: 'Empty paragraph removed.' };
  }
  // Onto a photo or another part without words: select it rather than delete it.
  if (!target) return { blocks: input, caret: { id: previous.id, index: -1, offset: 0 } };
  if (previous.type === 'text' || previous.type === 'quote') {
    const into = parasOf(previous);
    const last = into[into.length - 1];
    const [first, ...rest] = paras;
    last.cells = [...last.cells, ...first.cells];
    into.push(...rest);
    const message = setParas(previous, into);
    found.siblings.splice(found.index, 1);
    return { blocks, caret: target, message };
  }
  // A heading or list item holds plain words only: formatted text stays where it is.
  if (marked(paras[0].cells)) return { blocks: input, caret: target };
  const words = cellText(paras[0].cells);
  if (previous.type === 'heading') previous.text = (previous.text ?? '') + words;
  else { const items = [...(previous.items ?? [''])] as string[]; items[items.length - 1] += words; previous.items = items; }
  removeUnit(blocks, block.id, 0);
  return { blocks, caret: target };
}

/** Delete at the end of a paragraph: the next one joins it. */
export function joinForward(input: StoryBlock[], caret: Caret, newId: NewId): Edit | null {
  const found = at(input, caret.id);
  if (!found) return null;
  const block = found.siblings[found.index];
  const units = unitsOf(block);
  if (caret.index < units.length - 1) return joinBackward(input, { id: block.id, index: caret.index + 1, offset: 0 }, newId);
  const next = found.siblings[found.index + 1];
  if (!next) return { blocks: input, caret };
  if (!editable(next)) return { blocks: input, caret: { id: next.id, index: -1, offset: 0 } };
  const first = unitsOf(next)[0];
  if ((block.type === 'heading' || block.type === 'list') && marked(first.cells)) return { blocks: input, caret };
  const blocks = clone(input);
  const edit = insertCells(blocks, caret, first.cells.map((c) => ({ ...c })))!;
  removeUnit(edit.blocks, next.id, 0);
  return { blocks: edit.blocks, caret: { ...caret }, message: edit.message };
}

/** Removes a selection, which may run over several paragraphs, modules and photos. */
export function deleteRange(input: StoryBlock[], from: Caret, to: Caret, newId: NewId): Edit | null {
  const blocks = clone(input);
  const list = order(blocks);
  const a = list.findIndex((x) => x.block.id === from.id), b = list.findIndex((x) => x.block.id === to.id);
  if (a < 0 || b < 0 || a > b || a === b && (from.index > to.index || from.index === to.index && from.offset > to.offset)) return null;
  // A caret on a module without words (index -1) selects the whole module.
  if (a === b && from.index < 0) return remove(input, from.id);
  const startBlock = list[a].block, endBlock = list[b].block;
  const sameContainer = list[a].container === list[b].container;
  const startUnits = unitsOf(startBlock), endUnits = a === b ? startUnits : unitsOf(endBlock);
  if (from.index >= 0 && to.index >= 0 && a === b && from.index === to.index) {
    const cells = [...startUnits[from.index].cells];
    cells.splice(from.offset, to.offset - from.offset);
    setUnit(startBlock, from.index, cells);
    return { blocks, caret: from };
  }
  const removed: StoryBlock['type'][] = [];
  const startCells = from.index >= 0 ? startUnits[from.index].cells.slice(0, from.offset) : [];
  const endCells = to.index >= 0 ? endUnits[to.index].cells.slice(to.offset) : [];
  const merge = sameContainer && from.index >= 0 && to.index >= 0;
  let message: string | undefined;
  // Modules wholly inside the selection go.
  for (let i = b - 1; i > a; i--) { const found = at(blocks, list[i].block.id)!; found.siblings.splice(found.index, 1); if (!editable(list[i].block)) removed.unshift(list[i].block.type); }
  // Then the units after the start, in the end module first so indexes stay true.
  if (a === b) {
    for (let i = to.index; i > from.index; i--) removeUnit(blocks, startBlock.id, i);
  } else {
    if (to.index >= 0) {
      for (let i = to.index - 1; i >= 0; i--) removeUnit(blocks, endBlock.id, i);
      if (merge) removeUnit(blocks, endBlock.id, 0);
      else setUnit(get(blocks, endBlock.id)!, 0, endCells);
    } else { const found = at(blocks, endBlock.id)!; found.siblings.splice(found.index, 1); removed.push(endBlock.type); }
    for (let i = startUnits.length - 1; i > from.index && from.index >= 0; i--) removeUnit(blocks, startBlock.id, i);
  }
  if (from.index >= 0) {
    const block = get(blocks, startBlock.id)!;
    const tail = merge ? (block.type === 'heading' || block.type === 'list' ? toCells(cellText(endCells)) : endCells) : [];
    message = setUnit(block, from.index, [...startCells, ...tail]);
  } else { const found = at(blocks, startBlock.id)!; found.siblings.splice(found.index, 1); removed.unshift(startBlock.type); }
  tidySections(blocks, newId);
  if (!order(blocks).length) {
    const empty = textBlock(newId(), [{ cells: [] }]).block;
    blocks.push(empty);
    return { blocks, caret: { id: empty.id, index: 0, offset: 0 }, message, removed };
  }
  let caret: Caret | null = from.index >= 0 && at(blocks, from.id) ? from : null;
  if (!caret) { const next = order(blocks)[Math.min(a, order(blocks).length - 1)].block; caret = startOf(next) ?? { id: next.id, index: -1, offset: 0 }; }
  return { blocks, caret, message, removed };
}

/**
 * After something is taken out: a two-column part with nothing left in it goes too (nothing invisible is saved), and an
 * emptied column gets an empty paragraph to write in.
 */
function tidySections(blocks: StoryBlock[], newId: NewId): void {
  for (let i = blocks.length - 1; i >= 0; i--) {
    const block = blocks[i];
    if (block.type !== 'section') continue;
    const columns = block.content ?? [];
    const bare = (column: StoryBlock[]) => column.every((b) => b.type === 'text' && !b.text);
    if (columns.every(bare)) { blocks.splice(i, 1); continue; }
    for (const column of columns) if (!column.length) column.push(textBlock(newId(), [{ cells: [] }]).block);
  }
}

/** Replaces one unit's characters. */
export function setUnit(block: StoryBlock, index: number, cells: Cell[]): string | undefined {
  if (block.type === 'text' || block.type === 'quote') {
    const paras = parasOf(block);
    paras[index] = { ...paras[index], cells };
    return setParas(block, paras);
  }
  if (block.type === 'heading') block.text = cellText(cells);
  else if (block.type === 'list') {
    const items = (block.items?.length ? [...block.items] : ['']) as string[];
    items[index] = cellText(cells);
    block.items = items;
  }
  return undefined;
}

export type Mark = 'bold' | 'italic' | 'link';
const has = (cell: Cell, mark: Mark) => (mark === 'bold' ? !!cell.b : mark === 'italic' ? !!cell.i : !!cell.a);

/** The units a selection covers, with the characters of each that are inside it. */
export function selectedUnits(blocks: StoryBlock[], from: Caret, to: Caret): { id: string; index: number; kind: UnitKind; start: number; end: number; cells: Cell[] }[] {
  const out: { id: string; index: number; kind: UnitKind; start: number; end: number; cells: Cell[] }[] = [];
  const list = order(blocks);
  const a = list.findIndex((x) => x.block.id === from.id), b = list.findIndex((x) => x.block.id === to.id);
  if (a < 0 || b < 0) return out;
  // An end of the selection may sit on a part without words (a photo, a divider): everything between still counts.
  for (let at = a; at <= b; at++) {
    const { block } = list[at];
    if (!editable(block)) continue;
    for (const [index, unit] of unitsOf(block).entries()) {
      if (at === a && index < from.index || at === b && to.index >= 0 && index > to.index) continue;
      const first = at === a && index === from.index, last = at === b && index === to.index;
      out.push({ id: block.id, index, kind: unit.kind, start: first ? from.offset : 0, end: last ? to.offset : unit.cells.length, cells: unit.cells });
    }
  }
  return out;
}

/** True when every selected character already has the mark (so the button takes it off). */
export function hasMark(blocks: StoryBlock[], from: Caret, to: Caret, mark: Mark): boolean {
  const cells = selectedUnits(blocks, from, to).flatMap((u) => u.cells.slice(u.start, u.end)).filter((c) => c.c.trim());
  return !!cells.length && cells.every((c) => has(c, mark));
}

/** Bold, italic or link on a selection; `href` null takes a link off. Headings and lists are plain text. */
export function format(input: StoryBlock[], from: Caret, to: Caret, mark: Mark, href: string | null = null): Edit {
  const blocks = clone(input);
  const off = mark === 'link' ? href === null : hasMark(input, from, to, mark);
  const link = href === null ? undefined : { href };
  let message: string | undefined, plainSkipped = false;
  for (const u of selectedUnits(input, from, to)) {
    if (u.kind === 'heading' || u.kind === 'item') { plainSkipped = true; continue; }
    const cells = u.cells.map((c) => ({ ...c }));
    for (let i = u.start; i < u.end; i++) {
      if (mark === 'bold') { if (off) delete cells[i].b; else cells[i].b = cells[i].b ?? '**'; }
      else if (mark === 'italic') { if (off) delete cells[i].i; else cells[i].i = cells[i].i ?? '*'; }
      else if (off) delete cells[i].a;
      else if (cells[i].c !== '\n' || i > u.start) cells[i].a = link;
    }
    message = setUnit(get(blocks, u.id)!, u.index, cells) ?? message;
  }
  if (plainSkipped && !off) message = message ?? 'Headings and lists are plain text, so they were left as they are.';
  return { blocks, caret: to, message };
}

/** The link under a caret or at the start of a selection. */
export function linkAt(blocks: StoryBlock[], from: Caret, to: Caret): string | null {
  for (const u of selectedUnits(blocks, from, to)) {
    const found = u.cells.slice(u.start, Math.max(u.end, u.start + 1)).find((c) => c.a);
    if (found) return found.a!.href;
  }
  return null;
}

/** Turns the selected paragraphs into a heading, a quote or plain text. */
export function convert(input: StoryBlock[], from: Caret, to: Caret, target: 'text' | 'heading' | 'quote', newId: NewId): Edit {
  let blocks = clone(input);
  const units = selectedUnits(input, from, to);
  if (!units.length) return { blocks: input, caret: from };
  // Work from the last unit back, so indexes before it stay true.
  let caret: Caret = from, message: string | undefined, lostFormat = false;
  for (let i = units.length - 1; i >= 0; i--) {
    const u = units[i];
    const made = toParagraph(blocks, u.id, u.index, newId);
    let block = get(blocks, made.id)!;
    let index = made.index;
    if (target !== 'text') {
      // The paragraph into a module of its own.
      const found = at(blocks, made.id)!;
      const paras = parasOf(block);
      const para = paras[index];
      const id = paras.length === 1 ? block.id : newId();
      let own: StoryBlock;
      if (target === 'heading') {
        if (marked(para.cells)) lostFormat = true;
        own = { id, type: 'heading', level: 2, text: cellText(para.cells).replace(/\s+/g, ' ').trim(), ...look(block) };
        if (Array.from(own.text!).length > 300) return { blocks: input, caret: from, message: 'That is too long for a heading (300 characters at most).' };
      } else {
        own = { id, type: 'quote', text: '', ...look(block) };
        setParas(own, [para]);
      }
      const out: StoryBlock[] = [];
      const before = paras.slice(0, index), after = paras.slice(index + 1);
      if (before.length) out.push(textBlock(block.id, before, block).block);
      out.push(own);
      if (after.length) out.push(textBlock(before.length || own.id !== block.id ? (before.length ? newId() : block.id) : newId(), after, block).block);
      found.siblings.splice(found.index, 1, ...out);
      block = own;
      index = 0;
    }
    message = made.message ?? message;
    caret = { id: block.id, index, offset: Math.min(i === 0 ? from.offset : 0, Array.from(block.text ?? '').length) };
  }
  if (target === 'heading' && lostFormat) message = 'Headings are plain text, so bold, italic and links were taken out. Undo to bring them back.';
  return { blocks, caret, message };
}

/** Puts pasted content at the caret. One paragraph goes into the line; anything more is added as its own parts. */
export function insertPieces(input: StoryBlock[], caret: Caret, pieces: Piece[], newId: NewId): Edit | null {
  if (!pieces.length) return { blocks: input, caret };
  const block = get(input, caret.id);
  if (!block) return null;
  if (pieces.length === 1 && pieces[0].type === 'para') return insertCells(input, caret, pieces[0].cells);
  // Into a list: every line becomes an item.
  if (block.type === 'list') {
    const lines = pieces.flatMap((p) => (p.type === 'list' ? p.items : p.type === 'heading' ? [p.text] : [cellText(p.cells)])).filter((l) => l.trim());
    const items = (block.items?.length ? [...block.items] : ['']) as string[];
    const chars = Array.from(items[caret.index] ?? '');
    const before = chars.slice(0, caret.offset).join(''), after = chars.slice(caret.offset).join('');
    const added = lines.map((line, i) => (i === 0 ? before : '') + line + (i === lines.length - 1 ? after : ''));
    items.splice(caret.index, 1, ...added);
    if (items.length > 50) return { blocks: input, caret, message: 'A list can have at most 50 items. Nothing was pasted.' };
    const blocks = clone(input);
    get(blocks, caret.id)!.items = items;
    return { blocks, caret: { id: caret.id, index: caret.index + added.length - 1, offset: Array.from(added[added.length - 1]).length - Array.from(after).length } };
  }
  if (block.type !== 'text' && block.type !== 'quote') return null;
  const blocks = clone(input);
  const found = at(blocks, caret.id)!;
  const paras = parasOf(found.siblings[found.index]);
  const here = paras[caret.index];
  if (!here) return null;
  const head = here.cells.slice(0, caret.offset), tail = here.cells.slice(caret.offset);
  // The first and last pasted paragraphs join the words around the caret; an empty side of the line is dropped.
  const queue = [...pieces];
  const first = queue[0]?.type === 'para' ? (queue.shift() as { cells: Cell[] }).cells : null;
  const last = queue.length && queue[queue.length - 1].type === 'para' ? (queue.pop() as { cells: Cell[] }).cells : null;
  type Part = { para: Para; end?: number } | { module: StoryBlock };
  const parts: Part[] = paras.slice(0, caret.index).map((para) => ({ para }));
  if (first) parts.push({ para: { cells: [...head, ...first] } });
  else if (head.length) parts.push({ para: { cells: head } });
  for (const [i, piece] of queue.entries()) {
    if (piece.type === 'quote' && piece.group !== undefined && (queue[i - 1] as { group?: number } | undefined)?.group === piece.group) continue; // said with the one before
    if (piece.type === 'para') parts.push({ para: { cells: piece.cells } });
    else if (piece.type === 'heading') parts.push({ module: { id: newId(), type: 'heading', level: piece.level, text: Array.from(piece.text).slice(0, 300).join('') } });
    else if (piece.type === 'list') for (let i = 0; i < piece.items.length; i += 50) parts.push({ module: { id: newId(), type: 'list', items: piece.items.slice(i, i + 50) } });
    else {
      const said = [{ cells: piece.cells }];
      for (let next = i + 1; piece.group !== undefined && (queue[next] as { group?: number } | undefined)?.group === piece.group; next++) said.push({ cells: (queue[next] as { cells: Cell[] }).cells });
      const quote: StoryBlock = { id: newId(), type: 'quote', text: '' };
      setParas(quote, said);
      parts.push({ module: quote });
    }
  }
  // Where the caret ends up: after the last pasted words.
  if (last) parts.push({ para: { cells: [...last, ...tail] }, end: last.length });
  else parts.push({ para: { cells: tail }, end: 0 });
  parts.push(...paras.slice(caret.index + 1).map((para) => ({ para })));

  // Paragraphs next to each other share a module; the first such module keeps the old one's id.
  const out: StoryBlock[] = [];
  let group: Part[] = [];
  let kept = false, message: string | undefined;
  let target: Caret | null = null;
  const flush = () => {
    if (!group.length) return;
    const list = group as { para: Para; end?: number }[];
    group = [];
    const id = kept ? newId() : caret.id;
    kept = true;
    const made: StoryBlock = { id, type: block.type, text: '', ...look(block) };
    const index = list.findIndex((p) => p.end !== undefined);
    if (index >= 0) target = { id, index, offset: list[index].end! };
    message = setParas(made, list.map((p) => p.para)) ?? message;
    out.push(made);
  };
  for (const [i, part] of parts.entries()) {
    if ('module' in part) { flush(); out.push(part.module); continue; }
    // Nothing left after what was pasted: no empty paragraph is added for it.
    if (part.end === 0 && !part.para.cells.length && i === parts.length - 1 && i > 0) continue;
    group.push(part);
  }
  flush();
  found.siblings.splice(found.index, 1, ...out);
  return { blocks, caret: target ?? endOf(out[out.length - 1]) ?? { id: out[out.length - 1].id, index: -1, offset: 0 }, message };
}

/** Adds a new module after the caret's paragraph, cutting a Paragraph module in two there when needed. */
export function insertBlock(input: StoryBlock[], caret: Caret, added: StoryBlock, newId: NewId): Edit {
  const blocks = clone(input);
  const found = caret.id ? at(blocks, caret.id) : undefined;
  const focus = () => startOf(added) ?? (added.type === 'section' ? startOf(added.content![0][0]) : null) ?? { id: added.id, index: -1, offset: 0 };
  if (!found) { blocks.push(added); return { blocks, caret: focus() }; }
  // A section never goes inside a section: it follows the one the caret is in.
  if (added.type === 'section' && found.section) {
    const outer = at(blocks, found.section.id)!;
    outer.siblings.splice(outer.index + 1, 0, added);
    return { blocks, caret: focus() };
  }
  const block = found.siblings[found.index];
  if (block.type === 'text' && editable(block)) {
    const paras = parasOf(block);
    const index = Math.max(0, caret.index);
    const emptyHere = !paras[index]?.cells.length;
    const before = paras.slice(0, emptyHere ? index : index + 1), after = paras.slice(index + 1);
    // Text takes the place of the empty line it was asked for on.
    const out: StoryBlock[] = [];
    if (before.length) out.push(textBlock(block.id, before, block).block);
    out.push(added);
    if (after.length) out.push(textBlock(before.length ? newId() : block.id, after, block).block);
    found.siblings.splice(found.index, 1, ...out);
  } else found.siblings.splice(found.index + 1, 0, added);
  return { blocks, caret: focus() };
}

/** Removes a module; the story always keeps a paragraph to type in. */
export function remove(input: StoryBlock[], id: string, newId?: NewId): Edit | null {
  const blocks = clone(input);
  const found = at(blocks, id);
  if (!found) return null;
  const list = order(blocks);
  const position = list.findIndex((x) => x.block.id === id);
  found.siblings.splice(found.index, 1);
  // An emptied column keeps a paragraph to write in.
  if (found.section && !found.siblings.length && newId) found.siblings.push(textBlock(newId(), [{ cells: [] }]).block);
  if (!blocks.length && newId) blocks.push(textBlock(newId(), [{ cells: [] }]).block);
  const after = order(blocks);
  const near = after[Math.max(0, position - 1)]?.block ?? after[0]?.block;
  return { blocks, caret: near ? endOf(near) ?? { id: near.id, index: -1, offset: 0 } : null };
}

/**
 * Moves one part up or down. A paragraph of several moves past one paragraph or part; anything else moves as a whole module
 * among its neighbours in the same column. Null when it is already at the end.
 */
export function move(input: StoryBlock[], caret: Caret, by: -1 | 1, newId: NewId): Edit | null {
  const blocks = clone(input);
  const found = at(blocks, caret.id);
  if (!found) return null;
  const block = found.siblings[found.index];
  if (block.type === 'list' && caret.index >= 0 && (block.items?.length ?? 0) > 1) {
    const items = [...(block.items ?? [])] as string[];
    const to = caret.index + by;
    if (to >= 0 && to < items.length) {
      [items[caret.index], items[to]] = [items[to], items[caret.index]];
      block.items = items;
      return { blocks, caret: { ...caret, index: to } };
    }
  }
  const paragraphs = block.type === 'text' && editable(block) ? parasOf(block) : null;
  if (paragraphs && paragraphs.length > 1 && caret.index >= 0) {
    const to = caret.index + by;
    if (to >= 0 && to < paragraphs.length) {
      const moved = paragraphs[caret.index];
      paragraphs[caret.index] = paragraphs[to];
      paragraphs[to] = moved;
      return { blocks, caret: { ...caret, index: to }, message: setParas(block, paragraphs) };
    }
    // Out of its module, past the neighbour.
    const neighbour = found.siblings[found.index + by];
    if (!neighbour) return null;
    const [moved] = paragraphs.splice(caret.index, 1);
    setParas(block, paragraphs);
    const own = textBlock(newId(), [moved], block);
    found.siblings.splice(by < 0 ? found.index - 1 : found.index + 2, 0, own.block);
    return { blocks, caret: { id: own.block.id, index: 0, offset: caret.offset }, message: own.message };
  }
  const to = found.index + by;
  if (to < 0 || to >= found.siblings.length) return null;
  found.siblings.splice(to, 0, found.siblings.splice(found.index, 1)[0]);
  return { blocks, caret };
}
