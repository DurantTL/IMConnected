// The caret and the selection, as places in the module list. A place counts the characters that are stored: spaces and
// breaks the page drops (and so the module does not hold) are not counted.
import { kept } from '../../../lib/canvas-markdown';
import { type Caret } from '../../../lib/canvas-ops';
import type { BuilderBridge } from '../../editor-bus';
import type { Frame } from '../frame';
import { offsetIn, pointIn, read, unitsIn, UNIT } from '../view';
import type { Drawing } from './draw';
import type { State } from './state';

/** `across`: more than one line of the story. `lines`: the page's own selection runs over more than one line, so the browser must not edit it. */
export interface Selection { from: Caret; to: Caret; collapsed: boolean; across: boolean; lines: boolean }

interface Deps { host: HTMLElement; frame: Frame; bridge: BuilderBridge; state: State; drawing: Drawing }

/** Paragraphs and quotes drop some spaces and breaks when stored; headings and list items hold what is there. */
const rich = (unit: Element) => unit.tagName === 'P';
/** Is there anything in the unit that might be dropped? Cheap, so long lines are not read for nothing. */
const mayDrop = (unit: Element) => { const text = unit.textContent ?? ''; return /^[ \t]|[ \t]$/.test(text) || !!unit.querySelector('br:not([data-filler]), [data-soft]'); };

function stored(unit: Element, shown: number): number {
  if (!rich(unit) || !mayDrop(unit)) return shown;
  const keep = kept(read(unit));
  let n = 0;
  for (let i = 0; i < shown && i < keep.length; i++) if (keep[i]) n++;
  return n;
}
function onPage(unit: Element, offset: number): number {
  if (!rich(unit) || !mayDrop(unit)) return offset;
  const keep = kept(read(unit));
  let n = 0;
  for (let i = 0; i < keep.length; i++) {
    if (!keep[i]) continue;
    if (n === offset) return i;
    n++;
  }
  // Past the last stored character: where the writing goes on.
  return keep.length;
}

