// The Studio editor in the browser (issue #273): it takes over the server's plain form. The design is changed in memory
// with the same pure code the server uses, drawn with the same renderer, and saved only when the person presses Save.
// Every change can be made with the keyboard and the fields; dragging is never the only way. The design is the big thing on
// the page; everything else is in one panel with tabs. Focus is never dropped: a part that is drawn again gives it back.
import { setDesignSource, pageSource } from './design/save-as';
import { drawDesign, toBlob } from './design/picture';
import { DESIGN_LIMITS, IDEAS, SHAPES, SIZES, INK, WHITE, DEFAULT_PALETTE, clamp, type Design, type IdeaKey, type Layer, type SizeKey, type TextLayer } from '../lib/design-data';
import { placed, setPlace } from '../lib/design-layout';
import { FULL, NO_PHOTOS, addLayer, bgFields, copyLayer, fieldValue, fillBackground, layerFields, moveLayer, nextId, removeLayer, roomFor, setField, withoutKeys, type Field } from '../lib/design-edit';
import { fromTemplate, makeIdea, toTemplate, withStoryWords } from '../lib/design-ideas';
import { layerName, renderDesign, shapeSvg, layerStyle, textStyle } from '../lib/design-render';
import { contrast } from '../lib/design-color';
import { readColors } from './design/photo-colors';
import { readWords, type Picture, type WordsRead } from './design/legible';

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
  const image = (key: string): Picture => {
    const address = src(key);
    if (!address) return null;
    let found = images.get(address);
    if (!found) {
      found = new Image();
      found.addEventListener('load', () => contrastLine());
      found.addEventListener('error', () => contrastLine());
      found.src = address;
      images.set(address, found);
    }
    return found.naturalWidth ? found : found.complete ? null : 'loading';
  };
  const context = (id: string, editable = false) => ({ id, editable, lazy: !editable, photo: src, story: state.story });
  let choices = state.photos.map((p) => [p.key, p.label] as [string, string]);

  // ---------- the page ----------
  const stage = root.querySelector<HTMLElement>('.ds-stage')!;
  document.getElementById('ds-form')!.remove();
  const nameInput = el('input', { id: 'ds-name', maxlength: '80', value: state.name });
  const undoButton = button('Undo', () => undo());
  const redoButton = button('Redo', () => redo());
  const saveButton = el('button', { type: 'button', class: 'cms-btn', id: 'ds-save' }, 'Save', el('span', { class: 'ds-more' }, '\u00a0design'));
  saveButton.addEventListener('click', () => void save());
  const status = el('p', { class: 'ds-status', role: 'status', id: 'ds-status' });
  const announcer = el('p', { class: 'visually-hidden', 'aria-live': 'polite', id: 'ds-live' });
  const bar = el('div', { class: 'ds-bar' }, el('label', { class: 'ds-namefield' }, el('span', {}, 'Name'), nameInput), undoButton, redoButton, saveButton);
  const props = el('div', { class: 'ds-props' });
  const layerBox = el('div', {});
  const board = el('div', { class: 'ds-board' });
  const holder = el('div', { class: 'ds-holder' });
  const overlay = el('div', { class: 'ds-overlay' });
  const guideX = el('i', { class: 'ds-guide ds-guide-v', hidden: '' }), guideY = el('i', { class: 'ds-guide ds-guide-h', hidden: '' });
  // The handles are for a pointer only: the Width and Turn fields do the same, so they are no stop for the Tab key.
  const handles = el('div', { class: 'ds-handles', hidden: '', 'aria-hidden': 'true' });
  const sizeHandle = el('span', { class: 'ds-handle ds-handle-size', title: 'Drag to change the size' });
  const turnHandle = el('span', { class: 'ds-handle ds-handle-turn', title: 'Drag to turn' });
  handles.append(sizeHandle, turnHandle);
  // A press on a handle leaves the focus on the layer.
  handles.addEventListener('mousedown', (event) => event.preventDefault());
  overlay.append(guideX, guideY, handles);
  board.append(holder, overlay);
  const legibility = el('div', { class: 'ds-contrast', id: 'ds-contrast' });
  stage.replaceChildren(board, legibility);

  // ---------- the panel ----------
  type Tab = 'add' | 'ideas' | 'layers' | 'settings';
  const tabs: Record<Tab, { label: string; panel: HTMLElement; tab: HTMLButtonElement }> = Object.fromEntries((Object.entries({ add: 'Add', ideas: 'Ideas', layers: 'Layers', settings: 'Settings' }) as [Tab, string][]).map(([key, label]) => {
    const tab = button(label, () => show(key), 'ds-tab', { role: 'tab', id: `ds-tab-${key}`, 'aria-controls': `ds-panel-${key}` });
    return [key, { label, tab, panel: el('div', { class: 'ds-tabpanel', role: 'tabpanel', id: `ds-panel-${key}`, 'aria-labelledby': `ds-tab-${key}` }) }];
  })) as never;
  const tabList = el('div', { class: 'ds-tabs', role: 'tablist', 'aria-label': 'Tools' }, ...Object.values(tabs).map((t) => t.tab));
  function show(key: Tab) {
    for (const [k, t] of Object.entries(tabs)) {
      t.tab.setAttribute('aria-selected', String(k === key));
      t.tab.tabIndex = k === key ? 0 : -1;
      t.panel.hidden = k !== key;
    }
  }
  tabList.addEventListener('keydown', (event) => {
    const list = Object.keys(tabs) as Tab[];
    const at = list.findIndex((k) => tabs[k].tab === event.target);
    const to = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: list.length - 1 }[event.key];
    if (at < 0 || to === undefined) return;
    event.preventDefault();
    const next = list[(to + list.length) % list.length];
    show(next);
    tabs[next].tab.focus();
  });
  tabs.settings.panel.append(props);
  tabs.layers.panel.append(layerBox);
  const panel = el('div', { class: 'ds-panel' }, tabList, ...Object.values(tabs).map((t) => t.panel));
  document.querySelector('.ds-head')!.append(bar);
  // Under 1024px the design stays in view while the panel is used, so Save and what it says stay with it.
  const sizeRow = root.querySelector<HTMLElement>('.ds-sizerow')!, saveRow = el('div', { class: 'ds-saverow' });
  const narrow = window.matchMedia('(max-width: 1023px)');
  const settle = () => {
    if (narrow.matches) { saveRow.append(status, saveButton); stage.append(saveRow); } else { saveRow.remove(); sizeRow.append(status); bar.append(saveButton); }
  };
  settle();
  narrow.addEventListener('change', settle);
  root.append(panel, announcer);
  root.classList.add('ds-live');
  show('add');

  /** Gives the focus back after `work` has drawn again what held it; if that is gone, to the panel's open tab. */
  function keepFocus(work: () => void) {
    const had = document.activeElement instanceof HTMLElement && root.contains(document.activeElement) ? document.activeElement : null;
    const key = had && (['layer', 'keep', 'idea', 'template'] as const).find((k) => had.dataset[k] !== undefined);
    const find = key ? `${key === 'layer' ? '.ds-holder ' : ''}[data-${key}="${had!.dataset[key]}"]` : '';
    const caret = had instanceof HTMLTextAreaElement ? [had.selectionStart, had.selectionEnd] : null;
    work();
    if (!had || (had.isConnected && document.activeElement === had)) return;
    const again = find ? root.querySelector<HTMLElement>(find) : null;
    if (again?.checkVisibility()) {
      again.focus({ preventScroll: true });
      if (caret && again instanceof HTMLTextAreaElement) again.setSelectionRange(caret[0], caret[1]);
    } else (Object.values(tabs).find((t) => !t.panel.hidden) ?? tabs.add).tab.focus({ preventScroll: true });
  }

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
  /** A button that can't be used now still holds the focus, so nobody is thrown to the top of the page. */
  const off = (b: HTMLElement, no: boolean) => b.setAttribute('aria-disabled', String(no));
  const undo = () => step(past, future, 'Undone');
  const redo = () => step(future, past, 'Redone');

  // ---------- drawing ----------
  function draw(what: 'all' | 'canvas' = 'all') {
    keepFocus(() => {
      holder.innerHTML = renderDesign(design, size, context('cv', true));
      mark();
      if (what === 'all') { drawLayers(); drawProps(); drawIdeas(); } else relabel();
    });
    off(undoButton, !past.length);
    off(redoButton, !future.length);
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
  const quote = (layer: TextLayer) => `“${layer.text.replace(/\s+/g, ' ').trim().slice(0, 28)}${layer.text.trim().length > 28 ? '…' : ''}”`;
  const read = (what: Design): WordsRead[] => readWords(what, size, canvas(), image);
  function contrastLine() {
    cancelAnimationFrame(pending);
    pending = requestAnimationFrame(() => {
      const found = read(design);
      const hard = found.find((w) => w.state === 'hard')?.layer;
      const unsure = found.filter((w) => w.state === 'unsure').map((w) => w.layer);
      const words = hard ? `Hard to read: ${quote(hard)}`
        : unsure.length ? `Can’t be checked here, so look yourself: ${unsure.map(quote).join(', ')}.${unsure.length < found.length ? ' All other words are easy to read.' : ''}`
          : found.length ? 'All words are easy to read' : 'No words on the page yet';
      const now = words + (hard?.id ?? '');
      if (legibility.dataset.state === now) return;
      legibility.dataset.state = now;
      const held = legibility.contains(document.activeElement);
      legibility.replaceChildren(el('span', hard ? { class: 'ds-warn' } : {}, words), ...(hard ? [button('Fix it', () => fixWords(hard.id), 'cms-btn')] : []));
      if (held) (legibility.querySelector('button') ?? tabs.settings.tab).focus({ preventScroll: true });
    });
  }

  /** Makes words readable with the smallest change that does it: plain color, a block behind them, black or white words. */
  function fixWords(id: number) {
    const node = layerEl(id);
    const from = design.layers.find((l) => l.id === id);
    if (!node || from?.type !== 'text') return;
    const wide = canvas().offsetWidth, high = canvas().offsetHeight;
    const room = roomFor(design);
    const attempt = (block: boolean, color: string): Design => {
      const made = structuredClone(design);
      const at = made.layers.findIndex((l) => l.id === id);
      const words = made.layers[at] as TextLayer;
      Object.assign(words, { color, blend: 'normal', op: words.blend === 'normal' ? words.op : 1 });
      if (!block) return made;
      const p = placed(words, size);
      const spot = { x: clamp('x', p.x - 2), y: clamp('y', p.y - 2), w: clamp('w', p.w + 4), r: p.r, h: clamp('h', (node.offsetHeight + high * 0.04) / ((p.w + 4) / 100 * wide)) };
      const behind: Layer = { id: nextId(made), type: 'shape', shape: 'rect', color: contrast(color, INK) > contrast(color, WHITE) ? INK : WHITE, op: 0.92, blend: 'normal', ...spot };
      if (size !== 'wide') setPlace(behind, size, spot);
      words.op = 1;
      made.layers.splice(at, 0, behind);
      return made;
    };
    const tries: [boolean, string][] = [...(from.blend === 'normal' ? [] : [[false, from.color] as [boolean, string]]), [true, from.color], [false, INK], [false, WHITE], [true, WHITE], [true, INK]];
    for (const [block, color] of tries) {
      if (block && !room) continue;
      const made = attempt(block, color);
      if (read(made).find((w) => w.layer.id === id)?.state !== 'ok') continue;
      change(() => { design = made; });
      select(id, true);
      const what = [block ? 'Added a block behind the words' : '', color !== from.color ? 'Changed the color of the words' : '', from.blend !== 'normal' ? 'Took the words’ blend away' : ''].filter(Boolean).join('. ');
      status.textContent = `${what}.${block || room ? '' : ` There is no room for a block: ${FULL}`} Not saved yet.`;
      return;
    }
    status.textContent = `This can’t be fixed by itself. Move the words or give them another color.${room ? '' : ` There is no room for a block: ${FULL}`}`;
  }

  // ---------- layers and fields ----------
  function select(id: number | null, focus = false) {
    chosen = id;
    if (id !== null) show('settings');
    keepFocus(() => { mark(); drawLayers(); drawProps(); });
    if (focus && id !== null) layerEl(id)?.focus({ preventScroll: true });
  }
  /** From the list or a button: the settings come forward and hold the focus. */
  function openSettings(id: number | null) {
    select(id);
    show('settings');
    (id === null ? props.querySelector<HTMLElement>('input, select') : props.querySelector<HTMLElement>('h2'))?.focus({ preventScroll: true });
    panel.scrollIntoView({ block: 'nearest' });
  }

  function fieldRow(target: number | 'bg', field: Field): HTMLElement {
    const value = fieldValue(design, size, target, field.key);
    const name = `${target === 'bg' ? 'bg' : `l${target}`}.${field.key}`;
    let input: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
    const apply = (raw: string) => {
      const done = change(() => { if (setField(design, size, target, field, raw) && target === 'bg' && field.key === 'photo') fillBackground(design, choices); }, name, 'canvas');
      // Which fields there are depends on these.
      if (done && field.key === (target === 'bg' ? 'photo' : 'key')) keepFocus(drawProps);
      return done;
    };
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
    input.dataset.keep = name;
    if (field.kind !== 'check') input.value = value;
    input.addEventListener(field.kind === 'choice' || field.kind === 'check' ? 'change' : 'input', () => {
      apply(field.kind === 'check' ? ((input as HTMLInputElement).checked ? '1' : '0') : input.value);
      mark();
    });
    // A number typed out of range is put back to what was kept.
    if (field.kind === 'number') input.addEventListener('change', () => { input.value = fieldValue(design, size, target, field.key); });
    if (field.kind === 'check') return el('label', { class: 'ds-check ds-full' }, input, ` ${field.label}`);
    const row = el('label', { class: `ds-field${field.kind === 'number' ? '' : ' ds-full'}` }, field.label, input);
    if (field.kind !== 'color') return row;
    const swatches = el('div', { class: 'ds-swatches', role: 'group', 'aria-label': `${field.label}: colors from the photo` });
    for (const color of [...new Set([...palette, WHITE, INK])]) {
      const b = button('', () => { input.value = color; apply(color); }, 'ds-swatch', { 'aria-label': `Use color ${color}`, title: color, 'data-keep': `${name}-${color}` });
      b.style.background = color;
      swatches.append(b);
    }
    return el('div', { class: 'ds-full' }, row, swatches);
  }

  function drawLayers() {
    const entry = (label: string, id: number | null) => el('li', {}, button(label, () => openSettings(id), 'ds-layer-name', { 'data-keep': `pick-${id ?? 'bg'}`, ...(id === chosen ? { 'aria-current': 'true' } : {}) }));
    layerBox.replaceChildren(
      el('h2', {}, 'Layers, back to front'),
      el('ol', { class: 'ds-layers', 'aria-label': 'Layers, back to front' }, entry('Background', null), ...design.layers.map((layer) => entry(layerName(layer), layer.id))),
      ...(design.layers.length ? [] : [el('p', { class: 'admin-note' }, 'Nothing on the page yet. Add words, a photo or a shape.')]),
      el('p', { class: 'admin-note' }, 'With the keyboard: Tab to a layer on the design, arrows move it (Shift for bigger steps), Enter opens its settings, Delete removes it, Ctrl+Z undoes.'));
  }
  /** While words are typed: their name in the list and over the settings follows, and nothing else is drawn again. */
  function relabel() {
    for (const layer of design.layers) {
      const b = layerBox.querySelector(`[data-keep="pick-${layer.id}"]`);
      if (b && b.textContent !== layerName(layer)) b.textContent = layerName(layer);
    }
    const head = props.querySelector('h2'), layer = current();
    if (head && layer) head.textContent = layerName(layer);
  }

  function drawProps() {
    const layer = current();
    const act = (label: string, work: () => void, keep: string, className = 'cms-btn secondary') => button(label, work, className, { 'data-keep': keep });
    if (layer) {
      props.replaceChildren(
        el('h2', { tabindex: '-1' }, layerName(layer)),
        el('div', { class: 'ds-row' },
          act('Forward', () => { if (change(() => moveLayer(design, layer.id, 1))) say('Moved forward'); else say('It is at the front already'); }, 'forward'),
          act('Back', () => { if (change(() => moveLayer(design, layer.id, -1))) say('Moved back'); else say('It is at the back already'); }, 'back'),
          act('Copy', () => copy(layer.id), 'copy'),
          act('Delete', () => remove(layer.id), 'delete', 'cms-btn danger')),
        el('div', { class: 'ds-fields' }, ...layerFields(layer, choices).map((f) => fieldRow(layer.id, f))),
        act('Background', () => openSettings(null), 'bg'));
      return;
    }
    // The photo's own fields do nothing without it.
    const fields = bgFields(design, choices).filter((f) => design.bg.photo || f.key === 'photo' || f.key === 'color');
    props.replaceChildren(
      el('h2', { tabindex: '-1' }, 'Background'),
      ...(design.bg.photo && !choices.length ? [el('p', { class: 'admin-note', id: 'ds-no-photos' }, NO_PHOTOS)] : []),
      el('div', { class: 'ds-fields' }, ...fields.map((f) => fieldRow('bg', f))));
  }

  function add(what: string) {
    let made: Layer | null = null;
    if (!change(() => { made = addLayer(design, what, state.story.key, palette[2]); })) { status.textContent = FULL; return; }
    select((made as Layer | null)!.id, true);
    say(`Added ${layerName((made as Layer | null)!)}`);
  }
  function remove(id: number) {
    const at = design.layers.findIndex((l) => l.id === id);
    if (!change(() => removeLayer(design, id))) return;
    say('Deleted. Undo brings it back.');
    const next = design.layers[Math.min(at, design.layers.length - 1)];
    select(next?.id ?? null, true);
    if (!next) { show('add'); root.querySelector<HTMLElement>('[data-add="text"]')?.focus({ preventScroll: true }); }
  }
  function copy(id: number) {
    let made: Layer | null = null;
    change(() => { made = copyLayer(design, id); });
    if (made) { select((made as Layer).id, true); say('Copied'); } else status.textContent = FULL;
  }

  // ---------- add, ideas, templates, delete ----------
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
  tabs.add.panel.append(
    el('h2', {}, 'Add to the page'), el('div', { class: 'ds-row' }, addButton('Add words', 'text'), addButton('Add photo', 'photo'), addButton('Add phone screen', 'phone')),
    el('h2', {}, 'Shapes'), shapes, el('p', { class: 'admin-note' }, 'Drag anything on the design to move it. Pull its corner to change the size, and its top handle to turn it.'));
  tabs.ideas.panel.append(
    el('h2', {}, 'Start from an idea'), ideaList,
    el('h2', {}, 'Your templates'), templateList,
    el('label', { class: 'ds-field' }, 'Name a template', templateName), button('Save template', () => void saveTemplate(), 'cms-btn secondary', { id: 'ds-save-template' }));
  panel.append(el('details', { class: 'ds-delete' }, el('summary', {}, 'Delete this design'), el('label', { class: 'ds-check' }, deleteCheck, ' Yes, delete this design'),
    button('Delete design', () => {
      if (!deleteCheck.checked) { status.textContent = 'Tick “Yes, delete this design” first.'; return; }
      // An ordinary post, so the server's answer is an ordinary page.
      const form = el('form', { method: 'post', action: state.url });
      for (const [k, v] of Object.entries({ do: 'delete', sure: '1', version: String(version), page_user: String(state.user) })) form.append(el('input', { type: 'hidden', name: k, value: v }));
      document.body.append(form);
      leaving = true;
      form.submit();
    }, 'cms-btn danger', { id: 'ds-delete' })));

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
  /** Drawn again only when what they show has changed; choosing one just moves the mark, so it keeps the focus. */
  function drawIdeas() {
    ideaList.querySelectorAll<HTMLElement>('[data-idea]').forEach((b) => { if (b.dataset.idea === design.idea) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current'); });
    const key = JSON.stringify([palette, state.templates.map((t) => [t.id, t.name])]);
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
      root.style.setProperty('--ds-ratio', String(SIZES[size].w / SIZES[size].h));
      document.querySelectorAll('[data-size-choice]').forEach((a) => a.removeAttribute('aria-current'));
      link.setAttribute('aria-current', 'true');
      history.replaceState(null, '', `${state.url}?size=${size}`);
      draw();
      say(`${SIZES[size].label} size`);
    });
  }

  // ---------- pointer: move, size, turn ----------
  interface Drag { kind: 'move' | 'size' | 'turn'; id: number; pointer: number; x: number; y: number; start: Layer; moved: boolean; before: string; box: DOMRect; node: DOMRect; tall: number; fresh?: boolean }
  let drag: Drag | null = null;
  function begin(event: PointerEvent, kind: Drag['kind'], id: number) {
    const layer = design.layers.find((l) => l.id === id);
    const node = layerEl(id);
    if (drag || !layer || !node || event.button > 0) return;
    event.preventDefault();
    drag = { kind, id, pointer: event.pointerId, x: event.clientX, y: event.clientY, start: structuredClone(placed(layer, size)), moved: false, before: JSON.stringify(design), box: canvas().getBoundingClientRect(), node: node.getBoundingClientRect(), tall: node.offsetHeight };
    board.setPointerCapture(event.pointerId);
  }
  board.addEventListener('pointerdown', (event) => {
    if (drag) return;
    const target = event.target as HTMLElement;
    if (target === sizeHandle && chosen !== null) return begin(event, 'size', chosen);
    if (target === turnHandle && chosen !== null) return begin(event, 'turn', chosen);
    const hit = target.closest<HTMLElement>('[data-layer]');
    if (!hit) { if (chosen !== null) select(null); return; }
    const id = Number(hit.dataset.layer);
    // The panel changes when the finger lifts: its height moves the page, which would pull the layer from under it.
    const fresh = id !== chosen;
    if (fresh) { chosen = id; mark(); }
    layerEl(id)?.focus({ preventScroll: true });
    begin(event, 'move', id);
    const begun = drag as Drag | null;
    if (begun) begun.fresh = fresh; else if (fresh) select(id);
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
      if (s.r) {
        // A turned layer turns about its middle, which moves as it grows: the corner across from the handle stays put.
        restyle(node, placed(layer, size));
        const half = [s.w / 100 * box.width / 2, drag.tall / 2], now = [placed(layer, size).w / 100 * box.width / 2, node.offsetHeight / 2];
        const by = [now[0] - half[0], now[1] - half[1]];
        const middle = [s.x / 100 * box.width + half[0] + by[0] * Math.cos(a) - by[1] * Math.sin(a), s.y / 100 * box.height + half[1] + by[0] * Math.sin(a) + by[1] * Math.cos(a)];
        setPlace(layer, size, { x: (middle[0] - now[0]) / box.width * 100, y: (middle[1] - now[1]) / box.height * 100 });
      }
    } else {
      const cx = drag.node.left + drag.node.width / 2, cy = drag.node.top + drag.node.height / 2;
      let r = Math.atan2(event.clientY - cy, event.clientX - cx) * 180 / Math.PI + 90;
      if (r > 180) r -= 360;
      for (const at of [-180, -90, -45, 0, 45, 90, 180]) if (!event.altKey && Math.abs(r - at) < 4) r = at;
      setPlace(layer, size, { r: Math.round(r) });
    }
    // Only this layer is restyled while dragging, so the pointer is never lost.
    restyle(node, placed(layer, size));
    mark();
  });
  function restyle(node: HTMLElement, now: Layer) {
    node.style.cssText = layerStyle(now);
    if (now.type === 'text') node.querySelector<HTMLElement>('.ds-words')!.style.cssText = textStyle(now);
  }
  function endDrag(cancel: boolean) {
    const done = drag;
    if (!done) return;
    drag = null;
    if (board.hasPointerCapture(done.pointer)) board.releasePointerCapture(done.pointer);
    guideX.hidden = guideY.hidden = true;
    if (!done.moved) { if (done.fresh) select(done.id); return; }
    if (cancel) design = JSON.parse(done.before) as Design;
    else if (JSON.stringify(design) !== done.before) { past.push(done.before); future = []; lastKey = ''; say(done.kind === 'move' ? 'Moved' : done.kind === 'size' ? 'Size changed' : 'Turned'); }
    draw();
    if (done.fresh) select(done.id);
  }
  board.addEventListener('pointerup', (event) => { if (event.pointerId === drag?.pointer) endDrag(false); });
  board.addEventListener('pointercancel', (event) => { if (event.pointerId === drag?.pointer) endDrag(true); });

  // ---------- keyboard ----------
  holder.addEventListener('focusin', (event) => {
    const hit = (event.target as HTMLElement).closest<HTMLElement>('[data-layer]');
    if (hit && Number(hit.dataset.layer) !== chosen) select(Number(hit.dataset.layer));
  });
  document.addEventListener('keydown', (event) => {
    // While something is dragged only Escape means anything: it puts the layer back.
    if (drag) {
      event.preventDefault();
      if (event.key === 'Escape') { endDrag(true); say('Move cancelled.'); }
      return;
    }
    const target = event.target as HTMLElement;
    // Boxes for typing have their own undo; sliders, menus, ticks and colors don't.
    const typing = !!target.closest('textarea, input:not([type=range], [type=checkbox], [type=color])');
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') { event.preventDefault(); void save(); return; }
    if (typing) return;
    if ((event.ctrlKey || event.metaKey) && ['z', 'y'].includes(event.key.toLowerCase())) {
      event.preventDefault();
      if (event.shiftKey || event.key.toLowerCase() === 'y') redo(); else undo();
      return;
    }
    const on = target.closest<HTMLElement>('.ds-holder [data-layer]');
    if (on && chosen === null && /^(Arrow|Delete|Backspace|Enter)/.test(event.key)) select(Number(on.dataset.layer));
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
    else if (event.key === 'Escape') { event.preventDefault(); select(null); }
    else if (event.key === 'Enter') { event.preventDefault(); props.querySelector<HTMLElement>('input, textarea, select')?.focus(); }
  });

  // ---------- saving ----------
  async function post(fields: Record<string, string>): Promise<{ ok: boolean; message: string; status: number; version?: number; id?: number; dropped?: string[] }> {
    const body = new FormData();
    for (const [k, v] of Object.entries({ ...fields, page_user: String(state.user), version: String(version) })) body.set(k, v);
    // A save that hangs must not leave the button waiting for ever. (A lost answer is no harm: the server knows its own data.)
    const stop = new AbortController();
    const timer = window.setTimeout(() => stop.abort(), 30_000);
    try {
      const res = await fetch(state.url, { method: 'POST', body, headers: { Accept: 'application/json' }, redirect: 'manual', signal: stop.signal });
      // Only the app's own answer is proof of anything: a proxy page or a sign-in redirect is "could not save".
      const json = await res.json() as { ok?: unknown; message?: unknown; version?: number; id?: number; dropped?: string[] };
      if (typeof json.ok !== 'boolean') throw new Error('not ours');
      return { ok: json.ok, message: String(json.message ?? ''), status: res.status, version: json.version, id: json.id, dropped: Array.isArray(json.dropped) ? json.dropped : undefined };
    } catch {
      return { ok: false, message: 'Could not save. Check your connection, or sign in again in a new tab, then press Save. What you have here is kept.', status: 0 };
    } finally {
      window.clearTimeout(timer);
    }
  }
  function showError(message: string, status409: boolean) {
    status.replaceChildren(el('span', { class: 'ds-warn' }, message), ...(status409 ? [' ', el('a', { href: `${state.url}?size=${size}`, target: '_blank', rel: 'noopener' }, 'Open the latest version')] : []));
  }
  // "Use the story's words in the design": here it is an ordinary change that can be undone, saved with Save.
  const oldWordsForm = document.getElementById('ds-old-words');
  oldWordsForm?.addEventListener('submit', (event) => {
    event.preventDefault();
    use(withStoryWords(design, state.story), 'The story’s words');
    oldWordsForm.hidden = true;
    nameInput.focus();
    status.textContent = 'The design has the story’s words now. Press Save design to keep them.';
  });
  async function save() {
    if (saving) return;
    saving = true;
    off(saveButton, true);
    let sent = JSON.stringify([design, nameInput.value]);
    status.textContent = 'Saving…';
    const answer = await post({ do: 'save', data: JSON.stringify(design), name: nameInput.value });
    saving = false;
    off(saveButton, false);
    if (answer.ok) {
      version = answer.version!;
      if (answer.dropped?.length) {
        // The server took these photos out: they are not in the story any more. The same is done here, so both agree.
        const was = JSON.parse(sent) as [Design, string];
        sent = JSON.stringify([withoutKeys(was[0], answer.dropped), was[1]]);
        design = withoutKeys(design, answer.dropped);
        choices = choices.filter(([key]) => !answer.dropped!.includes(key));
        keepFocus(draw);
      }
      saved = sent;
      void keepSmallCopy(version);
      status.textContent = answer.dropped?.length ? answer.message : dirty() ? 'Saved. You have changed it since.' : 'Design saved.';
    } else showError(answer.message, answer.status === 409);
  }
  /** The picture the dashboard's lists and the newsletter use (issue #274); JPEG, which every mail app shows. Without it they draw the design, so a failure says nothing. */
  async function keepSmallCopy(of: number) {
    try {
      const page = pageSource();
      if (!page) return;
      const source = page.source();
      let blob = await toBlob(await drawDesign(source, 'wide', 1200), 'image/jpeg', 0.85);
      if (blob.size > 400_000) blob = await toBlob(await drawDesign(source, 'wide', 1000), 'image/jpeg', 0.7);
      // A later change or save makes this one out of date.
      if (version !== of || dirty()) return;
      const body = new FormData();
      body.set('do', 'thumb');
      body.set('version', String(of));
      body.set('from', page.from);
      body.set('page_user', String(state.user));
      body.set('thumb', blob, 'small');
      await fetch(state.url, { method: 'POST', body, headers: { Accept: 'application/json' } });
    } catch { /* the list draws it instead */ }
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
    keepFocus(drawIdeas);
    status.textContent = `Template saved.${dirty() ? ' The design itself is not saved yet.' : ''}`;
  }
  nameInput.addEventListener('input', () => { status.textContent = dirty() ? 'Not saved yet.' : 'Saved.'; });
  window.addEventListener('beforeunload', (event) => { if (!leaving && dirty()) event.preventDefault(); });

  // ---------- room ----------
  // Beside the panel, the design is as large as the window lets it be seen whole; over it (narrow windows) CSS gives it half.
  function measure() {
    root.style.setProperty('--ds-above', `${Math.round(sizeRow.getBoundingClientRect().bottom + window.scrollY + 12 + legibility.offsetHeight + 16)}px`);
    fits();
    mark();
    contrastLine();
  }
  /** The panel follows the page only while all of it can be seen; what stays on top is kept clear of the focus. */
  function fits() {
    root.toggleAttribute('data-panel-fits', panel.offsetHeight + 24 <= window.innerHeight);
    const over = getComputedStyle(root).getPropertyValue('--ds-stacked').trim() === '1' && getComputedStyle(stage).position === 'sticky';
    document.documentElement.style.scrollPaddingTop = `${over ? stage.offsetHeight + 12 : tabList.offsetHeight + 12}px`;
    // With an on-screen keyboard up, half of what is left.
    const seen = window.visualViewport?.height ?? window.innerHeight;
    if (over && seen < document.documentElement.clientHeight * 0.75) root.style.setProperty('--ds-half', `${Math.max(110, Math.round(seen * 0.45 - 48))}px`);
    else root.style.removeProperty('--ds-half');
  }
  window.addEventListener('resize', measure);
  window.visualViewport?.addEventListener('resize', fits);
  new ResizeObserver(() => { fits(); mark(); }).observe(panel);
  new ResizeObserver(() => { fits(); mark(); }).observe(board);

  setDesignSource(() => ({ design, size }));
  draw();
  measure();
  void document.fonts.ready.then(measure);
  // The colors come from the story's first photo once it has loaded.
  const first = src(state.story.key);
  if (first) {
    const picture = new Image();
    picture.addEventListener('load', () => { palette = readColors(picture) ?? palette; keepFocus(() => { drawIdeas(); if (!drag) drawProps(); }); });
    picture.src = first;
  }
}
