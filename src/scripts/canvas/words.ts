// The headline and summary, typed where they appear. They write into the same two form fields as the classic editor, so
// saving, limits and conflicts are the same. Plain text, one line each.
import { LIMITS } from '../../lib/limits';
import { oneLine } from './paste';
import type { Model } from './model';

type Which = 'title' | 'dek';
const NAMES: Record<Which, string> = { title: 'Headline', dek: 'Summary' };

export function initWords(model: Model) {
  const { doc, form, bridge } = model;
  const input = (which: Which) => form.elements.namedItem(which) as HTMLInputElement;
  const editable = bridge.editable;
  let word = 0;
  let composing = false;

  const make = (which: Which) => {
    const el = doc.createElement(which === 'title' ? 'h1' : 'p');
    if (which === 'dek') el.className = 'dek';
    el.setAttribute(which === 'title' ? 'data-title' : 'data-dek', '');
    el.dataset.placeholder = which === 'title' ? 'Headline' : 'Summary (optional)';
    el.textContent = input(which).value;
    if (!editable) return el;
    el.setAttribute('contenteditable', 'plaintext-only');
    if (el.contentEditable !== 'plaintext-only') el.setAttribute('contenteditable', 'true');
    el.spellcheck = true;
    // The headline keeps its heading; the name says what can be done with it.
    if (which === 'title') el.setAttribute('aria-description', 'Headline, type to change it');
    else { el.setAttribute('role', 'textbox'); el.setAttribute('aria-label', NAMES.dek); }

    const write = () => {
      const value = oneLine(el.textContent ?? '');
      if (value === input(which).value) return;
      bridge.rememberField(which, `canvas:${which}:${word}`);
      input(which).value = value;
      input(which).dispatchEvent(new Event('input', { bubbles: true }));
      if (value.length > LIMITS[which]) model.announce(`The ${NAMES[which].toLowerCase()} is longer than ${LIMITS[which]} characters and can’t be saved until it is shorter.`);
    };
    const room = (add: string) => {
      const selected = doc.getSelection()?.toString().length ?? 0;
      if ((el.textContent ?? '').length - selected + add.length <= LIMITS[which]) return true;
      model.announce(`The ${NAMES[which].toLowerCase()} can be ${LIMITS[which]} characters at most. Nothing was added.`);
      return false;
    };
    el.addEventListener('beforeinput', (event) => {
      const type = event.inputType;
      if (type.startsWith('history')) { event.preventDefault(); if (type === 'historyUndo') bridge.undo(); else bridge.redo(); return; }
      if (type === 'insertParagraph' || type === 'insertLineBreak') { event.preventDefault(); if (which === 'title') api.focus('dek'); else model.goTo('body'); return; }
      if (type.startsWith('format') || type === 'insertFromDrop' || type === 'deleteByDrag') { event.preventDefault(); return; }
      if (type === 'insertFromPaste') { event.preventDefault(); return; }
      if (type === 'insertText' && !composing && !room(event.data ?? '')) event.preventDefault();
    });
    el.addEventListener('paste', (event) => {
      event.preventDefault();
      const text = oneLine(event.clipboardData?.getData('text/plain') ?? '');
      const sel = doc.getSelection();
      if (!text || !sel?.rangeCount || !room(text)) return;
      const range = sel.getRangeAt(0);
      range.deleteContents();
      const node = doc.createTextNode(text);
      range.insertNode(node);
      sel.setBaseAndExtent(node, text.length, node, text.length);
      el.normalize();
      word++;
      write();
    });
    el.addEventListener('drop', (event) => event.preventDefault());
    el.addEventListener('compositionstart', () => { composing = true; });
    el.addEventListener('compositionend', () => { composing = false; write(); });
    el.addEventListener('input', (event) => { if ((event as InputEvent).data === ' ') word++; write(); });
    el.addEventListener('keydown', (event) => {
      const mod = event.ctrlKey || event.metaKey;
      const key = event.key.toLowerCase();
      if (mod && !event.altKey && (key === 'z' || key === 'y')) { event.preventDefault(); if (key === 'y' || event.shiftKey) bridge.redo(); else bridge.undo(); return; }
      if (mod && (key === 'b' || key === 'i' || key === 'u')) { event.preventDefault(); return; }
      if (event.isComposing) return;
      if (event.key === 'Enter' || event.key === 'ArrowDown') { event.preventDefault(); if (which === 'title') api.focus('dek'); else model.goTo('body'); }
      else if (event.key === 'ArrowUp' && which === 'dek') { event.preventDefault(); api.focus('title', true); }
    });
    el.addEventListener('focus', () => model.setLast(null));
    return el;
  };

  const elements = { title: make('title'), dek: make('dek') };
  const api = {
    sync() {
      for (const which of ['title', 'dek'] as const) {
        const el = elements[which];
        if (composing || el.textContent === input(which).value) continue;
        const focused = doc.activeElement === el;
        el.textContent = input(which).value;
        if (focused) api.focus(which, true);
      }
    },
    /** Put in place of the render's own headline and summary. A summary the page leaves out when empty is still offered. */
    mount(article: HTMLElement) {
      const heading = article.querySelector('.article-heading');
      if (!heading) return;
      const title = heading.querySelector(':scope > h1'), dek = heading.querySelector(':scope > p.dek');
      if (title) { elements.title.className = title.className; title.replaceWith(elements.title); }
      if (dek) dek.replaceWith(elements.dek);
      else if (editable) elements.title.after(elements.dek);
    },
    /** Remembers where the caret is in these two while the header around them is replaced. */
    hold(): () => void {
      const el = [elements.title, elements.dek].find((e) => e === doc.activeElement);
      if (!el) return () => {};
      // Counted in characters: the selection may be given as a position among the element's children.
      const sel = doc.getSelection()!;
      let offset = (el.textContent ?? '').length;
      if (sel.focusNode && el.contains(sel.focusNode)) {
        const range = doc.createRange();
        range.selectNodeContents(el);
        range.setEnd(sel.focusNode, sel.focusOffset);
        offset = range.toString().length;
      }
      return () => {
        el.focus({ preventScroll: true });
        el.normalize();
        const text = el.firstChild;
        if (text?.nodeType === 3) sel.collapse(text, Math.min(offset, text.textContent!.length));
      };
    },
    focus(which: Which, end = false) {
      const el = elements[which];
      if (!el.isConnected) return;
      model.frame.element.focus({ preventScroll: true });
      el.focus();
      const sel = doc.getSelection()!;
      sel.selectAllChildren(el);
      if (end) sel.collapseToEnd(); else sel.collapseToStart();
    },
  };
  return api;
}
