// What a copy or cut puts on the clipboard, made from the module list: words with their bold, italic and links, headings,
// quotes and lists, as HTML and as plain text. Never from the page's own elements.
import { isLinkUrl, type Cell } from '../../lib/canvas-markdown';
import { order, editable, unitsOf, selectedUnits, type Caret } from '../../lib/canvas-ops';
import { moduleWords } from '../../lib/module-words';
import type { StoryBlock } from '../../lib/story-blocks';

export interface Clip {
  html: string;
  text: string;
  /** Parts in the selection with no words to copy (photos, dividers). */
  left: StoryBlock['type'][];
  /** Parts the canvas can't edit: their words are copied, their shape is not. */
  asWords: StoryBlock['type'][];
}
const PICTURES: StoryBlock['type'][] = ['image', 'gallery', 'flyer', 'divider'];

/** Cells as inline elements. Built as elements of a page that is never shown, then written out. */
function inline(doc: Document, parent: Node, cells: readonly Cell[]): void {
  for (let i = 0; i < cells.length;) {
    const cell = cells[i];
    let end = i + 1;
    while (end < cells.length && !!cells[end].b === !!cell.b && !!cells[end].i === !!cell.i && cells[end].a === cell.a && cells[end].c !== '\n' && cell.c !== '\n') end++;
    if (cell.c === '\n') { parent.appendChild(cell.br !== undefined ? doc.createElement('br') : doc.createTextNode(' ')); i = end; continue; }
    let into = parent;
    if (cell.a && isLinkUrl(cell.a.href)) { const a = doc.createElement('a'); a.setAttribute('href', cell.a.href); into = into.appendChild(a); }
    if (cell.b) into = into.appendChild(doc.createElement('strong'));
    if (cell.i) into = into.appendChild(doc.createElement('em'));
    into.appendChild(doc.createTextNode(cells.slice(i, end).map((c) => c.c).join('')));
    i = end;
  }
}
const words = (cells: readonly Cell[]) => cells.map((c) => (c.c === '\n' ? (c.br !== undefined ? '\n' : ' ') : c.c)).join('');

export function clipboard(blocks: StoryBlock[], from: Caret, to: Caret): Clip {
  const doc = document.implementation.createHTMLDocument('');
  const list = order(blocks);
  const a = list.findIndex((x) => x.block.id === from.id), b = list.findIndex((x) => x.block.id === to.id);
  const range = list.slice(Math.max(a, 0), b + 1);
  const left: StoryBlock['type'][] = [], asWords: StoryBlock['type'][] = [];
  const inside = range.filter((x) => editable(x.block));
  // A selection that starts or ends on a part without words takes the words from its neighbour.
  let units: ReturnType<typeof selectedUnits> = [];
  if (inside.length) {
    const first = from.index >= 0 ? from : { id: inside[0].block.id, index: 0, offset: 0 };
    const lastUnits = unitsOf(inside[inside.length - 1].block);
    const last = to.index >= 0 ? to : { id: inside[inside.length - 1].block.id, index: lastUnits.length - 1, offset: lastUnits[lastUnits.length - 1].cells.length };
    units = selectedUnits(blocks, first, last);
  }
  const body = doc.body;
  // Within one line only its words are taken, so pasting them keeps to the line.
  if (units.length === 1 && range.length === 1) {
    const cells = units[0].cells.slice(units[0].start, units[0].end);
    inline(doc, body, cells);
    return { html: body.innerHTML, text: words(cells), left, asWords };
  }
  const text: string[] = [];
  let lines: string[] = [];
  const flush = () => { if (lines.length) text.push(lines.join('\n')); lines = []; };
  for (const { block } of range) {
    if (!editable(block)) {
      // What it says, so that a cut never takes words away with nowhere to get them back from but Undo.
      const said = PICTURES.includes(block.type) ? [] : moduleWords([block]);
      if (!said.length) { left.push(block.type); continue; }
      asWords.push(block.type);
      for (const chunk of said) {
        const el = body.appendChild(doc.createElement('p'));
        chunk.split('\n').forEach((line, i) => { if (i) el.appendChild(doc.createElement('br')); el.appendChild(doc.createTextNode(line)); });
        text.push(chunk);
      }
      continue;
    }
    const mine = units.filter((unit) => unit.id === block.id);
    if (!mine.length) continue;
    const holder = mine[0].kind === 'item' ? body.appendChild(doc.createElement('ul')) : mine[0].kind === 'quote' ? body.appendChild(doc.createElement('blockquote')) : body;
    for (const unit of mine) {
      const cells = unit.cells.slice(unit.start, unit.end);
      const el = holder.appendChild(doc.createElement(unit.kind === 'item' ? 'li' : unit.kind === 'heading' ? (block.level === 3 ? 'h3' : 'h2') : 'p'));
      inline(doc, el, cells);
      if (unit.kind === 'item') lines.push(words(cells)); else text.push(words(cells));
    }
    flush();
  }
  return { html: body.innerHTML, text: text.join('\n\n'), left, asWords };
}
