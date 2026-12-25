// Where a dragged photo or part can go in the new editor (issue #222), and what the module list is afterwards. Pure.
// The result is always ordinary modules: their order, and on a photo the placement, width and start line of issue #220.
// Words are never changed: a paragraph module may be cut in two between paragraphs, or two halves joined again.
import { editable, parasOf, setParas, type NewId } from './canvas-ops.ts';
import { parseRich } from './canvas-markdown.ts';
import { findStoryBlockLocation, type StoryBlock } from './story-blocks.ts';

/** A place: in the top level (box '') or a column (`sectionId:column`), before module `before` (null: at the end), or
 *  before paragraph `para` inside that paragraph module (0: before the module). */
export interface Place { box: string; before: string | null; para: number }
/** A line the photo or part can stand beside: a paragraph (`unit`) or a whole module (unit -1). */
export interface Row { place: Place; id: string; unit: number; type: StoryBlock['type']; number: number }
export interface Box { box: string; rows: Row[] }

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
export const paragraphsIn = (block: StoryBlock): number => (block.type === 'text' && editable(block) ? parasOf(block).length : 1);
export const samePlace = (a: Place, b: Place): boolean => a.box === b.box && a.before === b.before && a.para === b.para;

function listOf(blocks: StoryBlock[], box: string): StoryBlock[] | undefined {
  if (!box) return blocks;
  const at = box.lastIndexOf(':');
  return blocks.find((b) => b.id === box.slice(0, at) && b.type === 'section')?.content?.[Number(box.slice(at + 1))];
}

/** Every box with its rows, in reading order; a section's columns follow the section's own row. */
export function boxes(blocks: readonly StoryBlock[]): Box[] {
  const out: Box[] = [];
  let paragraph = 0;
  const walk = (list: readonly StoryBlock[], box: string) => {
    const rows: Row[] = [];
    out.push({ box, rows });
    for (const block of list) {
      const paras = block.type === 'text' && editable(block) ? paragraphsIn(block) : 0;
      if (!paras) rows.push({ place: { box, before: block.id, para: 0 }, id: block.id, unit: -1, type: block.type, number: block.type === 'text' ? ++paragraph : 0 });
      for (let i = 0; i < paras; i++) rows.push({ place: { box, before: block.id, para: i }, id: block.id, unit: i, type: 'text', number: ++paragraph });
      if (block.type === 'section') (block.content ?? []).forEach((column, i) => walk(column, `${block.id}:${i}`));
    }
  };
  walk(blocks, '');
  return out;
}

/** Every place in reading order, for moving step by step: a section's columns come between it and what follows. */
export function places(blocks: readonly StoryBlock[]): Place[] {
  const out: Place[] = [];
  const walk = (list: readonly StoryBlock[], box: string) => {
    for (const block of list) {
      const paras = block.type === 'text' && editable(block) ? paragraphsIn(block) : 1;
      for (let i = 0; i < paras; i++) out.push({ box, before: block.id, para: i });
      if (block.type === 'section') (block.content ?? []).forEach((column, i) => walk(column, `${block.id}:${i}`));
    }
    out.push({ box, before: null, para: 0 });
  };
  walk(blocks, '');
  return out;
}

export interface Taken {
  /** The list without what was taken. */
  base: StoryBlock[];
  block: StoryBlock;
  /** Where it was, in the terms of `base`. */
  from: Place;
}

/**
 * Takes a module out, or one paragraph (`unit`) of a paragraph module that has several, which becomes a module of its own.
 */
export function takeOut(input: readonly StoryBlock[], id: string, unit: number, newId: NewId): Taken | null {
  const base = clone(input) as StoryBlock[];
  const found = findStoryBlockLocation(base, id);
  if (!found) return null;
  const block = found.siblings[found.index];
  const box = found.section ? `${found.section.id}:${found.column}` : '';
  const next = found.siblings[found.index + 1]?.id ?? null;
  if (unit >= 0 && block.type === 'text' && paragraphsIn(block) > 1) {
    const paras = parasOf(block);
    const [para] = paras.splice(unit, 1);
    if (!para) return null;
    setParas(block, paras);
    const own: StoryBlock = { id: newId(), type: 'text', text: '', ...(block.align ? { align: block.align } : {}), ...(block.spacing ? { spacing: block.spacing } : {}) };
    setParas(own, [para]);
    return { base, block: own, from: unit < paras.length ? { box, before: id, para: unit } : { box, before: next, para: 0 } };
  }
  found.siblings.splice(found.index, 1);
  return { base, block, from: { box, before: next, para: 0 } };
}

const look = (b: StoryBlock) => `${b.align ?? ''} ${b.spacing ?? ''}`;
/** The paragraphs of two modules said one after the other, or null when one module could not say exactly the same. */
function joined(a: StoryBlock, b: StoryBlock): string | null {
  // Spacing someone set is theirs: such paragraphs stay as they are.
  if (a.type !== 'text' || b.type !== 'text' || !a.text || !b.text || a.spacing || b.spacing || look(a) !== look(b) || !editable(a) || !editable(b)) return null;
  const text = `${a.text}\n\n${b.text}`;
  const words = (paras: ReturnType<typeof parseRich>) => JSON.stringify((paras ?? []).map((p) => p.cells.map((c) => [c.c, !!c.b, !!c.i, c.a?.href ?? ''])));
  const all = parseRich(text);
  return all && words(all) === words([...parasOf(a), ...parasOf(b)]) ? text : null;
}

/**
 * What this editing session's drags have taken apart, so that only that is ever put back together: pairs of paragraph
 * modules that were one (`first` then `second`), and paragraphs carried out of a module. Pairs are only ever added: an
 * undo can bring either shape back.
 */
