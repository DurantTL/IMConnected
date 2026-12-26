// The Studio editor in the browser (issue #273): it takes over the server's plain form. The design is changed in memory
// with the same pure code the server uses, drawn with the same renderer, and saved only when the person presses Save.
// Every change can be made with the keyboard and the fields; dragging is never the only way.
import { IDEAS, SHAPES, SIZES, INK, WHITE, DEFAULT_PALETTE, clamp, type Design, type IdeaKey, type Layer, type SizeKey, type TextLayer } from '../lib/design-data';
import { placed, setPlace } from '../lib/design-layout';
import { BG_FIELDS, addLayer, copyLayer, fieldValue, layerFields, moveLayer, nextId, removeLayer, setField, type Field } from '../lib/design-edit';
import { fromTemplate, makeIdea, toTemplate } from '../lib/design-ideas';
import { layerName, renderDesign, shapeSvg, layerStyle, textStyle } from '../lib/design-render';
import { contrast } from '../lib/design-color';
import { readColors } from './design/photo-colors';
import { hardToRead } from './design/legible';

interface State {
  design: Design; version: number; size: SizeKey; name: string; user: number; url: string;
  story: { title: string; summary: string; site: string; key: string };
  photos: { key: string; src: string; label: string }[]; aliases: Record<string, string>;
  templates: { id: number; name: string; design: Design }[];
}

const stateEl = document.getElementById('ds-state');
const root = document.querySelector<HTMLElement>('[data-design-editor]');
if (stateEl && root) start(JSON.parse(stateEl.textContent ?? '{}') as State, root);

