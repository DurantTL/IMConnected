// How a change is made: planned ones (Enter, delete across parts, paste, move) and what the browser typed itself.
import { checkStoryBlockLength, countStoryBlocks, storyBlocksToMarkdown, findStoryBlockLocation, STORY_BLOCK_LIMIT, type StoryBlock } from '../../../lib/story-blocks';
import { order, editable as canType, unitsOf, type Edit } from '../../../lib/canvas-ops';
import type { BuilderBridge } from '../../editor-bus';
import { looseText, readModule, regroup, unitsIn, untidy } from '../view';
import { writeRich } from '../../../lib/canvas-markdown';
import { nameOf } from '../words-for-parts';
import type { CaretKeeper } from './caret';
import type { Drawing } from './draw';
import type { State } from './state';

interface Deps { host: HTMLElement; bridge: BuilderBridge; state: State; drawing: Drawing; caret: CaretKeeper; composing: () => boolean; dragging: () => boolean }

const SECTION_SPACE = 'A two-column part needs three spaces.';
const HEADING_MAX = 300;
const TAKEN = 'Text added by a browser tool was taken in as new paragraphs.';
const REPEATED = 'A browser tool keeps adding the same text, so it was not taken in again. Turn the tool off for this page.';
/** The same loose text may be taken twice in this long; after that it is left out. */
const REPEAT_MS = 2000;
const REFUSED = 'A browser tool changed the story in a way the editor can’t take in, so that change was not made. The story is as it was; paste the tool’s text if you want it.';

/** "1 photo and 2 paragraphs", from the types of what a change took away with it. */
export function listed(types: readonly StoryBlock['type'][]): string {
  const count = new Map<string, number>();
  for (const type of types) { const name = nameOf({ id: '', type }).toLowerCase(); count.set(name, (count.get(name) ?? 0) + 1); }
  const parts = [...count].map(([name, n]) => `${n} ${name}${n > 1 && !name.endsWith('s') ? 's' : ''}`);
  return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0] ?? '';
}

