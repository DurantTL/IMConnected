// The canvas's controls (issue #221): the bar above the page, the small tool bar beside selected words, the + button and
// handle beside the part pointed at, and the menu + and / open. With a mouse and room, the formats live in the small bar
// (Alt+F10 calls it up at the caret) and the top bar holds Add, Undo, Redo and the chosen part's actions. On a phone the
// top bar holds everything, in one row, the formats first while words are being written.
import * as ops from '../../lib/canvas-ops';
import { linkHref } from '../../lib/canvas-markdown';
import { findStoryBlockLocation, type StoryBlock } from '../../lib/story-blocks';
import { revealEditorTarget } from '../editor-groups';
import type { Drag } from './drag';
import type { Photos } from './photos';
import type { Model, Selection } from './model';
import { unitsIn } from './view';
import { NAMES, nameOf } from './words-for-parts';

type Command = 'add' | 'up' | 'down' | 'settings' | 'remove' | 'drag' | 'columns' | 'photos' | 'left' | 'middle' | 'right' | 'smaller' | 'larger' | 'bold' | 'italic' | 'link' | 'heading' | 'quote' | 'text' | 'undo' | 'redo';
const FORMAT_COMMANDS = ['bold', 'italic', 'link', 'heading', 'quote', 'text'];
const PART_COMMANDS = ['drag', 'up', 'down', 'settings', 'remove'];
const PHOTO_COMMANDS = ['left', 'middle', 'right', 'smaller', 'larger'];
const FORMATS: [Command, string, string][] = [['bold', 'B', 'Bold'], ['italic', 'I', 'Italic'], ['link', 'Link', 'Link'], ['heading', 'Heading', 'Heading'], ['quote', 'Quote', 'Quote'], ['text', 'Text', 'Plain text']];