function start(state: State, root: HTMLElement) {
  let design = state.design;
  let size = state.size;
  let version = state.version;
  let chosen: number | null = null;
  let palette: string[] = [...DEFAULT_PALETTE];
  let saved = JSON.stringify([design, state.name]);
  let past: string[] = [], future: string[] = [];
  let lastKey = '', lastAt = 0;
  let saving = false, leaving = false;

  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, ...children: (Node | string)[]) => {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    node.append(...children);
    return node;
  };
  const button = (text: string, onClick: () => void, className = 'cms-btn secondary', attrs: Record<string, string> = {}) => {
    const b = el('button', { type: 'button', class: className, ...attrs }, text);
    b.addEventListener('click', onClick);
    return b;
  };

  // ---------- photos ----------
  const sources = new Map(state.photos.map((p) => [p.key, p.src]));
  const src = (key: string) => sources.get(key) ?? sources.get(state.aliases[key] ?? '') ?? null;
  const images = new Map<string, HTMLImageElement>();
  const image = (key: string): HTMLImageElement | null => {
    const address = src(key);
    if (!address) return null;
    let found = images.get(address);
    if (!found) {
      found = new Image();
      found.addEventListener('load', () => contrastLine());
      found.src = address;
      images.set(address, found);
    }
    return found.complete && found.naturalWidth ? found : null;
  };
  const context = (id: string, editable = false) => ({ id, editable, photo: src, story: state.story });

  // ---------- the page ----------
  const stage = root.querySelector<HTMLElement>('.ds-stage')!;
  document.getElementById('ds-form')!.remove();
  const nameInput = el('input', { id: 'ds-name', maxlength: '80', value: state.name });
  const undoButton = button('Undo', () => undo());
  const redoButton = button('Redo', () => redo());
  const saveButton = button('Save design', () => void save(), 'cms-btn', { id: 'ds-save' });
  const status = el('p', { class: 'ds-status', role: 'status', id: 'ds-status' });
  const announcer = el('p', { class: 'visually-hidden', 'aria-live': 'polite', id: 'ds-live' });
  const bar = el('div', { class: 'ds-bar' }, el('label', { class: 'ds-field ds-namefield' }, 'Name', nameInput), undoButton, redoButton, saveButton, status, announcer);
  const tools = el('div', { class: 'ds-tools' });
  const props = el('div', { class: 'ds-props' });
  const board = el('div', { class: 'ds-board' });
  const holder = el('div', { class: 'ds-holder' });
  const overlay = el('div', { class: 'ds-overlay' });
  const guideX = el('i', { class: 'ds-guide ds-guide-v', hidden: '' }), guideY = el('i', { class: 'ds-guide ds-guide-h', hidden: '' });
  const handles = el('div', { class: 'ds-handles', hidden: '' });
  const sizeHandle = el('button', { type: 'button', class: 'ds-handle ds-handle-size', 'aria-label': 'Drag to change the size. The Width field does the same.' });
  const turnHandle = el('button', { type: 'button', class: 'ds-handle ds-handle-turn', 'aria-label': 'Drag to turn. The Turn field does the same.' });
  handles.append(sizeHandle, turnHandle);
  overlay.append(guideX, guideY, handles);
  board.append(holder, overlay);
  const legibility = el('div', { class: 'ds-contrast', id: 'ds-contrast' });
  stage.replaceChildren(board, legibility, el('p', { class: 'admin-note' }, 'Drag to move. With the keyboard: Tab to a layer, arrows move it (Shift for bigger steps), Delete removes it, Ctrl+Z undoes.'));
  root.prepend(bar);
  root.append(tools, props);
  root.classList.add('ds-live');

  const canvas = () => holder.firstElementChild as HTMLElement;
  const layerEl = (id: number) => holder.querySelector<HTMLElement>(`[data-layer="${id}"]`);
  const current = () => design.layers.find((l) => l.id === chosen) ?? null;
  const say = (text: string) => { announcer.textContent = ''; requestAnimationFrame(() => { announcer.textContent = text; }); };

  // ---------- history ----------
  /** Makes one change that can be undone; changes with the same key in quick succession count as one. */
  function change(work: () => unknown, key = '', redraw: 'all' | 'canvas' = 'all') {
    const before = JSON.stringify(design);
    work();
    if (JSON.stringify(design) === before) return false;
    const now = Date.now();
    if (!(key && key === lastKey && now - lastAt < 1500)) { past.push(before); if (past.length > 60) past.shift(); }
    lastKey = key; lastAt = now; future = [];
    draw(redraw);
    return true;
  }
  function step(from: string[], to: string[], word: string) {
    const next = from.pop();
    if (!next) return;
    to.push(JSON.stringify(design));
    design = JSON.parse(next) as Design;
    lastKey = '';
    if (!current()) chosen = null;
    draw();
    say(word);
  }
  const undo = () => step(past, future, 'Undone');
  const redo = () => step(future, past, 'Redone');

  // ---------- drawing ----------
  function draw(what: 'all' | 'canvas' = 'all') {
    const focused = document.activeElement instanceof HTMLElement && holder.contains(document.activeElement) ? document.activeElement.dataset.layer : undefined;
    holder.innerHTML = renderDesign(design, size, context('cv', true));
    if (focused) layerEl(Number(focused))?.focus({ preventScroll: true });
    mark();
    if (what === 'all') { drawProps(); drawIdeas(); }
    undoButton.disabled = !past.length;
    redoButton.disabled = !future.length;
    status.textContent = dirty() ? 'Not saved yet.' : 'Saved.';
    contrastLine();
  }
  const dirty = () => JSON.stringify([design, nameInput.value]) !== saved;

  /** Outlines the chosen layer and puts the two handles on it. */
  function mark() {
    holder.querySelectorAll('.ds-chosen').forEach((n) => n.classList.remove('ds-chosen'));
    const node = chosen === null ? null : layerEl(chosen);
    handles.hidden = !node;
    if (!node) return;
    node.classList.add('ds-chosen');
    const layer = placed(current()!, size);
    Object.assign(handles.style, { left: `${node.offsetLeft}px`, top: `${node.offsetTop}px`, width: `${node.offsetWidth}px`, height: `${node.offsetHeight}px`, transform: `rotate(${layer.r}deg)` });
  }

  let pending = 0;
  function contrastLine() {
    cancelAnimationFrame(pending);
    pending = requestAnimationFrame(() => {
      const bad = hardToRead(design, size, canvas(), image);
      if (!bad) {
        if (legibility.dataset.state !== 'ok') { legibility.dataset.state = 'ok'; legibility.replaceChildren(el('span', {}, 'All words are easy to read')); }
        return;
      }
      const words = `Hard to read: “${bad.text.replace(/\s+/g, ' ').trim().slice(0, 28)}…”`;
      if (legibility.dataset.state === words + bad.id) return;
      legibility.dataset.state = words + bad.id;
      legibility.replaceChildren(el('span', { class: 'ds-warn' }, words), button('Fix it', () => fixWords(bad.id), 'cms-btn'));
    });
  }

  /** A block behind the words, darker or lighter than they are. */
  function fixWords(id: number) {
    const at = design.layers.findIndex((l) => l.id === id);
    const node = layerEl(id);
    if (at < 0 || !node) return;
    const words = design.layers[at] as TextLayer;
    const p = placed(words, size);
    const wide = canvas().offsetWidth, high = canvas().offsetHeight;
    const color = contrast(words.color, INK) > contrast(words.color, WHITE) ? INK : WHITE;
    const spot = { x: clamp('x', p.x - 2), y: clamp('y', p.y - 2), w: clamp('w', p.w + 4), r: p.r, h: clamp('h', (node.offsetHeight + high * 0.04) / ((p.w + 4) / 100 * wide)) };
    change(() => {
      const block: Layer = { id: nextId(design), type: 'shape', shape: 'rect', color, op: 0.92, blend: 'normal', x: spot.x, y: spot.y, w: spot.w, r: spot.r, h: spot.h };
      if (design.layers.length >= 40) return;
      if (size !== 'wide') { setPlace(block, size, spot); block.at![size]!.h = spot.h; }
      design.layers.splice(at, 0, block);
    });
    legibility.dataset.state = '';
    say('Added a block behind the words');
  }

  // ---------- the right-hand side: layers and fields ----------
  function select(id: number | null, focus = false) {
    chosen = id;
    mark();
    drawProps();
    if (focus && id !== null) layerEl(id)?.focus({ preventScroll: true });
  }

  function fieldRow(target: number | 'bg', field: Field): HTMLElement {
    const value = fieldValue(design, size, target, field.key);
    const name = `${target === 'bg' ? 'bg' : `l${target}`}.${field.key}`;
    let input: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
    const apply = (raw: string) => change(() => setField(design, size, target, field, raw), name, 'canvas');
    if (field.kind === 'choice') {
      input = el('select', { name }, ...field.choices!.map(([k, label]) => el('option', { value: k }, label)));
    } else if (field.kind === 'words') {
      input = el('textarea', { name, rows: '3', maxlength: '500' });
    } else if (field.kind === 'check') {
      input = el('input', { type: 'checkbox', name });
      (input as HTMLInputElement).checked = value === '1';
    } else if (field.kind === 'color') {
      input = el('input', { type: 'color', name });
    } else {
      const slider = ['op', 'dim', 'z', 'px', 'py', 'scroll'].includes(field.key);
      input = el('input', { type: slider ? 'range' : 'number', name, step: String(field.step), min: String(clamp(field.range!, -1e9)), max: String(clamp(field.range!, 1e9)) });
    }
    if (field.kind !== 'check') input.value = value;
    input.addEventListener(field.kind === 'choice' || field.kind === 'check' ? 'change' : 'input', () => {
      apply(field.kind === 'check' ? ((input as HTMLInputElement).checked ? '1' : '0') : input.value);
      mark();
    });
    // A number typed out of range is put back to what was kept.
    if (field.kind === 'number') input.addEventListener('change', () => { input.value = fieldValue(design, size, target, field.key); });
    if (field.kind === 'check') return el('label', { class: 'ds-check' }, input, ` ${field.label}`);
    const row = el('label', { class: 'ds-field' }, field.label, input);
    if (field.kind !== 'color') return row;
    const swatches = el('div', { class: 'ds-swatches', role: 'group', 'aria-label': `${field.label}: colors from the photo` });
    for (const color of [...new Set([...palette, WHITE, INK])]) {
      const b = button('', () => { input.value = color; apply(color); }, 'ds-swatch', { 'aria-label': `Use color ${color}`, title: color });
      b.style.background = color;
      swatches.append(b);
    }
    return el('div', {}, row, swatches);
  }

  function drawProps() {
    const active = document.activeElement instanceof HTMLElement && props.contains(document.activeElement) ? document.activeElement.getAttribute('data-keep') : null;
    props.replaceChildren();
    const list = el('ol', { class: 'ds-layers', 'aria-label': 'Layers, back to front' });
    design.layers.forEach((layer) => {
      const b = button(layerName(layer), () => select(layer.id), 'ds-layer-name', { 'data-keep': `pick-${layer.id}`, ...(layer.id === chosen ? { 'aria-current': 'true' } : {}) });
      list.append(el('li', {}, b));
    });
    props.append(el('h2', {}, 'Layers'), design.layers.length ? list : el('p', { class: 'admin-note' }, 'Nothing on the page yet. Add words, a photo or a shape.'));
    const layer = current();
    if (layer) {
      const choices = state.photos.map((p) => [p.key, p.label] as [string, string]);
      const act = (label: string, work: () => void, keep: string, className = 'cms-btn secondary') => button(label, work, className, { 'data-keep': keep });
      props.append(
        el('h2', {}, layerName(layer)),
        ...layerFields(layer, choices).map((f) => fieldRow(layer.id, f)),
        el('div', { class: 'ds-row' },
          act('Forward', () => { if (change(() => moveLayer(design, layer.id, 1))) say('Moved forward'); }, 'forward'),
          act('Back', () => { if (change(() => moveLayer(design, layer.id, -1))) say('Moved back'); }, 'back'),
          act('Copy', () => copy(layer.id), 'copy'),
          act('Delete', () => remove(layer.id), 'delete', 'cms-btn danger')),
        act('Background', () => select(null), 'bg'));
    } else {
      props.append(el('h2', {}, 'Background'), ...BG_FIELDS.map((f) => fieldRow('bg', f)));
    }
    if (active) props.querySelector<HTMLElement>(`[data-keep="${active}"]`)?.focus({ preventScroll: true });
  }

  function add(what: string) {
    let made: Layer | null = null;
    if (!change(() => { made = addLayer(design, what, state.story.key, palette[2]); })) { say('There is no room for more layers'); return; }
    select((made as Layer | null)!.id, true);
    say(`Added ${layerName((made as Layer | null)!)}`);
  }
  function remove(id: number) {
    const at = design.layers.findIndex((l) => l.id === id);
    if (!change(() => removeLayer(design, id))) return;
    say('Deleted. Undo brings it back.');
    const next = design.layers[Math.min(at, design.layers.length - 1)];
    select(next?.id ?? null, true);
  }
  function copy(id: number) {
    let made: Layer | null = null;
    change(() => { made = copyLayer(design, id); });
    if (made) { select((made as Layer).id, true); say('Copied'); }
  }

  // ---------- the left-hand side ----------
  const ideaList = el('div', { class: 'ds-ideas' });
  const templateList = el('div', { class: 'ds-ideas' });
  const templateName = el('input', { maxlength: '80', id: 'ds-template-name', placeholder: 'Name a template' });
  const shapes = el('div', { class: 'ds-shapes', role: 'group', 'aria-label': 'Add a shape' });
  for (const [key, shape] of Object.entries(SHAPES)) {
    const b = button('', () => add(key), 'ds-shape-button', { 'aria-label': `Add ${shape.label.toLowerCase()}`, title: shape.label, 'data-add': key });
    b.innerHTML = shapeSvg(shape.d, 'currentColor');
    shapes.append(b);
  }
  const addButton = (label: string, what: string) => button(label, () => add(what), 'cms-btn secondary', { 'data-add': what });
  const deleteCheck = el('input', { type: 'checkbox', id: 'ds-sure' });
  tools.append(
    el('h2', {}, 'Add'), el('div', { class: 'ds-row' }, addButton('Add words', 'text'), addButton('Add photo', 'photo'), addButton('Add phone screen', 'phone')), shapes,
    el('h2', {}, 'Start from an idea'), ideaList,
    el('h2', {}, 'Your templates'), templateList,
    el('label', { class: 'ds-field' }, 'Name a template', templateName), button('Save template', () => void saveTemplate(), 'cms-btn secondary', { id: 'ds-save-template' }),
    el('h2', {}, 'Delete this design'), el('label', { class: 'ds-check' }, deleteCheck, ' Yes, delete this design'),
    button('Delete design', () => {
      if (!deleteCheck.checked) { say('Tick “Yes, delete this design” first'); status.textContent = 'Tick “Yes, delete this design” first.'; return; }
      // An ordinary post, so the server's answer is an ordinary page.
      const form = el('form', { method: 'post', action: state.url });
      for (const [k, v] of Object.entries({ do: 'delete', sure: '1', version: String(version), page_user: String(state.user) })) form.append(el('input', { type: 'hidden', name: k, value: v }));
      document.body.append(form);
      leaving = true;
      form.submit();
    }, 'cms-btn danger', { id: 'ds-delete' }));

  function thumbnail(label: string, made: Design, id: string, work: () => void, attrs: Record<string, string> = {}) {
    // Named by what it says under the picture; the picture's own words are hidden.
    const b = button('', work, 'ds-idea', attrs);
    const picture = el('span', { class: 'ds-thumb', 'aria-hidden': 'true' });
    picture.innerHTML = renderDesign(made, 'wide', context(id));
    b.append(picture, el('span', {}, label));
    return b;
  }
  function use(made: Design, what: string) {
    change(() => { design = made; chosen = null; });
    select(null);
    say(`${what}. Undo brings back what was there.`);
  }
  let drawn = '';
  function drawIdeas() {
    const key = JSON.stringify([palette, state.templates.map((t) => [t.id, t.name]), design.idea]);
    if (key === drawn) return;
    drawn = key;
    ideaList.replaceChildren(...(Object.keys(IDEAS) as IdeaKey[]).map((idea) => thumbnail(IDEAS[idea], makeIdea(idea, state.story, state.story.key, palette), `i${idea}`,
      () => use(makeIdea(idea, state.story, state.story.key, palette), IDEAS[idea]), { 'data-idea': idea, ...(design.idea === idea ? { 'aria-current': 'true' } : {}) })));
    templateList.replaceChildren(...(state.templates.length ? state.templates.map((t) => thumbnail(t.name, fromTemplate(t.design, state.story, state.story.key), `t${t.id}`,
      () => use(fromTemplate(t.design, state.story, state.story.key), t.name), { 'data-template': String(t.id) })) : [el('p', { class: 'admin-note' }, 'None saved yet.')]));
  }

  // ---------- sizes ----------
  for (const link of document.querySelectorAll<HTMLAnchorElement>('[data-size-choice]')) {
    link.addEventListener('click', (event) => {
      if (event.ctrlKey || event.metaKey || event.shiftKey) return;
      event.preventDefault();
      size = link.dataset.sizeChoice as SizeKey;
      root.dataset.size = size;
      document.querySelectorAll('[data-size-choice]').forEach((a) => a.removeAttribute('aria-current'));
      link.setAttribute('aria-current', 'true');
      history.replaceState(null, '', `${state.url}?size=${size}`);
      draw();
      say(`${SIZES[size].label} size`);
    });
  }

  // ---------- pointer: move, size, turn ----------
  interface Drag { kind: 'move' | 'size' | 'turn'; id: number; pointer: number; x: number; y: number; start: Layer; moved: boolean; before: string; box: DOMRect; node: DOMRect }
  let drag: Drag | null = null;
  function begin(event: PointerEvent, kind: Drag['kind'], id: number) {
    const layer = design.layers.find((l) => l.id === id);
    const node = layerEl(id);
    if (!layer || !node || event.button > 0) return;
    event.preventDefault();
    drag = { kind, id, pointer: event.pointerId, x: event.clientX, y: event.clientY, start: structuredClone(placed(layer, size)), moved: false, before: JSON.stringify(design), box: canvas().getBoundingClientRect(), node: node.getBoundingClientRect() };
    board.setPointerCapture(event.pointerId);
  }
  board.addEventListener('pointerdown', (event) => {
    const target = event.target as HTMLElement;
    if (target === sizeHandle && chosen !== null) return begin(event, 'size', chosen);
    if (target === turnHandle && chosen !== null) return begin(event, 'turn', chosen);
    const hit = target.closest<HTMLElement>('[data-layer]');
    if (!hit) { if (chosen !== null) select(null); return; }
    const id = Number(hit.dataset.layer);
    if (id !== chosen) select(id);
    layerEl(id)?.focus({ preventScroll: true });
    begin(event, 'move', id);
  });
  board.addEventListener('pointermove', (event) => {
    if (!drag || event.pointerId !== drag.pointer) return;
    const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) < 4) return;
    drag.moved = true;
    const layer = design.layers.find((l) => l.id === drag!.id)!;
    const node = layerEl(drag.id)!;
    const s = drag.start, box = drag.box;
    guideX.hidden = guideY.hidden = true;
    if (drag.kind === 'move') {
      let x = s.x + dx / box.width * 100, y = s.y + dy / box.height * 100;
      const tall = node.offsetHeight / canvas().offsetHeight * 100;
      if (!event.altKey) {
        for (const [at, line] of [[50 - s.w / 2, 50], [5, 5], [95 - s.w, 95]]) if (Math.abs(x - at) < 1.2) { x = at; guideX.hidden = false; guideX.style.left = `${line}%`; break; }
        for (const [at, line] of [[50 - tall / 2, 50], [6, 6], [94 - tall, 94]]) if (Math.abs(y - at) < 1.6) { y = at; guideY.hidden = false; guideY.style.top = `${line}%`; break; }
      }
      setPlace(layer, size, { x, y });
    } else if (drag.kind === 'size') {
      const a = s.r * Math.PI / 180;
      const w = clamp('w', s.w + (dx * Math.cos(a) + dy * Math.sin(a)) / box.width * 100);
      const text = s.type === 'text' && !event.shiftKey;
      setPlace(layer, size, { w, ...(text ? { s: Math.max(1.2, (s as TextLayer).s * w / s.w) } : {}) });
    } else {
      const cx = drag.node.left + drag.node.width / 2, cy = drag.node.top + drag.node.height / 2;
      let r = Math.atan2(event.clientY - cy, event.clientX - cx) * 180 / Math.PI + 90;
      if (r > 180) r -= 360;
      for (const at of [-180, -90, -45, 0, 45, 90, 180]) if (!event.altKey && Math.abs(r - at) < 4) r = at;
      setPlace(layer, size, { r: Math.round(r) });
    }
    // Only this layer is restyled while dragging, so the pointer is never lost.
    const now = placed(layer, size);
    node.style.cssText = layerStyle(now);
    if (now.type === 'text') node.querySelector<HTMLElement>('.ds-words')!.style.cssText = textStyle(now);
    mark();
  });
  const finish = (cancel: boolean) => (event: PointerEvent) => {
    if (!drag || event.pointerId !== drag.pointer) return;
    const done = drag;
    drag = null;
    guideX.hidden = guideY.hidden = true;
    if (!done.moved) return;
    if (cancel) design = JSON.parse(done.before) as Design;
    else if (JSON.stringify(design) !== done.before) { past.push(done.before); future = []; lastKey = ''; say(done.kind === 'move' ? 'Moved' : done.kind === 'size' ? 'Size changed' : 'Turned'); }
    draw();
  };
  board.addEventListener('pointerup', finish(false));
  board.addEventListener('pointercancel', finish(true));

  // ---------- keyboard ----------
  holder.addEventListener('focusin', (event) => {
    const hit = (event.target as HTMLElement).closest<HTMLElement>('[data-layer]');
    if (hit && Number(hit.dataset.layer) !== chosen) select(Number(hit.dataset.layer));
  });
  document.addEventListener('keydown', (event) => {
    const target = event.target as HTMLElement;
    const typing = !!target.closest('input,textarea,select');
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') { event.preventDefault(); void save(); return; }
    if (typing) return;
    if ((event.ctrlKey || event.metaKey) && ['z', 'y'].includes(event.key.toLowerCase())) {
      event.preventDefault();
      if (event.shiftKey || event.key.toLowerCase() === 'y') redo(); else undo();
      return;
    }
    const layer = current();
    if (!layer || !holder.contains(target) || event.ctrlKey || event.metaKey || event.altKey) return;
    const by = event.shiftKey ? 5 : 1;
    const moves: Record<string, [number, number]> = { ArrowLeft: [-by, 0], ArrowRight: [by, 0], ArrowUp: [0, -by], ArrowDown: [0, by] };
    if (moves[event.key]) {
      event.preventDefault();
      const [x, y] = moves[event.key];
      const at = placed(layer, size);
      change(() => setPlace(layer, size, { x: at.x + x, y: at.y + y }), `keys-${layer.id}`);
      const now = placed(layer, size);
      say(`Across ${now.x}, down ${now.y}`);
    } else if (event.key === 'Delete' || event.key === 'Backspace') { event.preventDefault(); remove(layer.id); }
    else if (event.key === 'Escape') { event.preventDefault(); select(null); (target as HTMLElement).blur(); }
    else if (event.key === 'Enter') { event.preventDefault(); props.querySelector<HTMLElement>('input, textarea, select')?.focus(); }
  });

  // ---------- saving ----------
  async function post(fields: Record<string, string>): Promise<{ ok: boolean; message: string; status: number; version?: number; id?: number }> {
    const body = new FormData();
    for (const [k, v] of Object.entries({ ...fields, page_user: String(state.user), version: String(version) })) body.set(k, v);
    try {
      const res = await fetch(state.url, { method: 'POST', body, headers: { Accept: 'application/json' }, redirect: 'manual' });
      // Only the app's own answer is proof of anything: a proxy page or a sign-in redirect is "could not save".
      const json = await res.json() as { ok?: unknown; message?: unknown; version?: number; id?: number };
      if (typeof json.ok !== 'boolean') throw new Error('not ours');
      return { ok: json.ok, message: String(json.message ?? ''), status: res.status, version: json.version, id: json.id };
    } catch {
      return { ok: false, message: 'Could not save. Check your connection, or sign in again in a new tab, then press Save. What you have here is kept.', status: 0 };
    }
  }
  function showError(message: string, status409: boolean) {
    status.replaceChildren(el('span', { class: 'ds-warn' }, message), ...(status409 ? [' ', el('a', { href: `${state.url}?size=${size}`, target: '_blank', rel: 'noopener' }, 'Open the latest version')] : []));
  }
  async function save() {
    if (saving) return;
    saving = true;
    saveButton.disabled = true;
    const sent = JSON.stringify([design, nameInput.value]);
    status.textContent = 'Saving…';
    const answer = await post({ do: 'save', data: JSON.stringify(design), name: nameInput.value });
    saving = false;
    saveButton.disabled = false;
    if (answer.ok) {
      version = answer.version!;
      saved = sent;
      status.textContent = dirty() ? 'Saved. You have changed it since.' : 'Design saved.';
    } else showError(answer.message, answer.status === 409);
  }
  async function saveTemplate() {
    const made = structuredClone(design);
    const name = templateName.value.trim();
    if (!name) { showError('Give the template a name first.', false); templateName.focus(); return; }
    const answer = await post({ do: 'template', data: JSON.stringify(made), template_name: name, name: nameInput.value });
    if (!answer.ok) { showError(answer.message, false); return; }
    state.templates.push({ id: answer.id!, name, design: toTemplate(made) });
    templateName.value = '';
    drawn = '';
    drawIdeas();
    status.textContent = 'Template saved.';
    say('Template saved');
  }
  nameInput.addEventListener('input', () => { status.textContent = dirty() ? 'Not saved yet.' : 'Saved.'; });
  window.addEventListener('beforeunload', (event) => { if (!leaving && dirty()) event.preventDefault(); });
  window.addEventListener('resize', () => { mark(); contrastLine(); });

  draw();
  void document.fonts.ready.then(() => { mark(); contrastLine(); });
  // The colors come from the story's first photo once it has loaded.
  const first = src(state.story.key);
  if (first) {
    const picture = new Image();
    picture.addEventListener('load', () => { palette = readColors(picture) ?? palette; draw(); });
    picture.src = first;
  }
}