export function createChanges({ host, bridge, state, drawing, caret, composing, dragging }: Deps) {
  const savingEl = host.querySelector<HTMLElement>('[data-canvas-saving]')!;
  const liveEl = host.querySelector<HTMLElement>('[data-canvas-live]')!;
  const { prose, moduleEl } = drawing;
  let told = false;
  let word = 0;

  function within(next: StoryBlock[]): boolean {
    if (countStoryBlocks(next) > STORY_BLOCK_LIMIT) { state.announce(countStoryBlocks(next) - countStoryBlocks(state.blocks()) === 3 ? SECTION_SPACE : `A story can have up to ${STORY_BLOCK_LIMIT} parts. Nothing was added.`); return false; }
    if (order(next).some((x) => x.block.type === 'heading' && Array.from(x.block.text ?? '').length > HEADING_MAX
      && (x.block.text ?? '') !== order(state.blocks()).find((y) => y.block.id === x.block.id)?.block.text)) {
      state.announce(`A heading can have at most ${HEADING_MAX} characters. Nothing was added.`);
      return false;
    }
    try { checkStoryBlockLength(next); }
    catch (error) {
      // Something already too long may still be made shorter.
      let now = Infinity, then = 0;
      try { now = storyBlocksToMarkdown(state.blocks()).length; then = storyBlocksToMarkdown(next).length; } catch { then = Infinity; now = 0; }
      if (then >= now) { state.announce(`${error instanceof Error ? error.message : 'The story is too long.'} Nothing was added.`); return false; }
    }
    return true;
  }
  function firstChange(wasVirtual: boolean) {
    if (!wasVirtual || told) return;
    told = true;
    savingEl.textContent = 'This story will now be saved in parts. The classic editor can still edit it.';
    savingEl.hidden = false;
    liveEl.textContent = savingEl.textContent;
  }

  /** Makes a planned change: one undo step, then the caret goes where the change says. */
  function commit(edit: Edit | null, key = ''): boolean {
    if (!edit || !state.canEdit()) return false;
    const now = state.read();
    if (edit.blocks !== now.blocks && JSON.stringify(edit.blocks) !== JSON.stringify(now.blocks)) {
      if (!within(edit.blocks)) return false;
      bridge.remember(key);
      bridge.apply(edit.blocks, edit.caret?.id);
      firstChange(now.virtual);
    }
    caret.set(edit.caret);
    const removed = edit.removed?.length ? `Removed with the selection: ${listed(edit.removed)}. Undo to bring ${edit.removed.length === 1 ? 'it' : 'them'} back.` : '';
    const said = [edit.message, removed].filter(Boolean).join(' ');
    if (said) state.announce(said);
    return true;
  }

  const typingKey = (id: string) => `canvas:${id}:${word}`;

  // When each piece of loose text was last seen. A tool that writes its words again each time they are taken away would
  // otherwise fill the story with copies of them.
  const seenLoose = new Map<string, number[]>();
  let refusedRepeat = false;
  function again(words: string): boolean {
    const key = words.replace(/\s+/g, ' ').trim();
    if (!key) return false;
    const now = Date.now();
    for (const [old, times] of seenLoose) if (now - times[times.length - 1] >= REPEAT_MS) seenLoose.delete(old);
    const times = (seenLoose.get(key) ?? []).filter((t) => now - t < REPEAT_MS);
    const repeated = times.length >= 2;
    seenLoose.set(key, [...times.slice(-2), now]);
    if (repeated) refusedRepeat = true;
    return repeated;
  }

  /**
   * After the browser typed: the modules take what their elements now say. Usually that is the one with the caret; a
   * spelling or grammar tool may change others, and all of them are taken in the same step.
   */
  function typed(boundary: boolean) {
    // While something is in the hand the page shows a trial: nothing on it is taken for the story, by a save or otherwise.
    if (dragging()) return;
    // A space, even one the line does not keep, ends the word: the next letters are a new undo step.
    if (boundary) word++;
    const sel = prose.ownerDocument.getSelection();
    const at = sel?.anchorNode ? caret.caretAt(sel.anchorNode, sel.anchorOffset) : null;
    const touched = new Set(drawing.takeChanged());
    if (at) touched.add(at.id);
    if (!state.canEdit()) return;
    const now = state.read();
    const next = JSON.parse(JSON.stringify(now.blocks)) as StoryBlock[];
    const putBack = (why: string) => {
      drawing.reconcile('all');
      if (at) caret.set({ ...at, offset: Math.min(at.offset, caret.length(at)) });
      state.announce(why);
    };
    // A keyboard that joins parts by itself can't always be stopped, and a tool can rewrite the whole page. A part that
    // is gone, or has lost a paragraph, was not changed by typing: what the browser made is not believed, so no words end
    // up twice and nothing goes missing. It is always said.
    if (order(next).some((x) => !moduleEl(x.block.id)) || drawing.intruded()) { putBack(REFUSED); return; }
    // Anything a tool put outside the known lines is made into lines, so that it is read and saved, not just seen.
    let regrouped = false;
    refusedRepeat = false;
    for (const id of touched) {
      const el = moduleEl(id);
      if (el && el.dataset.island === undefined && regroup(prose.ownerDocument, el, again)) regrouped = true;
    }
    const seen = new Set<string>();
    const loose = [prose, ...prose.querySelectorAll<HTMLElement>('.story-section-column')].flatMap((container) => {
      // Where text with nothing before it goes: the top of the story, or of its column.
      const section = container === prose ? null : container.parentElement!;
      const top = section ? next.find((b) => b.id === section.dataset.section)?.content?.[[...section.children].indexOf(container)] : next;
      return looseText(container, seen).map((piece) => ({ ...piece, top: top ?? next }));
    });
    // Words put in a two-column part but in neither column follow the part.
    for (const section of prose.querySelectorAll<HTMLElement>('.story-section')) {
      if (section.closest('[data-island]')) continue;
      for (const piece of looseText(section, new Set())) loose.push({ after: section.dataset.section!, cells: piece.cells, top: next });
    }
    for (const piece of loose) {
      piece.cells = piece.cells.filter((cells) => !again(cells.map((c) => c.c).join('')));
      if (!piece.cells.length) continue;
      const made: StoryBlock = { id: bridge.uid(), type: 'text', text: writeRich(piece.cells.map((cells) => ({ cells }))).text };
      const found = piece.after ? findStoryBlockLocation(next, piece.after) : null;
      if (found) found.siblings.splice(found.index + 1, 0, made); else piece.top.unshift(made);
      regrouped = true;
    }
    // Said after whatever else is said, so it is what stays.
    const sayRepeat = () => { if (refusedRepeat) state.announce(REPEATED); };
    if (!touched.size && !loose.length) { sayRepeat(); return; }
    const took: { el: Element; block: StoryBlock }[] = [];
    let simplified = false, reshaped = false;
    for (const id of touched) {
      const found = findStoryBlockLocation(next, id);
      const el = moduleEl(id);
      if (!found || !el || el.dataset.island !== undefined) continue;
      const block = found.siblings[found.index];
      if (!canType(block)) continue;
      if ((block.type === 'text' || block.type === 'quote' || block.type === 'list') && unitsIn(el).length < unitsOf(block).length) { putBack(REFUSED); return; }
      const read = readModule(el, block);
      const same = read.items ? JSON.stringify(read.items) === JSON.stringify(block.items?.length ? block.items : ['']) : read.text === (block.text ?? '');
      if (read.reshaped) reshaped = true;
      if (same) { took.push({ el, block }); continue; }
      if (read.items) block.items = read.items; else block.text = read.text;
      simplified ||= read.simplified;
      took.push({ el, block });
    }
    if (at) caret.setLast(at);
    if (JSON.stringify(next) === JSON.stringify(now.blocks)) {
      for (const { el, block } of took) drawing.trust(el, block);
      if (refusedRepeat) { drawing.reconcile('all'); if (at) caret.set(at); }
      sayRepeat();
      return;
    }
    if (!within(next)) { drawing.reconcile('all'); if (at) caret.set({ ...at, offset: Math.min(at.offset, caret.length(at)) }); return; }
    bridge.remember(typingKey(at?.id ?? [...touched][0]));
    for (const { el, block } of took) drawing.trust(el, block);
    bridge.apply(next, at?.id);
    firstChange(now.virtual);
    if (regrouped) state.announce(TAKEN);
    else if (simplified) state.announce('Some formatting could not be kept there. The words are all there.');
    // The browser sometimes leaves styled spans behind, or two breaks that are a new paragraph: build those lines again.
    const rebuild = took.filter(({ el }) => unitsIn(el).some(untidy)).map(({ block }) => block.id);
    if ((rebuild.length || reshaped || regrouped) && !composing()) {
      drawing.reconcile(reshaped || regrouped ? 'all' : rebuild);
      if (at) caret.set(at);
    } else caret.mark();
    sayRepeat();
  }

  /** Takes in what changed on the page without a typing event: a tool writing on its own, or just before a save. */
  function flush() {
    if (!composing() && state.canEdit() && drawing.pending()) typed(false);
  }
  drawing.onOutside(flush);

  return { commit, typed, typingKey, flush };
}
export type Changes = ReturnType<typeof createChanges>;
