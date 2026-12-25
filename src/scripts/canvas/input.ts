// Typing on the canvas (issue #221). The browser types ordinary characters itself (so spell check, dictation, phone
// keyboards and input methods behave), and the module takes what the line then says. Anything that changes the shape of
// the story (Enter, joining lines, a selection over several parts, paste) is done on the module list instead.
import * as ops from '../../lib/canvas-ops';
import { LIMITS } from '../../lib/limits';
import type { StoryBlock } from '../../lib/story-blocks';
import type { Controls } from './controls';
import type { Drag } from './drag';
import type { Model, Selection } from './model';
import { lostWords, oneLine, readHtml, readText } from './paste';
import { read, unitsIn } from './view';
import { clipboard } from './clipboard';
import { listed } from './model/changes';

const PICTURES = 'Pictures can’t be pasted into the story. Drag photo files onto the page, or add them in Photos below.';

export function initInput(model: Model, controls: Controls, drag: Drag) {
  const { doc, win, prose, bridge, frame } = model;
  const uid = () => bridge.uid();
  const block = (id: string) => ops.order(model.blocks()).find((x) => x.block.id === id)?.block;

  /** The selection, with its words taken out first when there is one. */
  function cleared(s: Selection): ops.Edit | null {
    if (s.collapsed) return { blocks: model.blocks(), caret: s.from };
    return ops.deleteRange(model.blocks(), s.from, s.to, uid);
  }
  function chain(s: Selection, next: (blocks: StoryBlock[], caret: ops.Caret) => ops.Edit | null, key = '') {
    const first = cleared(s);
    if (!first?.caret) return;
    // A caret on a photo has no line to work on: the change happens after it.
    if (first.caret.index < 0) {
      const added = ops.insertBlock(first.blocks, first.caret, { id: uid(), type: 'text', text: '' }, uid);
      model.commit(added.caret && next(added.blocks, added.caret) || added);
      return;
    }
    const second = next(first.blocks, first.caret);
    if (second) model.commit({ ...second, message: second.message ?? first.message }, key);
    else if (!s.collapsed) model.commit(first);
  }
  /** True when there is room for this many more characters; says so when there isn't. */
  function room(count: number): boolean {
    if (bridge.state().body.length + count <= LIMITS.bodyMax) return true;
    model.announce(`The story is full (${LIMITS.bodyMax.toLocaleString('en-US')} characters). Nothing was added.`);
    return false;
  }

  /**
   * A new line is put in the element itself: at the end of a paragraph it is nothing yet in the stored text, but the
   * caret must stand on it until something is typed there.
   */
  function lineBreak() {
    const sel = doc.getSelection()!;
    const range = sel.getRangeAt(0);
    // At the start of a paragraph, or right after another break, a break is a new paragraph: that is how two read.
    const s = model.selection()!;
    const line = range.startContainer.parentElement?.closest('[data-unit]') ?? (range.startContainer as Element).closest?.('[data-unit]');
    if (line) {
      const before = doc.createRange();
      before.selectNodeContents(line);
      before.setEnd(range.startContainer, range.startOffset);
      const cells = read(before.cloneContents(), false);
      if (!cells.length || cells[cells.length - 1].c === '\n') {
        if (cells.length) { const trailing = [...line.querySelectorAll('br[data-br]')].filter((b) => before.intersectsNode(b)).at(-1); trailing?.remove(); }
        model.commit(ops.split(model.blocks(), s.from, uid));
        return;
      }
    }
    const br = doc.createElement('br');
    br.dataset.br = '\\';
    range.insertNode(br);
    const unit = br.closest<HTMLElement>('[data-unit]')!;
    if (![...unit.childNodes].slice([...unit.childNodes].indexOf(br) + 1).some((n) => n.textContent)) {
      const filler = doc.createElement('br');
      filler.dataset.filler = '';
      br.after(filler);
    }
    unit.removeAttribute('data-empty');
    sel.collapse(br.parentNode!, [...br.parentNode!.childNodes].indexOf(br) + 1);
    model.typed(true);
    model.reveal();
  }

  prose.addEventListener('beforeinput', (event) => {
    if (!model.canEdit()) { event.preventDefault(); return; }
    const type = event.inputType;
    if (type === 'historyUndo' || type === 'historyRedo') { event.preventDefault(); if (type === 'historyUndo') bridge.undo(); else bridge.redo(); return; }
    // A composition can't be stopped; its selection was dealt with when it began.
    if (event.isComposing || type === 'insertCompositionText' || type === 'deleteCompositionText' || type === 'insertFromComposition') return;
    const s = model.selection();
    if (!s) { event.preventDefault(); model.announce('That was not typed: click in the text to go on writing.'); return; }
    if (type === 'insertParagraph' || type === 'insertLineBreak') {
      event.preventDefault();
      const kind = block(s.from.id)?.type;
      if (!room(1)) return;
      if (type === 'insertLineBreak' && s.collapsed && (kind === 'text' || kind === 'quote')) lineBreak();
      else chain(s, (blocks, caret) => (type === 'insertParagraph' ? ops.split : ops.lineBreak)(blocks, caret, uid));
      return;
    }
    if (type.startsWith('format')) {
      event.preventDefault();
      if (type === 'formatBold') controls.format('bold');
      if (type === 'formatItalic') controls.format('italic');
      return;
    }
    if (type === 'insertFromPaste' || type === 'insertFromPasteAsQuotation' || type === 'insertFromDrop' || type === 'deleteByDrag' || type === 'deleteByCut') { event.preventDefault(); return; }
    if (type.startsWith('delete')) {
      const forward = /Forward/.test(type);
      if (!s.collapsed) {
        if (s.across || s.lines) { event.preventDefault(); model.commit(ops.deleteRange(model.blocks(), s.from, s.to, uid)); }
        // Emptying a line is done here too, so the browser never takes the line itself away.
        else if (s.from.offset === 0 && s.to.offset === model.length(s.from)) { event.preventDefault(); model.commit(ops.deleteRange(model.blocks(), s.from, s.to, uid)); }
        return;
      }
      if (s.from.index < 0) { event.preventDefault(); return; }
      const end = model.length(s.from);
      if (!forward && s.from.offset === 0) { event.preventDefault(); model.commit(ops.joinBackward(model.blocks(), s.from, uid)); return; }
      if (forward && s.from.offset >= end) { event.preventDefault(); model.commit(ops.joinForward(model.blocks(), s.from, uid)); return; }
      if (end === 1) {
        event.preventDefault();
        model.commit(ops.deleteRange(model.blocks(), { ...s.from, offset: 0 }, { ...s.from, offset: 1 }, uid));
      }
      return;
    }
    // Words going in.
    const text = event.data ?? event.dataTransfer?.getData('text/plain') ?? '';
    if (text === '/' && s.collapsed && s.from.index >= 0 && model.length(s.from) === 0 && block(s.from.id)?.type === 'text') {
      event.preventDefault();
      controls.openInsert(s.from, true);
      return;
    }
    if (!room(text.length)) { event.preventDefault(); return; }
    if (!s.collapsed && (s.across || s.lines)) {
      event.preventDefault();
      // Typing over a selection and going on typing is one undo step.
      chain(s, (blocks, caret) => ops.insertCells(blocks, caret, ops.toCells(oneLine(text))), model.typingKey(s.from.id));
    }
  });

  let boundary = false;
  prose.addEventListener('input', (event) => {
    const data = (event as InputEvent).data;
    boundary = typeof data === 'string' && /\s/.test(data);
    model.typed(boundary);
  });
  prose.addEventListener('compositionstart', () => {
    const s = model.selection();
    if (s && !s.collapsed && (s.across || s.lines)) { const edit = ops.deleteRange(model.blocks(), s.from, s.to, uid); if (edit) model.commit(edit); }
    model.composing = true;
  });
  prose.addEventListener('compositionend', () => {
    model.composing = false;
    model.typed(boundary);
  });

  // ---- clipboard and drop ----
  prose.addEventListener('paste', (event) => {
    event.preventDefault();
    if (!model.canEdit()) return;
    const s = model.selection();
    const clip = event.clipboardData;
    if (!s || !clip) return;
    const html = clip.getData('text/html'), text = clip.getData('text/plain');
    const first = cleared(s);
    if (!first?.caret) return;
    const at = block(s.from.id);
    const plainOnly = at?.type === 'heading';
    const found = html ? readHtml(html) : { pieces: readText(text), pictures: 0, lost: [] };
    // Some programs put only styles in their HTML; the plain text then has the words.
    let pieces = found.pieces.length || !text ? found.pieces : readText(text);
    const pictures = found.pictures > 0 || !pieces.length && clip.files.length > 0;
    let lost = found.lost;
    // A heading or a list item holds plain words.
    const item = at?.type === 'list' && pieces.every((p) => p.type === 'para') && pieces.length === 1;
    if (plainOnly || item) {
      const formats = pieces.some((p) => (p.type === 'para' || p.type === 'quote') && p.cells.some((c) => c.a || c.b || c.i));
      const link = pieces.some((p) => (p.type === 'para' || p.type === 'quote') && p.cells.some((c) => c.a));
      lost = formats ? [...new Set([...lost.filter((l) => l !== 'heading'), link ? 'links' : 'bold and italic'])] : [];
      if (plainOnly) pieces = text.trim() ? [{ type: 'para', cells: ops.toCells(oneLine(text.trim())) }] : [];
    }
    if (!pieces.length) { if (pictures) model.announce(PICTURES); return; }
    const size = pieces.reduce((n, p) => n + (p.type === 'list' ? p.items.join('\n').length : p.type === 'heading' ? p.text.length : p.cells.length) + 2, 0);
    if (!room(size - 2 - (s.collapsed ? 0 : 1))) return;
    let target = { blocks: first.blocks, caret: first.caret };
    if (target.caret.index < 0) {
      const added = ops.insertBlock(target.blocks, target.caret, { id: uid(), type: 'text', text: '' }, uid);
      target = { blocks: added.blocks, caret: added.caret! };
    }
    const edit = ops.insertPieces(target.blocks, target.caret, pieces, uid);
    if (!edit) return;
    const said = [edit.message, lostWords(lost), pictures ? PICTURES : ''].filter(Boolean).join(' ');
    model.commit({ ...edit, message: said || undefined });
  });
  // Copy and cut: built from the module list, never from the page's elements, so links, headings and lists come along.
  for (const type of ['copy', 'cut'] as const) prose.addEventListener(type, (event) => {
    const s = model.selection();
    if (!s || s.collapsed || !event.clipboardData) return;
    event.preventDefault();
    const clip = clipboard(model.blocks(), s.from, s.to);
    event.clipboardData.setData('text/plain', clip.text);
    event.clipboardData.setData('text/html', clip.html);
    const cut = type === 'cut' && model.canEdit();
    const many = (list: StoryBlock['type'][], one: string, more: string) => (list.length === 1 ? one : more);
    const notes = [
      clip.left.length ? `${listed(clip.left)} ${many(clip.left, 'was', 'were')} ${cut ? 'removed but ' : ''}not copied: only words can be.` : '',
      clip.asWords.length ? `${listed(clip.asWords)} ${many(clip.asWords, 'was', 'were')} copied as plain words only.` : '',
    ].filter(Boolean);
    if (cut && notes.length) notes.unshift('Cut.'), notes.push('Undo brings everything back.');
    if (!cut) { if (notes.length) model.announce(notes.join(' ')); return; }
    const edit = ops.deleteRange(model.blocks(), s.from, s.to, uid);
    if (edit && model.commit({ ...edit, removed: undefined }) && notes.length) model.announce(notes.join(' '));
  });
  // The browser's own drag and drop does nothing with text or HTML here (nothing from another page gets in that way);
  // files are photos.ts's, and parts of the story are dragged by drag.ts with the pointer.
  for (const type of ['dragstart', 'dragover', 'drop']) doc.addEventListener(type, (event) => {
    event.preventDefault();
    const data = (event as DragEvent).dataTransfer;
    if (data && [...data.types].includes('Files')) return;
    if (type === 'dragover' && data) data.dropEffect = 'copy';
    if (type === 'drop') model.announce('Dragging text isn’t supported here. Cut and paste it instead.');
  });

  // ---- keys ----
  function toNeighbour(id: string, by: -1 | 1) {
    const list = ops.order(model.blocks());
    const next = list[list.findIndex((x) => x.block.id === id) + by]?.block;
    if (!next) { if (by < 0) model.words?.focus('dek', true); return; }
    const caret = by < 0 ? ops.endOf(next) : ops.startOf(next);
    model.setCaret(caret ?? { id: next.id, index: -1, offset: 0 });
  }

  doc.addEventListener('keydown', (event) => {
    const target = event.target as HTMLElement;
    if (!prose.contains(target) && target !== doc.body) return;
    const mod = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();
    if (mod && !event.altKey && (key === 'z' || key === 'y')) { event.preventDefault(); if (key === 'y' || event.shiftKey) bridge.redo(); else bridge.undo(); return; }
    if (!model.canEdit() || event.isComposing || model.composing) return;
    const island = target.dataset?.island !== undefined ? target.dataset.moduleId! : null;
    if (!island) model.rescueCaret();
    // A selection over several parts is deleted from the list: a browser may do nothing when it starts on a photo.
    if (!island && (event.key === 'Delete' || event.key === 'Backspace') && !mod && !event.altKey && model.canEdit()) {
      const s = model.selection();
      if (s && !s.collapsed && (s.across || s.lines)) { event.preventDefault(); model.commit(ops.deleteRange(model.blocks(), s.from, s.to, uid)); return; }
    }
    // Select all takes the whole story, photos included, also when it starts with one.
    if (mod && !event.altKey && !event.shiftKey && key === 'a') { event.preventDefault(); prose.focus({ preventScroll: true }); doc.getSelection()!.setBaseAndExtent(prose, 0, prose, prose.childNodes.length); return; }
    if (event.altKey && event.key === 'F10') { event.preventDefault(); controls.focus(); return; }
    if (event.altKey && event.shiftKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) { event.preventDefault(); controls.move(event.key === 'ArrowUp' ? -1 : 1); return; }
    if (island) {
      if (event.key === 'Enter') {
        event.preventDefault();
        if (event.shiftKey) model.commit(ops.insertBlock(model.blocks(), { id: island, index: -1, offset: 0 }, { id: uid(), type: 'text', text: '' }, uid));
        else controls.settings(island);
      } else if (event.key === 'Delete' || event.key === 'Backspace') { event.preventDefault(); controls.remove(island); }
      // Shift and an arrow carries a photo, as dragging it would.
      else if (event.shiftKey && !mod && !event.altKey && drag.floats(drag.chosen()) && drag.arrows(event)) return;
      else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') { event.preventDefault(); toNeighbour(island, -1); }
      else if (event.key === 'ArrowDown' || event.key === 'ArrowRight') { event.preventDefault(); toNeighbour(island, 1); }
      // Nothing typed is dropped without a word.
      else if (!mod && !event.altKey && event.key.length === 1) { event.preventDefault(); model.announce('This part has no text to type into. Press Enter for its settings, or Shift+Enter for a new paragraph after it.'); }
      return;
    }
    if (mod && !event.altKey && (key === 'b' || key === 'i' || key === 'k')) { event.preventDefault(); controls.format(key === 'b' ? 'bold' : key === 'i' ? 'italic' : 'link'); return; }
    if (mod && key === 'u') { event.preventDefault(); return; }
    // Arrow keys cross into photos and other parts, and up out of the story into the summary.
    if (!mod && !event.shiftKey && !event.altKey && /^Arrow/.test(event.key)) {
      const s = model.selection();
      if (!s?.collapsed || s.from.index < 0) return;
      const module = model.moduleEl(s.from.id);
      if (!module) return;
      const units = unitsIn(module);
      const back = event.key === 'ArrowLeft' && s.from.offset === 0 && s.from.index === 0 || event.key === 'ArrowUp' && s.from.index === 0 && onEdge(units[0], -1);
      const on = event.key === 'ArrowRight' && s.from.index === units.length - 1 && s.from.offset >= model.length(s.from) || event.key === 'ArrowDown' && s.from.index === units.length - 1 && onEdge(units[units.length - 1], 1);
      if (!back && !on) return;
      const list = ops.order(model.blocks());
      const beside = list[list.findIndex((x) => x.block.id === s.from.id) + (back ? -1 : 1)]?.block;
      if (beside && ops.editable(beside) && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) return; // the browser does this
      event.preventDefault();
      toNeighbour(s.from.id, back ? -1 : 1);
    }
  });

  /** Is the caret on the first (-1) or last (1) line of an element? */
  function onEdge(unit: HTMLElement, side: -1 | 1): boolean {
    const sel = doc.getSelection();
    if (!sel?.rangeCount) return false;
    const rect = sel.getRangeAt(0).getClientRects()[0];
    if (!rect) return true;
    const box = unit.getBoundingClientRect();
    return side < 0 ? rect.top - box.top < rect.height : box.bottom - rect.bottom < rect.height;
  }

  // ---- pointing and choosing ----
  doc.addEventListener('click', (event) => {
    const target = event.target as HTMLElement;
    if (target.closest('a')) event.preventDefault(); // links and videos don't leave the editor
    const asText = target.closest<HTMLElement>('[data-edit-as-text]');
    if (asText) { controls.settings(asText.dataset.editAsText!); return; }
    const column = target.closest<HTMLElement>('[data-write-column]');
    if (column) {
      const [id, at] = column.dataset.writeColumn!.split(':');
      const blocks = JSON.parse(JSON.stringify(model.blocks())) as StoryBlock[];
      const made: StoryBlock = { id: uid(), type: 'text', text: '' };
      blocks.find((b) => b.id === id)?.content?.[Number(at)]?.push(made);
      model.commit({ blocks, caret: { id: made.id, index: 0, offset: 0 } });
      return;
    }
    if (target.closest('[data-write-below]')) {
      const last = ops.order(model.blocks()).at(-1)?.block;
      model.commit(ops.insertBlock(model.blocks(), { id: last?.id ?? '', index: -1, offset: 0 }, { id: uid(), type: 'text', text: '' }, uid));
      return;
    }
    const island = target.closest<HTMLElement>('[data-island]');
    if (island && model.canEdit()) {
      const id = island.dataset.moduleId!;
      model.setCaret({ id, index: -1, offset: 0 });
      drag.update();
      controls.update();
      // Beside the sidebar its settings open at once; under it, the Settings button goes there.
      if (window.matchMedia('(min-width: 1024px)').matches) bridge.select(id, true);
    }
  });
  doc.addEventListener('focusin', (event) => {
    if (drag.active()) return;
    const island = (event.target as HTMLElement).closest?.<HTMLElement>('[data-island]');
    if (island) { model.setLast({ id: island.dataset.moduleId!, index: -1, offset: 0 }); bridge.select(island.dataset.moduleId!); drag.update(); controls.update(); }
  });

  let pressed = false;
  let pending = 0;
  /** What the page does about a caret that has moved: once a frame, however many times it moved. */
  function follow(mayScroll: boolean) {
    pending = 0;
    if (drag.active()) return;
    // While a photo or other part has the focus, an older selection in the text says nothing about where the person is.
    const s = (doc.activeElement as HTMLElement | null)?.closest('[data-island]') ? null : model.selection();
    if (s) {
      model.setLast(s.to);
      if (!model.composing) bridge.select(s.to.id);
      if (mayScroll && !pressed && !model.composing) model.reveal();
    }
    drag.update();
    controls.update();
  }
  doc.addEventListener('selectionchange', () => {
    win.cancelAnimationFrame(pending);
    pending = win.requestAnimationFrame(() => follow(true));
  });
  // A command must not act on where the caret was a moment ago: anything that can give one (a press, a key or the focus
  // on a button, in the bar, the small bar, the handles or the side panel) takes the move in first. Nothing is scrolled
  // then, so nothing moves under the press. Plain typing still waits for the frame.
  const settle = () => { if (!pending) return; win.cancelAnimationFrame(pending); follow(false); };
  for (const type of ['pointerdown', 'click', 'keydown', 'focusin']) {
    // (The frame's own element is where its presses and keys are passed on, below: not a command.)
    document.addEventListener(type, (event) => { if (event.target !== frame.element) settle(); }, true);
    doc.addEventListener(type, (event) => {
      const key = event as KeyboardEvent;
      if (!prose.contains(event.target as Node) || type === 'keydown' && (key.altKey || key.ctrlKey || key.metaKey || key.key === 'Escape')) settle();
    }, true);
  }
  // The dashboard's floating messages watch presses and focus on their own page: tell them about the ones in here.
  const forward = (type: string) => { frame.element.dispatchEvent(new PointerEvent(type, { bubbles: true })); };
  doc.addEventListener('pointerdown', () => { pressed = true; forward('pointerdown'); }, true);
  for (const type of ['pointerup', 'pointercancel', 'contextmenu']) doc.addEventListener(type, () => { pressed = false; forward('pointerup'); }, true);
  doc.addEventListener('keydown', () => { pressed = false; frame.element.dispatchEvent(new KeyboardEvent('keydown', { bubbles: false })); }, true);
  (frame.element as HTMLIFrameElement & { focusRect?: () => DOMRect | null }).focusRect = () => model.caretRect();
}