export function initControls(model: Model, drag: Drag, photos: Photos) {
  const { doc, win, host, prose, bridge, frame } = model;
  const uid = () => bridge.uid();
  const bar = host.querySelector<HTMLElement>('[data-canvas-bar]')!;
  const menu = host.querySelector<HTMLElement>('[data-canvas-menu]')!;
  const blockOf = (id: string) => ops.order(model.blocks()).find((x) => x.block.id === id)?.block;
  /** The words last selected: a button press must not lose them. */
  let kept: Selection | null = null;
  const selection = () => model.selection() ?? kept;
  const current = () => model.lastCaret();

  // ---- what the buttons do ----
  function format(mark: ops.Mark) {
    const s = selection();
    if (!s || !model.canEdit()) return;
    if (s.collapsed) { model.announce('Select some words first.'); return; }
    let href: string | null = null;
    if (mark === 'link') {
      const old = ops.linkAt(model.blocks(), s.from, s.to);
      let typed = window.prompt('Link address (https://… or mailto:…). Leave it empty to remove the link.', old ?? 'https://');
      // "www." alone isn't an address a link can hold: offer it with https:// in front.
      if (typed && /^\s*www\./i.test(typed)) typed = window.prompt('A link starts with https://. Is this the address?', `https://${typed.trim()}`);
      if (typed === null) { model.setCaret(s.from, s.to); return; }
      if (typed.trim()) {
        href = linkHref(typed);
        if (!href) { model.announce('Links can start with https://, http:// or mailto: only. Nothing was changed.'); model.setCaret(s.from, s.to); return; }
      } else if (!old) { model.setCaret(s.from, s.to); return; }
    }
    const edit = ops.format(model.blocks(), s.from, s.to, mark, href);
    if (model.commit({ ...edit, caret: s.from })) model.setCaret(s.from, s.to);
  }
  function convert(target: 'text' | 'heading' | 'quote') {
    const s = selection();
    if (!s || !model.canEdit() || s.from.index < 0) return;
    const edit = ops.convert(model.blocks(), s.from, s.to, target, uid);
    if (model.commit(edit) && !edit.message) model.announce(target === 'text' ? 'Now plain text.' : target === 'heading' ? 'Now a heading.' : 'Now a quote.');
  }
  function move(by: -1 | 1) {
    const caret = current();
    if (!caret || !model.canEdit()) return;
    // A photo goes a line or a paragraph at a time, as it does when dragged.
    if (drag.chosen() && caret.index < 0) { drag.step(by); return; }
    const edit = ops.move(model.blocks(), caret, by, uid);
    if (!edit) { model.announce(by < 0 ? 'Already at the top.' : 'Already at the bottom.'); return; }
    model.commit({ ...edit, message: edit.message ?? (by < 0 ? 'Moved up.' : 'Moved down.') });
  }
  function remove(id: string) {
    const block = blockOf(id);
    if (!block || !model.canEdit()) return;
    const name = nameOf(block).toLowerCase();
    const words = ops.editable(block) && ops.unitsOf(block).every((u) => !u.cells.length);
    if (!words && !window.confirm(`Delete this ${name}? You can undo this change.`)) return;
    model.commit({ ...ops.remove(model.blocks(), id, uid)!, message: `${nameOf(block)} removed. Undo to bring it back.` });
  }
  /** Removes the part the caret is in: one paragraph of several, otherwise the whole module. */
  function removeCurrent() {
    const caret = current();
    const block = caret && blockOf(caret.id);
    if (!caret || !block || !model.canEdit()) return;
    const units = caret.index >= 0 && ops.editable(block) ? ops.unitsOf(block) : [];
    if (units.length > 1) {
      const end = units[caret.index].cells.length;
      const from = caret.index > 0 ? { id: caret.id, index: caret.index - 1, offset: units[caret.index - 1].cells.length } : { id: caret.id, index: 0, offset: 0 };
      const to = caret.index > 0 ? { id: caret.id, index: caret.index, offset: end } : { id: caret.id, index: 1, offset: 0 };
      model.commit({ ...ops.deleteRange(model.blocks(), from, to, uid)!, message: 'Removed. Undo to bring it back.' });
    } else remove(caret.id);
  }
  function settings(id: string) {
    // A Markdown story has no parts to set yet: its text is edited in the classic editor.
    if (!bridge.state().modular) { document.querySelector<HTMLButtonElement>('[data-canvas-toggle]')?.click(); document.getElementById('f-body')?.focus(); return; }
    bridge.select(id, true);
    const first = document.querySelector<HTMLElement>('#module-fields :is(textarea, input, select, button)');
    if (first) { revealEditorTarget(first); first.focus(); first.scrollIntoView({ block: 'center' }); }
  }

  // ---- the menu of things to add ----
  let menuFor: ops.Caret | null = null;
  let fromSlash = false;
  let menuOpener: HTMLElement | null = null;
  const library = () => [...document.querySelectorAll<HTMLButtonElement>('button[data-library-item]')].map((b) => ({ type: b.dataset.addModule as StoryBlock['type'], label: NAMES[b.dataset.addModule as StoryBlock['type']] }));
  const items = () => [...menu.querySelectorAll<HTMLButtonElement>('button')];
  function show(at: DOMRect | null) {
    menu.hidden = false;
    const narrow = window.innerWidth < 640;
    menu.classList.toggle('cv-menu-sheet', narrow);
    if (!narrow && at) {
      const base = host.getBoundingClientRect();
      const height = menu.offsetHeight;
      const below = at.bottom + height + 8 <= window.innerHeight || at.top < height + 8;
      menu.style.top = `${(below ? at.bottom + 4 : at.top - height - 4) - base.top}px`;
      menu.style.left = `${Math.max(0, Math.min(at.left - base.left, base.width - menu.offsetWidth - 4))}px`;
    } else { menu.style.top = ''; menu.style.left = ''; }
    items()[0]?.focus({ preventScroll: narrow });
    if (!narrow) items()[0]?.scrollIntoView({ block: 'nearest' });
  }
  function closeMenu(back: boolean) {
    if (menu.hidden) return;
    menu.hidden = true;
    bar.querySelector('[data-command="add"]')?.setAttribute('aria-expanded', 'false');
    if (!back) return;
    // Giving up on "/" keeps the slash that was typed.
    if (fromSlash && menuFor) model.commit(ops.insertCells(model.blocks(), menuFor, ops.toCells('/')));
    else if (menuOpener?.isConnected && !menuOpener.closest('[data-canvas-page]')) menuOpener.focus();
    else if (menuFor) model.setCaret(menuFor);
  }
  function openInsert(caret: ops.Caret | null, slash: boolean, at?: DOMRect | null) {
    if (!model.canEdit()) return;
    menuFor = caret; fromSlash = slash;
    menuOpener = slash ? null : document.activeElement as HTMLElement | null;
    const photos = bridge.photos.some((p) => p.src);
    menu.replaceChildren(...library().map(({ type, label }) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.setAttribute('role', 'menuitem');
      button.tabIndex = -1;
      button.textContent = label;
      if (['image', 'gallery', 'flyer'].includes(type) && !photos) { button.disabled = true; button.textContent = `${label} (add a photo first)`; }
      button.addEventListener('click', () => add(type));
      return button;
    }));
    bar.querySelector('[data-command="add"]')?.setAttribute('aria-expanded', 'true');
    show(at ?? model.caretRect());
  }
  function add(type: StoryBlock['type']) {
    closeMenu(false);
    const made = bridge.make(type);
    if (!made) return;
    const last = ops.order(model.blocks()).at(-1)?.block;
    const caret = menuFor ?? (last ? { id: last.id, index: -1, offset: 0 } : { id: '', index: -1, offset: 0 });
    const at = caret.index < 0 && caret.id ? { ...caret, index: (ops.endOf(blockOf(caret.id)!)?.index ?? -1) } : caret;
    const edit = ops.insertBlock(model.blocks(), at, made, uid);
    if (!model.commit({ ...edit, message: `${NAMES[type]} added.` })) return;
    if (!ops.editable(made) && type !== 'section') { bridge.select(made.id, true); if (!window.matchMedia('(min-width: 1024px)').matches) settings(made.id); }
  }
  menu.addEventListener('keydown', (event) => {
    const list = items().filter((b) => !b.disabled);
    const at = list.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === 'Escape' || event.key === 'Tab') { event.preventDefault(); closeMenu(true); return; }
    // Carrying on typing after "/" means the words were wanted, not the menu: nothing typed is lost.
    if (event.key.length === 1 && !event.ctrlKey && !event.metaKey) {
      event.preventDefault();
      if (!fromSlash) return;
      closeMenu(true);
      const at = current();
      if (at) model.commit(ops.insertCells(model.blocks(), at, ops.toCells(event.key)));
      return;
    }
    const to = event.key === 'ArrowDown' || event.key === 'ArrowRight' ? at + 1 : event.key === 'ArrowUp' || event.key === 'ArrowLeft' ? at - 1 : event.key === 'Home' ? 0 : event.key === 'End' ? -1 : null;
    if (to === null) return;
    event.preventDefault();
    list[(to + list.length) % list.length]?.focus();
  });
  const outside = (event: Event) => { if (!menu.hidden && !menu.contains(event.target as Node) && !(event.target as Element).closest?.('[data-command="add"]')) closeMenu(false); };
  document.addEventListener('pointerdown', outside);
  doc.addEventListener('pointerdown', outside);
  // And when the keyboard has gone somewhere else: an open menu is never left lying over the page.
  document.addEventListener('focusin', outside);
  doc.addEventListener('focusin', outside);

  /** The section the chosen part sits in: two columns are moved as one. */
  const columnsOf = () => { const caret = current(); return caret ? findStoryBlockLocation(model.blocks(), caret.id)?.section : undefined; };
  /** What a drag from a handle carries: a paragraph of its module, or the whole part. */
  const carried = (caret: ops.Caret) => ({ id: caret.id, unit: blockOf(caret.id)?.type === 'text' ? caret.index : -1 });

  function run(command: Command, from?: HTMLElement) {
    if (command === 'photos') { photos.show(); return; }
    if (command === 'drag' || command === 'columns') { model.announce('Drag this onto the page, or press the up and down arrow keys.'); return; }
    if (command === 'left' || command === 'middle' || command === 'right') { drag.setSide(command); from?.focus(); return; }
    if (command === 'smaller' || command === 'larger') { drag.resize(command === 'smaller' ? -1 : 1); from?.focus(); return; }
    if (command === 'undo') { bridge.undo(); return; }
    if (command === 'redo') { bridge.redo(); return; }
    summoned = false;
    if (command === 'add') { if (!menu.hidden) closeMenu(true); else openInsert(current(), false, from?.getBoundingClientRect()); return; }
    if (command === 'up' || command === 'down') {
      const photo = !!drag.chosen() && current()?.index === -1;
      move(command === 'up' ? -1 : 1);
      if (photo) from?.focus();
      return;
    }
    if (command === 'remove') { removeCurrent(); return; }
    if (command === 'settings') { const caret = current(); if (caret) settings(caret.id); else model.announce('Choose a part of the story first.'); return; }
    if (command === 'bold' || command === 'italic' || command === 'link') format(command);
    else convert(command);
  }

  // ---- tool bars: one button has the Tab stop, arrows move between them ----
  function toolbar(el: HTMLElement) {
    const buttons = () => [...el.querySelectorAll<HTMLButtonElement>('button')].filter((b) => !b.hidden);
    const stop = (to: HTMLButtonElement) => { for (const b of buttons()) b.tabIndex = b === to ? 0 : -1; };
    el.addEventListener('keydown', (event) => {
      const list = buttons();
      const at = list.indexOf(el.ownerDocument.activeElement as HTMLButtonElement);
      if (event.key === 'Escape') { event.preventDefault(); summoned = false; const caret = current(); if (caret) model.setCaret(kept?.from ?? caret, kept?.to); update(); return; }
      // Alt+F10 again: from the small bar to the one above the page.
      if (event.altKey && event.key === 'F10' && el !== bar) { event.preventDefault(); buttons().length && focusBar(); return; }
      const to = event.key === 'ArrowRight' ? at + 1 : event.key === 'ArrowLeft' ? at - 1 : event.key === 'Home' ? 0 : event.key === 'End' ? -1 : null;
      if (to === null || at < 0) return;
      event.preventDefault();
      const next = list[(to + list.length) % list.length];
      stop(next); next.focus();
    });
    el.addEventListener('focusin', (event) => stop(event.target as HTMLButtonElement));
    // Pressing a button must leave the words selected.
    el.addEventListener('pointerdown', (event) => event.preventDefault());
    if (buttons()[0]) stop(buttons()[0]);
  }
  for (const button of bar.querySelectorAll<HTMLButtonElement>('button[data-command]')) button.addEventListener('click', () => run(button.dataset.command as Command, button));
  toolbar(bar);
  // The bar's handles: dragged onto the page, or moved step by step with the arrow keys.
  for (const name of ['drag', 'columns'] as const) {
    const button = bar.querySelector<HTMLButtonElement>(`[data-command="${name}"]`)!;
    const what = () => { const caret = current(); if (!caret) return null; const section = columnsOf(); return name === 'columns' ? section && { id: section.id, unit: -1 } : carried(caret); };
    button.addEventListener('pointerdown', (event) => { const job = what(); if (job) drag.begin(event, { kind: 'move', ...job }, { handle: true, source: button }); });
    button.addEventListener('keydown', (event) => {
      const caret = current();
      if (!caret) return;
      if (name === 'columns') {
        const section = columnsOf();
        if (!section || event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
        event.preventDefault();
        drag.step(event.key === 'ArrowUp' ? -1 : 1, { id: section.id, index: -1, offset: 0 });
        model.setLast(caret);
      } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') drag.arrows(event);
      else return;
      button.focus({ preventScroll: true });
    });
  }

  // The dark bar beside selected words, for a mouse.
  const pop = doc.createElement('div');
  pop.className = 'cv-pop';
  pop.setAttribute('role', 'toolbar');
  pop.setAttribute('aria-label', 'Selected words');
  pop.hidden = true;
  for (const [command, text, name] of FORMATS) {
    const button = doc.createElement('button');
    button.type = 'button';
    button.textContent = text;
    button.setAttribute('aria-label', name);
    button.dataset.command = command;
    button.addEventListener('click', () => run(command));
    pop.append(button);
  }
  doc.querySelector('main')!.append(pop);
  toolbar(pop);

  // The + button and the handle beside a part, where the margin has room.
  const gutter = doc.createElement('div');
  gutter.className = 'cv-gutter';
  gutter.hidden = true;
  const small = (text: string, name: string) => { const b = doc.createElement('button'); b.type = 'button'; b.tabIndex = -1; b.textContent = text; b.setAttribute('aria-label', name); b.title = name; gutter.append(b); return b; };
  const plus = small('+', 'Add below this part');
  const handle = small('⠿', 'Drag to move this part, or press to change it');
  const both = small('▦', 'Drag to move both columns');
  handle.className = both.className = 'cv-grip';
  const sectionBeside = () => (beside ? findStoryBlockLocation(model.blocks(), beside.id)?.section : undefined);
  both.addEventListener('pointerdown', (event) => { event.preventDefault(); const section = sectionBeside(); if (section) drag.begin(event, { kind: 'move', id: section.id, unit: -1 }, { handle: true, source: both }); });
  handle.addEventListener('pointerdown', (event) => { if (beside) drag.begin(event, { kind: 'move', ...carried(beside) }, { handle: true, source: handle }); });
  doc.querySelector('main')!.append(gutter);
  let beside: ops.Caret | null = null;
  const fine = window.matchMedia('(pointer: fine)');
  const rectOf = (el: Element) => { const r = el.getBoundingClientRect(), f = frame.element.getBoundingClientRect(); return new DOMRect(f.left + r.left, f.top + r.top, r.width, r.height); };
  function place(target: Element | null) {
    if (!model.canEdit() || !fine.matches) { gutter.hidden = true; return; }
    const unit = target?.closest<HTMLElement>('[data-unit], [data-island]');
    const module = unit?.closest<HTMLElement>('[data-module-id]');
    if (!unit || !module || !prose.contains(module)) return;
    const box = (unit.dataset.island !== undefined ? unit.firstElementChild ?? unit : unit).getBoundingClientRect();
    const column = prose.getBoundingClientRect();
    if (column.left < 100 || box.left - column.left > 40) { gutter.hidden = true; return; }
    beside = { id: module.dataset.moduleId!, index: unit.dataset.island !== undefined ? -1 : unitsIn(module).indexOf(unit), offset: 0 };
    gutter.hidden = false;
    both.hidden = !sectionBeside();
    gutter.style.left = `${column.left - (both.hidden ? 98 : 144)}px`;
    gutter.style.top = `${box.top + win.scrollY - 6}px`;
  }
  doc.addEventListener('pointermove', (event) => { if (!gutter.contains(event.target as Node) && !drag.active()) place(event.target as Element); });
  const choose = () => {
    if (!beside) return null;
    const block = blockOf(beside.id);
    const units = block && beside.index >= 0 ? ops.unitsOf(block) : [];
    return { ...beside, offset: units[beside.index]?.cells.length ?? 0 };
  };
  plus.addEventListener('pointerdown', (e) => e.preventDefault());
  plus.addEventListener('click', () => { const caret = choose(); if (caret) { model.setLast(caret); openInsert(caret, false, rectOf(plus)); } });
  handle.addEventListener('pointerdown', (e) => e.preventDefault());
  // Pressed without dragging, the handle selects its part and goes to the move buttons.
  handle.addEventListener('click', () => { const caret = choose(); if (!caret) return; model.setCaret(caret); update(); focusBar(commandButton('up')); });

  const commandButton = (name: Command) => bar.querySelector<HTMLButtonElement>(`[data-command="${name}"]`);
  const PRESSED: [Command, ops.Mark][] = [['bold', 'bold'], ['italic', 'italic'], ['link', 'link']];
  const formats = FORMAT_COMMANDS.map((name) => commandButton(name as Command)!);
  /** True where there is no small bar beside the words, so the top one holds the formats. */
  const compact = () => !fine.matches || win.innerWidth < 560;
  /** Alt+F10 called the small bar up at a caret with nothing selected. */
  let summoned = false;
  prose.addEventListener('beforeinput', () => { if (summoned) { summoned = false; update(); } });
  doc.addEventListener('pointerdown', (event) => { if (summoned && !pop.contains(event.target as Node)) { summoned = false; update(); } });

  /** The top bar shows what applies now; one of its shown buttons has the Tab stop. */
  function arrange() {
    const small = compact(), caret = current();
    const writing = !!caret && caret.index >= 0;
    bar.dataset.compact = String(small);
    for (const button of formats) button.hidden = !small;
    for (const name of PART_COMMANDS) commandButton(name as Command)!.hidden = !caret;
    const photo = caret?.index === -1 ? drag.chosen() : null;
    for (const name of PHOTO_COMMANDS) commandButton(name as Command)!.hidden = !drag.floats(photo);
    commandButton('columns')!.hidden = !columnsOf();
    if (photo && drag.floats(photo)) {
      const side = photo.placement === 'left' ? 'left' : photo.placement === 'right' ? 'right' : 'middle';
      for (const name of ['left', 'middle', 'right'] as const) commandButton(name)!.setAttribute('aria-pressed', String(name === side));
    }
    // Buttons never move while one of them has the focus or is being pressed.
    if (!bar.contains(document.activeElement)) {
      const first = small && writing;
      if (first && bar.firstElementChild !== formats[0]) { bar.prepend(...formats); bar.scrollLeft = 0; }
      else if (!first && bar.lastElementChild !== formats[formats.length - 1]) bar.append(...formats);
    }
    const shown = [...bar.querySelectorAll<HTMLButtonElement>('button')].filter((b) => !b.hidden);
    const stop = shown.find((b) => b === document.activeElement) ?? shown.find((b) => b.tabIndex === 0) ?? shown[0];
    for (const button of bar.querySelectorAll<HTMLButtonElement>('button')) button.tabIndex = button === stop ? 0 : -1;
  }
  function update() {
    const s = model.selection();
    if (s) kept = s;
    const editableNow = model.canEdit();
    bar.hidden = !editableNow;
    photos.offer();
    const caret = current();
    arrange();
    for (const button of bar.querySelectorAll<HTMLButtonElement>('button[data-command]')) {
      const command = button.dataset.command as Command;
      // Disabled ones stay reachable by the keyboard and say so.
      const off = command === 'undo' || command === 'redo' || command === 'add' || command === 'photos' ? false
        : command === 'bold' || command === 'italic' || command === 'link' ? !kept || kept.collapsed
          : !caret || (command === 'heading' || command === 'quote' || command === 'text') && caret.index < 0;
      button.setAttribute('aria-disabled', String(off));
    }
    for (const [command, mark] of PRESSED) {
      const on = !!kept && !kept.collapsed && ops.hasMark(model.blocks(), kept.from, kept.to, mark);
      commandButton(command)?.setAttribute('aria-pressed', String(on));
      pop.querySelector(`[data-command="${command}"]`)?.setAttribute('aria-pressed', String(on));
    }
    // Beside the words, only with a mouse and a column with room: a phone has its own menu there, and the bar above.
    const wanted = !!s && !s.across && s.from.index >= 0 && (!s.collapsed || summoned) && editableNow && !compact();
    const range = wanted ? doc.getSelection()!.getRangeAt(0) : null;
    let box = range?.getBoundingClientRect() ?? null;
    if (box && !box.height) box = (range!.startContainer.nodeType === 1 ? range!.startContainer as Element : range!.startContainer.parentElement!).getBoundingClientRect();
    pop.hidden = !box;
    if (!box) return;
    const type = blockOf(s!.from.id)?.type;
    for (const button of pop.querySelectorAll<HTMLButtonElement>('button')) button.hidden = (s!.collapsed || type === 'heading' || type === 'list') && ['bold', 'italic', 'link'].includes(button.dataset.command!);
    const width = pop.offsetWidth, height = pop.offsetHeight;
    const above = box.top - height - 8;
    const barBottom = bar.getBoundingClientRect().bottom - frame.element.getBoundingClientRect().top;
    pop.style.top = `${(above >= Math.max(0, barBottom) ? above : box.bottom + 8) + win.scrollY}px`;
    pop.style.left = `${Math.max(4, Math.min(box.left + box.width / 2 - width / 2, doc.documentElement.clientWidth - width - 4))}px`;
    const shown = [...pop.querySelectorAll<HTMLButtonElement>('button')].filter((b) => !b.hidden);
    if (!shown.some((b) => b.tabIndex === 0)) shown.forEach((b, i) => { b.tabIndex = i ? -1 : 0; });
  }
  model.controlsUpdate = () => { if (drag.active()) return; drag.update(); update(); if (!gutter.hidden && beside && !model.moduleEl(beside.id)) gutter.hidden = true; };
  window.addEventListener('resize', () => { drag.update(); update(); });

  function focusBar(on?: HTMLButtonElement | null) {
    const list = [...bar.querySelectorAll<HTMLButtonElement>('button')].filter((b) => !b.hidden);
    (on && !on.hidden ? on : list[0])?.focus();
  }
  /** Alt+F10: to the formats for where the caret is, or to the bar above the page. */
  function focus() {
    const s = model.selection();
    if (s && !s.across && s.from.index >= 0 && !compact()) {
      summoned = true;
      update();
      const first = [...pop.querySelectorAll<HTMLButtonElement>('button')].find((b) => !b.hidden);
      if (first) { frame.element.focus({ preventScroll: true }); first.focus(); return; }
    }
    update();
    focusBar();
  }
  update();
  drag.update();
  return { format, move, remove, settings, openInsert, update, focus };
}
export type Controls = ReturnType<typeof initControls>;