export function createCaret({ host, frame, bridge, state, drawing }: Deps) {
  const { doc } = frame;
  const { prose, moduleEl } = drawing;
  let last: Caret | null = null;

  function caretAt(node: Node, offset: number): Caret | null {
    const el = node.nodeType === 1 ? node as Element : node.parentElement;
    const unit = el?.closest<HTMLElement>(UNIT);
    const module = unit?.closest<HTMLElement>('[data-module-id]');
    if (!unit || !module || !prose.contains(module)) return null;
    return { id: module.dataset.moduleId!, index: unitsIn(module).indexOf(unit), offset: stored(unit, offsetIn(unit, node, offset)) };
  }
  const unitAt = (caret: Caret) => { const module = moduleEl(caret.id); return module && module.dataset.island === undefined ? unitsIn(module)[Math.max(0, caret.index)] : undefined; };
  /** How many stored characters the unit at a place holds. */
  const length = (caret: Caret) => { const unit = unitAt(caret); return unit ? stored(unit, offsetIn(unit, unit, unit.childNodes.length)) : 0; };

  /** The selection as positions in the module list, or null when it isn't in the story. */
  function selection(): Selection | null {
    const sel = doc.getSelection();
    if (!sel || !sel.rangeCount || !prose.contains(sel.anchorNode) || !prose.contains(sel.focusNode)) return null;
    const range = sel.getRangeAt(0);
    let from = caretAt(range.startContainer, range.startOffset), to = range.collapsed ? from : caretAt(range.endContainer, range.endOffset);
    if (!from || !to) {
      // An end outside the words (select all, or beside a photo): take the parts the selection touches.
      const touched = [...prose.querySelectorAll<HTMLElement>('[data-module-id]')].filter((el) => range.intersectsNode(el));
      if (!touched.length) return null;
      const edge = (el: HTMLElement, end: boolean): Caret => {
        const units = el.dataset.island === undefined ? unitsIn(el) : [];
        if (!units.length) return { id: el.dataset.moduleId!, index: -1, offset: 0 };
        const index = end ? units.length - 1 : 0;
        const caret = { id: el.dataset.moduleId!, index, offset: 0 };
        return end ? { ...caret, offset: length(caret) } : caret;
      };
      from ??= edge(touched[0], false);
      to ??= edge(touched[touched.length - 1], true);
    }
    const unitOf = (node: Node) => (node.nodeType === 1 ? node as Element : node.parentElement)?.closest(UNIT) ?? null;
    const lines = !range.collapsed && (!unitOf(range.startContainer) || unitOf(range.startContainer) !== unitOf(range.endContainer));
    // A triple click ends at the start of the next line: it means the end of this one. A selection that starts inside a
    // line and ends there has taken the line break too.
    if (!range.collapsed && from.offset === 0 && to.offset === 0 && to.index >= 0 && (to.id !== from.id || to.index !== from.index)) {
      const all = [...prose.querySelectorAll<HTMLElement>(UNIT)];
      const module = moduleEl(to.id);
      const previous = module && all[all.indexOf(unitsIn(module)[to.index]) - 1];
      const owner = previous?.closest<HTMLElement>('[data-module-id]');
      if (previous && owner) {
        const caret = { id: owner.dataset.moduleId!, index: unitsIn(owner).indexOf(previous), offset: 0 };
        to = { ...caret, offset: length(caret) };
      }
    }
    return { from, to, collapsed: range.collapsed, across: from.id !== to.id || from.index !== to.index || from.index < 0, lines };
  }

  function point(caret: Caret): { node: Node; offset: number } | null {
    const unit = unitAt(caret);
    return unit ? pointIn(unit, onPage(unit, caret.offset)) : null;
  }
  function mark() {
    for (const el of prose.querySelectorAll('[data-current]')) el.removeAttribute('data-current');
    if (!last || !state.canEdit()) return;
    const module = moduleEl(last.id);
    if (!module) return;
    (module.dataset.island !== undefined ? module : unitsIn(module)[Math.max(0, last.index)])?.setAttribute('data-current', '');
  }
  function set(caret: Caret | null, end?: Caret) {
    if (!caret) return;
    const module = moduleEl(caret.id);
    if (!module) return;
    last = { ...caret };
    if (module.dataset.island !== undefined) { module.focus(); bridge.select(caret.id); mark(); return; }
    const a = point(caret), b = end ? point(end) : a;
    if (!a || !b) return;
    frame.element.focus({ preventScroll: true });
    prose.focus({ preventScroll: true });
    doc.getSelection()!.setBaseAndExtent(a.node, a.offset, b.node, b.offset);
    bridge.select(caret.id);
    mark();
    reveal();
  }

  /** Where the caret is on the dashboard page, for keeping it clear of the bars and messages. */
  function rect(): DOMRect | null {
    const sel = doc.getSelection();
    let box: DOMRect | undefined;
    const active = doc.activeElement as HTMLElement | null;
    if (active?.dataset.island !== undefined) box = (active.firstElementChild ?? active).getBoundingClientRect();
    else if (sel?.rangeCount) {
      box = sel.getRangeAt(0).getClientRects()[0];
      if (!box) box = (sel.anchorNode?.nodeType === 1 ? sel.anchorNode as Element : sel.anchorNode?.parentElement)?.getBoundingClientRect();
    }
    if (!box) return null;
    const at = frame.element.getBoundingClientRect();
    return new DOMRect(at.left + box.left, at.top + box.top, box.width, box.height);
  }
  function reveal() {
    const box = rect();
    if (!box) return;
    const bar = host.querySelector('[data-canvas-bar]')?.getBoundingClientRect();
    // The part of the window that can be seen: less of it while the on-screen keyboard is up.
    const view = window.visualViewport;
    let bottom = view ? Math.min(window.innerHeight, view.offsetTop + view.height) : window.innerHeight;
    for (const el of document.querySelectorAll('#ed-dock > :not([hidden]), .studio-mobile-actions')) {
      const over = el.getBoundingClientRect();
      if (over.height && over.top > window.innerHeight / 3 && over.right > box.left && over.left < box.right + 1) bottom = Math.min(bottom, over.top);
    }
    const top = Math.max(0, bar?.bottom ?? 0);
    if (box.top < top + 8) window.scrollBy({ top: box.top - top - 24, behavior: 'instant' });
    else if (box.bottom > bottom - 8 && box.height < bottom - top) window.scrollBy({ top: box.bottom - bottom + 24, behavior: 'instant' });
  }

  /**
   * A bare caret between the parts (the browser can leave one there) takes no typing: it goes back to where the person
   * was writing, so no key is lost without a word.
   */
  function rescue() {
    const sel = doc.getSelection();
    if (!sel?.rangeCount || !sel.isCollapsed || doc.activeElement !== prose || !state.canEdit()) return;
    const node = sel.anchorNode!.nodeType === 1 ? sel.anchorNode as Element : sel.anchorNode!.parentElement!;
    if (node.closest(UNIT)) return;
    if (last && unitAt(last)) { set({ ...last, offset: Math.min(last.offset, length(last)) }); return; }
    // Where they were writing is gone: the nearest line after the caret, or the last one before it.
    const at = doc.createRange();
    at.setStart(sel.anchorNode!, sel.anchorOffset);
    const units = [...prose.querySelectorAll<HTMLElement>(UNIT)];
    const next = units.find((unit) => at.comparePoint(unit, 0) >= 0);
    const unit = next ?? units[units.length - 1];
    const module = unit?.closest<HTMLElement>('[data-module-id]');
    if (!module) return;
    const caret = { id: module.dataset.moduleId!, index: unitsIn(module).indexOf(unit), offset: 0 };
    set(next ? caret : { ...caret, offset: length(caret) });
  }

  return {
    rescue, caretAt, selection, set, mark, rect, reveal, length, unitAt,
    last: () => last,
    setLast(caret: Caret | null) { last = caret; mark(); },
  };
}
export type CaretKeeper = ReturnType<typeof createCaret>;