export class Cuts {
  private pairs: Set<string>;
  private carried: Map<string, string>;
  constructor(from?: Cuts) {
    this.pairs = new Set(from?.pairs);
    this.carried = new Map(from?.carried);
  }
  private after(id: string): string[] { return [...this.pairs].filter((p) => p.startsWith(`${id}|`)).map((p) => p.slice(id.length + 1)); }
  /** `first` was cut and its end became `second`: what followed `first` now follows `second`. */
  cut(first: string, second: string): void {
    for (const next of this.after(first)) this.pairs.add(`${second}|${next}`);
    this.pairs.add(`${first}|${second}`);
  }
  wereOne(first: string, second: string): boolean { return this.pairs.has(`${first}|${second}`); }
  /** `second` went back into `first`: what followed it, and what was carried out of it, is now `first`'s. */
  joined(first: string, second: string): void {
    for (const next of this.after(second)) if (next !== first) this.pairs.add(`${first}|${next}`);
    for (const [paragraph, module] of this.carried) if (module === second) this.carried.set(paragraph, first);
  }
  /** `paragraph` became a module of its own when it was taken out of `module`. */
  took(paragraph: string, module: string): void { this.carried.set(paragraph, this.carried.get(module) ?? module); }
  home(paragraph: string): string | undefined { return this.carried.get(paragraph); }
}

/** Cuts a paragraph module before paragraph `para`. The new half, or null when there was nothing to cut. */
function cut(list: StoryBlock[], index: number, para: number, newId: NewId): StoryBlock | null {
  const block = list[index];
  if (para <= 0 || para >= paragraphsIn(block)) return null;
  const paras = parasOf(block);
  const second: StoryBlock = { id: newId(), type: 'text', text: '', ...(block.align ? { align: block.align } : {}), ...(block.spacing ? { spacing: block.spacing } : {}) };
  setParas(second, paras.slice(para));
  setParas(block, paras.slice(0, para));
  list.splice(index + 1, 0, second);
  return second;
}

/** A photo in a column takes the column's width: a size and start line are only for the page's own column. */
export function inColumn(block: StoryBlock): StoryBlock {
  const out = { ...block };
  delete out.placement; delete out.width; delete out.linesDown;
  return out;
}

export interface Placed {
  blocks: StoryBlock[];
  /** The module the part is now in, and its paragraph there when it went back into a paragraph module (otherwise -1). */
  id: string;
  unit: number;
}

/**
 * A carried paragraph put down inside, or right beside, the module it came out of goes back into it: it was never a part
 * of its own. Null when that is not the place. `list` may be one column's parts, so it is never the answer's story.
 */
function home(list: StoryBlock[], block: StoryBlock, index: number, place: Place, cuts: Cuts): Omit<Placed, 'blocks'> | null {
  const module = cuts.home(block.id);
  if (!module || block.type !== 'text' || block.spacing || !editable(block) || paragraphsIn(block) !== 1 || !block.text) return null;
  const at = list.findIndex((b) => b.id === module);
  const into = list[at];
  if (!into || into.type !== 'text' || into.spacing || !into.text || !editable(into) || look(into) !== look(block)) return null;
  const paragraph = index === at && place.para ? place.para : index === at ? 0 : index === at + 1 && !place.para ? paragraphsIn(into) : -1;
  if (paragraph < 0) return null;
  const paras = parasOf(into);
  paras.splice(paragraph, 0, ...parasOf(block));
  const made = { ...into };
  setParas(made, paras);
  if (paragraphsIn(made) !== paras.length) return null;
  list[at] = made;
  return { id: into.id, unit: paragraph };
}

/**
 * The list with `block` put at `place`. Where it left two paragraph modules side by side (`from`) that a drag had cut
 * apart, they are one again; paragraphs someone kept apart stay apart. `cuts` is told exactly what was cut and joined
 * (hand it a copy for a trial). Null when the place is gone.
 */
export function putAt(base: readonly StoryBlock[], block: StoryBlock, place: Place, newId: NewId, from?: Place, cuts: Cuts = new Cuts()): Placed | null {
  const blocks = clone(base) as StoryBlock[];
  const list = listOf(blocks, place.box);
  if (!list) return null;
  const added = place.box && block.type === 'image' ? inColumn(block) : clone(block);
  let index = place.before === null ? list.length : list.findIndex((b) => b.id === place.before);
  if (index < 0) return null;
  const back = home(list, added, index, place, cuts);
  if (!back) {
    const second = place.para ? cut(list, index, place.para, newId) : null;
    if (second) { cuts.cut(list[index].id, second.id); index++; }
    list.splice(index, 0, added);
  }
  // Heal the gap it left, unless it went back into it.
  if (from && from.para === 0) {
    const source = listOf(blocks, from.box);
    if (source) {
      let at = from.before === null ? source.length : source.findIndex((b) => b.id === from.before);
      if (at > 0 && at < source.length && source[at - 1] !== added && source[at] !== added && cuts.wereOne(source[at - 1].id, source[at].id)) {
        const first = source[at - 1], second = source[at];
        const text = joined(first, second);
        if (text !== null) {
          source[at - 1] = { ...first, text };
          source.splice(at, 1);
          cuts.joined(first.id, second.id);
          // It went into what has just become one with its neighbour.
          if (back && back.id === second.id) { back.id = first.id; back.unit += paragraphsIn(first); }
        }
      }
    }
  }
  return { blocks, ...(back ?? { id: added.id, unit: -1 }) };
}
