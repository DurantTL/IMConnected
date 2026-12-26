// The newsletter builder in the browser (issue #275). The form's own fields are the edition; this keeps a model of it,
// redraws the block cards after a change, previews the generator's real output, keeps undo, makes the email copies of
// pictures and saves with one button. Without it every button of the page posts the form instead.
import { LIMITS, NO_PIC, applyOp, dataFromForm, nextId, newBlock, readData, serializeData, type Block, type EditionData, type Pic } from '../lib/newsletter-data';
import { byteSize, checklist, emailHtml, esc, type EmailContext } from '../lib/newsletter-email';
import { blocksHtml, type FieldContext, type PictureChoice } from '../lib/newsletter-fields';

type Card = NonNullable<FieldContext['stories'][string]>;
interface PageData {
  id: number; user: number; readOnly: boolean; data: EditionData; cards: Record<string, Card | null>; choices: PictureChoice[];
  social: { label: string; url: string }[]; pictures: string; site: string; orgName: string; publisher: string; email: string; month: string;
  groups: Record<string, string>; dirty: boolean;
}

const META = ['name', 'subject', 'preview', 'group', 'issue'] as const;

function start(form: HTMLFormElement, page: PageData): void {
  const $ = <T extends Element>(q: string) => document.querySelector<T>(q);
  const list = $<HTMLOListElement>('#nl-blocks')!;
  const frame = $<HTMLIFrameElement>('#nl-frame')!;
  const desk = $<HTMLElement>('[data-desk]')!;
  const live = $<HTMLElement>('#nl-live')!;
  const status = $<HTMLElement>('[data-status]')!;
  const version = form.elements.namedItem('version') as HTMLInputElement;
  const control = (name: string) => form.elements.namedItem(name) as HTMLInputElement | null;
  let model: EditionData = page.data;
  let busy = 0;
  let leaving = false;
  const say = (text: string) => { live.textContent = ''; requestAnimationFrame(() => { live.textContent = text; }); };
  const note = (text: string) => { status.textContent = text; say(text); };

  // ---------- reading and writing the form ----------
  const meta = () => Object.fromEntries(META.map((k) => [k, control(k)?.value ?? ''])) as Record<(typeof META)[number], string>;
  const read = (): EditionData => {
    const raw = dataFromForm(new FormData(form), model) as object;
    const { newer: _newer, ...data } = readData(JSON.stringify({ v: 1, ...raw }));
    return data;
  };
  function writeSettings(): void {
    const s = model.settings;
    for (const [name, value] of Object.entries({ s_look: s.look, s_style: s.style, s_font: s.font, s_color: s.color, s_button: s.button, s_shape: s.shape })) { const el = control(name); if (el) el.value = value; }
    if (control('s_lead')) control('s_lead')!.checked = s.lead;
    if (control('s_photos')) control('s_photos')!.checked = s.photos;
  }

  // ---------- history ----------
  const snapshot = () => JSON.stringify({ meta: meta(), data: serializeData(model) });
  let history = [snapshot()], at = 0;
  let saved = page.dirty ? '' : history[0];
  const dirty = () => snapshot() !== saved;
  const buttons = () => {
    $<HTMLButtonElement>('[data-undo]')!.disabled = page.readOnly || at === 0;
    $<HTMLButtonElement>('[data-redo]')!.disabled = page.readOnly || at >= history.length - 1;
  };
  function record(): void {
    const now = snapshot();
    if (now === history[at]) return;
    history = [...history.slice(Math.max(0, at - 98), at + 1), now];
    at = history.length - 1;
    buttons();
    if (dirty()) status.textContent = 'Not saved.';
  }
  let pending = 0;
  const flush = () => { if (pending) { clearTimeout(pending); pending = 0; record(); } };
  const later = () => { clearTimeout(pending); pending = window.setTimeout(() => { pending = 0; record(); }, 600); };
  function step(by: number): void {
    flush();
    if (at + by < 0 || at + by >= history.length) return;
    at += by;
    const s = JSON.parse(history[at]) as { meta: Record<string, string>; data: string };
    const { newer: _newer, ...data } = readData(s.data);
    model = data;
    for (const k of META) { const el = control(k); if (el) el.value = s.meta[k]; }
    writeSettings();
    draw();
    buttons();
    note(by < 0 ? 'Undone.' : 'Redone.');
    status.textContent = dirty() ? 'Not saved.' : 'Saved.';
  }

  // ---------- drawing ----------
  const fieldContext = (): FieldContext => ({ pictures: page.pictures, stories: page.cards, choices: page.choices, readOnly: page.readOnly });
  const emailCtx = (): EmailContext => ({
    site: page.site, pictures: page.pictures, orgName: page.orgName, publisher: page.publisher, email: page.email, month: page.month,
    group: page.groups[control('group')?.value ?? ''] ?? '', stories: page.cards,
  });
  let timer = 0;
  const preview = () => { clearTimeout(timer); timer = window.setTimeout(showPreview, 150); };
  function showPreview(): void {
    const doc = { subject: control('subject')!.value.trim(), preview: control('preview')!.value.trim(), data: model };
    const ctx = emailCtx();
    frame.srcdoc = emailHtml(doc, ctx).replace('<head>', '<head><base target="_blank">');
    const checks = checklist(doc, ctx, byteSize(emailHtml(doc, { ...ctx, pictures: `${page.site}/media/newsletters/` })));
    $('#nl-checks')!.innerHTML = '<h3>Before you use it</h3>' + (checks.length
      ? `<ul>${checks.map((c) => `<li>${c.block ? `<a href="#b${c.block}">${esc(c.text)}</a>` : esc(c.text)}</li>`).join('')}</ul>`
      : '<p>Nothing to put right.</p>');
    $('[data-pv-subject]')!.textContent = doc.subject || 'No subject yet';
    $('[data-pv-preview]')!.textContent = doc.preview;
  }
  function fit(): void {
    const width = frame.classList.contains('nl-phone') ? 375 : 640;
    const scale = Math.min(1, desk.clientWidth / width);
    const height = frame.contentDocument?.body?.offsetHeight || 700;
    frame.style.width = `${width}px`;
    frame.style.height = `${Math.max(320, height + 4)}px`;
    frame.style.transform = `scale(${scale})`;
    frame.style.marginLeft = `${Math.max(0, (desk.clientWidth - width * scale) / 2)}px`;
    desk.style.height = `${Math.max(320, height + 4) * scale}px`;
  }
  frame.addEventListener('load', () => { fit(); for (const img of frame.contentDocument?.images ?? []) img.addEventListener('load', fit); });
  new ResizeObserver(() => fit()).observe($('.nl-preview')!);

  function draw(): void {
    const open = new Set([...list.querySelectorAll<HTMLDetailsElement>('details[open]')].map((d) => d.dataset.keep));
    list.innerHTML = blocksHtml(model, fieldContext());
    for (const d of list.querySelectorAll<HTMLDetailsElement>('details')) d.open = open.has(d.dataset.keep);
    for (const b of list.querySelectorAll<HTMLElement>('[data-drag]')) b.hidden = page.readOnly;
    $<HTMLElement>('[data-none]')?.toggleAttribute('hidden', model.blocks.length > 0);
    const used = new Set(model.blocks.map((b) => b.slug).filter(Boolean));
    for (const li of document.querySelectorAll<HTMLElement>('[data-story]')) {
      const button = li.querySelector('button')!;
      const has = used.has(li.dataset.story!);
      button.disabled = has || page.readOnly;
      button.firstChild!.textContent = has ? 'Added' : 'Add';
    }
    preview();
  }

  // ---------- pictures ----------
  const RATIO = { wide: 9 / 16, square: 1 } as const;
  async function upload(canvas: HTMLCanvasElement, png: boolean): Promise<{ file: string; width: number; height: number }> {
    const blobOf = (type: string) => new Promise<Blob | null>((done) => canvas.toBlob(done, type, 0.86));
    let blob = png ? await blobOf('image/png') : null;
    if (!blob || blob.size > 1_500_000) blob = await blobOf('image/jpeg');
    if (!blob) throw new Error('The picture could not be prepared.');
    const body = new FormData();
    body.set('page_user', String(page.user));
    body.set('file', blob, blob.type === 'image/png' ? 'copy.png' : 'copy.jpg');
    const res = await fetch('/api/admin/newsletters/pictures', { method: 'POST', body, headers: { Accept: 'application/json' } });
    const out = await res.json().catch(() => null) as { ok?: boolean; message?: string; file: string; width: number; height: number } | null;
    if (!out?.ok) throw new Error(out?.message ?? 'The picture could not be uploaded.');
    return out;
  }
  /** At most 1200 pixels wide, cut around the middle to `ratio` when given. Only the copy is re-encoded. */
  async function redraw(source: Blob, ratio = 0) {
    const image = await createImageBitmap(source).catch(() => { throw new Error('This browser can’t open that picture.'); });
    let sw = image.width, sh = image.height;
    if (ratio && sh / sw > ratio) sh = Math.round(sw * ratio); else if (ratio) sw = Math.round(sh / ratio);
    const width = Math.min(1200, sw);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = Math.max(1, Math.round((sh * width) / sw));
    const g = canvas.getContext('2d')!;
    const png = source.type === 'image/png';
    if (!png) { g.fillStyle = '#ffffff'; g.fillRect(0, 0, canvas.width, canvas.height); }
    g.drawImage(image, (image.width - sw) / 2, (image.height - sh) / 2, sw, sh, 0, 0, canvas.width, canvas.height);
    image.close();
    return upload(canvas, png);
  }
  const fetchBlob = async (src: string) => { const res = await fetch(src); if (!res.ok) throw new Error('That photo is not available.'); return res.blob(); };
  const shaped = (type: Block['type']) => type === 'story' || type === 'picture' || type === 'video';
  const wantedRatio = (b: Block): number => (shaped(b.type) && model.settings.shape !== 'original' ? RATIO[model.settings.shape] : 0);
  async function cut(b: Block, pic: Pic): Promise<Pic> {
    const ratio = wantedRatio(b);
    const full = await fetchBlob(page.pictures + pic.full);
    if (!ratio) {
      const size = await createImageBitmap(full);
      return { ...pic, file: pic.full, w: Math.min(1200, size.width), h: Math.round((size.height * Math.min(1200, size.width)) / size.width) };
    }
    const out = await redraw(full, ratio);
    return { ...pic, file: out.file, w: out.width, h: out.height };
  }
  const put = (id: number, change: Partial<Block>) => { model = { ...model, blocks: model.blocks.map((b) => (b.id === id ? { ...b, ...change } : b)) }; };
  async function working(run: () => Promise<void>): Promise<void> {
    busy++;
    try { await run(); } catch (err) { note(err instanceof Error ? err.message : 'The picture could not be prepared.'); } finally { busy--; }
  }
  /** Make block `id`'s copy from a photo or file, then draw. */
  const makePicture = (id: number, from: string, source: () => Promise<Blob>) => working(async () => {
    note('Preparing the picture…');
    const out = await redraw(await source());
    const block = model.blocks.find((b) => b.id === id);
    if (!block) return;
    const pic = { full: out.file, file: out.file, w: out.width, h: out.height, from };
    put(id, { pic: wantedRatio(block) ? await cut(block, pic) : pic });
    record(); draw();
    note('The picture is ready.');
  });
  /** Copies not made yet (a WebP or AVIF photo) and copies not cut to the chosen shape. */
  async function ensurePictures(): Promise<void> {
    for (const b of [...model.blocks]) {
      if (b.type === 'story' && !b.pic.file && b.pic.from && model.settings.photos) {
        const src = page.cards[b.slug]?.photos.find((p) => p.from === b.pic.from)?.src;
        if (src) await makePicture(b.id, b.pic.from, () => fetchBlob(src));
        continue;
      }
      if (!b.pic.file || !shaped(b.type)) continue;
      const ratio = wantedRatio(b);
      if (ratio ? Math.abs(b.pic.h / b.pic.w - ratio) > 0.01 : b.pic.file !== b.pic.full) await working(async () => { put(b.id, { pic: await cut(b, b.pic) }); record(); draw(); });
    }
  }

  // ---------- changes ----------
  function focusBlock(id: number, value?: string): void {
    const li = list.querySelector<HTMLElement>(`#b${id}`);
    if (!li) return;
    const target = value ? li.querySelector<HTMLButtonElement>(`button[value="${value}"]:not(:disabled)`) : null;
    (target ?? li.querySelector<HTMLElement>('input:not([type=hidden]), textarea, select, button:not([hidden]):not(:disabled)'))?.focus({ preventScroll: true });
    (target ?? li).scrollIntoView({ block: 'nearest' });
  }
  function change(op: string): void {
    flush();
    model = read();
    const before = model;
    const [what, arg] = op.split(':');
    model = applyOp(model, op);
    if (model === before) { if (what === 'add') note(`An edition can have ${LIMITS.blocks} blocks.`); return; }
    if (op === 'add:social') model.blocks.at(-1)!.links = page.social;
    if (what === 'look' || what === 'site') writeSettings();
    record(); draw();
    if (what === 'add') { focusBlock(model.blocks.at(-1)!.id); note('Block added.'); }
    else if (what === 'remove') { note('Block removed. Undo brings it back.'); (list.querySelector<HTMLElement>('button[value^="remove:"]') ?? $<HTMLElement>('[data-undo]'))?.focus(); }
    else if (what === 'up' || what === 'down') { focusBlock(Number(arg), op); note(`Moved ${what}. Now block ${model.blocks.findIndex((b) => b.id === Number(arg)) + 1} of ${model.blocks.length}.`); }
    else if (what === 'copy') { focusBlock(nextId(before.blocks)); note('Block copied.'); }
    else if (what === 'look') { note('Look applied.'); void ensurePictures(); }
  }
  function addStory(slug: string): void {
    const card = page.cards[slug];
    if (!card) return;
    flush();
    model = read();
    if (model.blocks.length >= LIMITS.blocks) return note(`An edition can have ${LIMITS.blocks} blocks.`);
    const id = nextId(model.blocks);
    const photo = card.photos[0];
    model = { ...model, blocks: [...model.blocks, { ...newBlock('story', id), slug, pic: { ...NO_PIC, from: photo?.from ?? '' } }] };
    record(); draw();
    note(`${card.title} added.`);
    if (photo) void makePicture(id, photo.from, () => fetchBlob(photo.src));
  }

  async function save(to?: 'done' | 'open'): Promise<boolean> {
    flush();
    model = read();
    if (busy) { note('A picture is still being prepared. Press Save again in a moment.'); return false; }
    const sending = snapshot();
    const body = new FormData();
    body.set('page_user', String(page.user));
    body.set('version', version.value);
    for (const [k, v] of Object.entries(meta())) body.set(k, v);
    body.set('status', to ?? $<HTMLElement>('[data-state]')?.dataset.state ?? currentStatus);
    body.set('data', serializeData(model));
    note('Saving…');
    try {
      const res = await fetch(`/api/admin/newsletters/${page.id}/save`, { method: 'POST', body, headers: { Accept: 'application/json' } });
      const out = await res.json().catch(() => null) as { ok?: boolean; version?: number; message?: string } | null;
      // Only the app's own answer is proof; anything else leaves the edition unsaved.
      if (!out?.ok) {
        note(out?.message ?? 'Could not save. You may have been signed out; sign in again in a new tab, then press Save.');
        if (res.status === 409) status.innerHTML = `${esc(out?.message ?? 'Not saved.')} <a href="/admin/newsletters/${page.id}" target="_blank" rel="noopener">Open the newest version in a new tab</a>`;
        return false;
      }
      version.value = String(out.version);
      saved = sending;
      if (to) currentStatus = to;
      note('Saved.');
      return true;
    } catch {
      note('Could not save. Check the connection, then press Save again.');
      return false;
    }
  }
  let currentStatus = document.querySelector<HTMLButtonElement>('button[name=do][value=open]') ? 'done' : 'open';
  /** Save, then let the page post itself for what only the server does. */
  async function thenPost(action: string): Promise<void> {
    if (dirty() && !(await save())) return;
    leaving = true;
    const hidden = Object.assign(document.createElement('input'), { type: 'hidden', name: 'do', value: action });
    form.append(hidden);
    form.submit();
  }

  form.addEventListener('submit', (e) => {
    const action = (e.submitter as HTMLButtonElement | null)?.value ?? 'save';
    e.preventDefault();
    if (page.readOnly) return action === 'duplicate' ? void thenPost(action) : undefined;
    if (action === 'save') void save();
    else if (action === 'done' || action === 'open') void save(action).then((ok) => { if (ok) { leaving = true; location.assign(`/admin/newsletters/${page.id}?n=saved`); } });
    else if (action === 'duplicate' || action === 'add-url') void thenPost(action);
    else if (action.startsWith('add-story:')) addStory(action.slice('add-story:'.length));
    else change(action);
  });
  list.addEventListener('change', (e) => {
    const el = e.target as HTMLInputElement | HTMLSelectElement;
    const id = Number(el.closest<HTMLElement>('[data-block]')?.dataset.block);
    if (el.matches('[data-upload]')) {
      const file = (el as HTMLInputElement).files?.[0];
      if (file) void makePicture(id, 'upload', () => Promise.resolve(file));
      el.value = '';
    } else if (el.matches('[data-source]') && el.value) {
      const from = el.value;
      const choice = page.choices.find((c) => c.from === from);
      el.value = '';
      if (choice) void makePicture(id, from, () => fetchBlob(choice.src));
    }
  });
  form.addEventListener('input', (e) => {
    const el = e.target as HTMLInputElement;
    if (el.matches('[data-source], [data-upload]') || el.id === 'nl-find' || el.id === 'nl-from' || el.name === 'url' && el.id === 'nl-url') return;
    // Choosing a color turns "own color" on.
    if (el.dataset.turns) control(el.dataset.turns)!.checked = true;
    if (el.name.startsWith('s_') && control('s_look') && ['s_style', 's_font', 's_lead'].includes(el.name)) control('s_look')!.value = '';
    model = read();
    later();
    preview();
    if (dirty()) status.textContent = 'Not saved.';
    if (el.name === 's_shape') void ensurePictures();
  });

  // ---------- drag, and the arrow keys on the handle ----------
  let dragging: { id: number; to: number } | null = null;
  const rows = () => [...list.querySelectorAll<HTMLElement>(':scope > li')];
  const mark = () => rows().forEach((li, i) => {
    li.classList.toggle('nl-lifted', Number(li.dataset.block) === dragging?.id);
    li.classList.toggle('nl-before', dragging?.to === i);
    li.classList.toggle('nl-after', !!dragging && dragging.to === rows().length && i === rows().length - 1);
  });
  list.addEventListener('pointerdown', (e) => {
    const handle = (e.target as Element).closest<HTMLElement>('[data-drag]');
    if (!handle || e.button !== 0) return;
    e.preventDefault();
    handle.focus();
    handle.setPointerCapture(e.pointerId);
    dragging = { id: Number(handle.closest<HTMLElement>('[data-block]')!.dataset.block), to: -1 };
    mark();
  });
  let pointerY = 0, frameId = 0;
  const aim = () => {
    if (!dragging) return;
    const items = rows();
    const found = items.findIndex((li) => { const box = li.getBoundingClientRect(); return pointerY < box.top + box.height / 2; });
    dragging.to = found < 0 ? items.length : found;
    mark();
  };
  // The page keeps scrolling while the pointer is held near the top or bottom, so a block can travel any distance.
  const scroll = () => {
    if (!dragging) return;
    if (pointerY < 90) scrollBy({ top: -14, behavior: 'instant' }); else if (pointerY > innerHeight - 80) scrollBy({ top: 14, behavior: 'instant' });
    aim();
    frameId = requestAnimationFrame(scroll);
  };
  list.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    pointerY = e.clientY;
    aim();
    if (!frameId) frameId = requestAnimationFrame(scroll);
  });
  const drop = (move: boolean) => {
    if (!dragging) return;
    const { id, to } = dragging;
    dragging = null;
    cancelAnimationFrame(frameId);
    frameId = 0;
    mark();
    const from = model.blocks.findIndex((b) => b.id === id);
    const place = to > from ? to - 1 : to;
    if (move && to >= 0 && place !== from) { change(`move:${id}:${place}`); note(`Moved. Now block ${place + 1} of ${model.blocks.length}.`); }
    list.querySelector<HTMLElement>(`#b${id} [data-drag]`)?.focus({ preventScroll: true });
  };
  list.addEventListener('pointerup', () => drop(true));
  list.addEventListener('pointercancel', () => drop(false));
  list.addEventListener('keydown', (e) => {
    const handle = (e.target as Element).closest('[data-drag]');
    if (e.key === 'Escape') return drop(false);
    if (!handle || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
    e.preventDefault();
    const id = Number(handle.closest<HTMLElement>('[data-block]')!.dataset.block);
    change(`${e.key === 'ArrowUp' ? 'up' : 'down'}:${id}`);
    list.querySelector<HTMLElement>(`#b${id} [data-drag]`)?.focus();
  });

  // ---------- the rest ----------
  $('[data-undo]')!.addEventListener('click', () => step(-1));
  $('[data-redo]')!.addEventListener('click', () => step(1));
  document.addEventListener('keydown', (e) => {
    const typing = (e.target as Element).matches('input:not([type=checkbox]):not([type=radio]), textarea');
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    if (e.key.toLowerCase() === 's') { e.preventDefault(); void save(); }
    else if (!typing && e.key.toLowerCase() === 'z') { e.preventDefault(); step(e.shiftKey ? 1 : -1); }
    else if (!typing && e.key.toLowerCase() === 'y') { e.preventDefault(); step(1); }
  });
  addEventListener('beforeunload', (e) => { if (!leaving && !page.readOnly && (dirty() || busy)) { e.preventDefault(); e.returnValue = ''; } });
  for (const el of document.querySelectorAll<HTMLElement>('[data-undo], [data-redo], [data-copy], [data-filter]')) el.hidden = false;

  for (const button of document.querySelectorAll<HTMLButtonElement>('[data-copy]')) button.addEventListener('click', async () => {
    if (dirty()) return note('Save first, so the copy has your changes and its pictures can be seen.');
    try {
      const res = await fetch(`/api/admin/newsletters/${page.id}/export?as=${button.dataset.copy}`);
      if (!res.ok) throw new Error();
      await navigator.clipboard.writeText(await res.text());
      note(button.dataset.copy === 'html' ? 'HTML copied. Your email service must fill the unsubscribe link and postal address.' : 'Plain text copied.');
    } catch { note('Could not copy. Use Download or “See the code” instead.'); }
  });
  for (const link of document.querySelectorAll('[data-export]')) link.addEventListener('click', (e) => {
    if (dirty()) { e.preventDefault(); note('Save first, so the file has your changes and its pictures can be seen.'); }
  });
  for (const link of document.querySelectorAll<HTMLAnchorElement>('[data-view]')) link.addEventListener('click', (e) => {
    e.preventDefault();
    const phone = link.dataset.view === 'phone';
    frame.className = phone ? 'nl-phone' : 'nl-computer';
    for (const other of document.querySelectorAll('[data-view]')) other.toggleAttribute('aria-current', other === link);
    link.setAttribute('aria-current', 'true');
    fit();
    say(phone ? 'Phone preview.' : 'Computer preview.');
  });
  const filter = () => {
    const words = $<HTMLInputElement>('#nl-find')!.value.trim().toLowerCase();
    const group = $<HTMLSelectElement>('#nl-from')?.value ?? '';
    for (const li of document.querySelectorAll<HTMLElement>('[data-story]')) li.hidden = !li.dataset.words!.includes(words) || (!!group && li.dataset.group !== group);
  };
  $('#nl-find')!.addEventListener('input', filter);
  $('#nl-from')?.addEventListener('change', filter);
  // Enter in these two does what their neighbours do, not a save.
  $('#nl-find')!.addEventListener('keydown', (e) => { if ((e as KeyboardEvent).key === 'Enter') e.preventDefault(); });
  $('#nl-url')!.addEventListener('keydown', (e) => { if ((e as KeyboardEvent).key === 'Enter') { e.preventDefault(); void thenPost('add-url'); } });

  // Add, Design and Send as tabs; without JavaScript they are one after another.
  const tabs = $<HTMLElement>('.nl-tabs')!;
  const panels = [...document.querySelectorAll<HTMLElement>('.nl-panel')];
  const KEY = `imc.newsletter.tab.${page.user}`;
  const show = (name: string) => {
    for (const panel of panels) panel.hidden = panel.dataset.tab !== name;
    for (const tab of tabs.querySelectorAll('button')) { const on = tab.dataset.tab === name; tab.setAttribute('aria-selected', String(on)); tab.tabIndex = on ? 0 : -1; }
    try { sessionStorage.setItem(KEY, name); } catch { /* not remembered */ }
  };
  for (const panel of panels) {
    const name = panel.dataset.tab!;
    const tab = Object.assign(document.createElement('button'), { type: 'button', textContent: name, id: `nl-tab-${name}` });
    tab.dataset.tab = name;
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-controls', `nl-panel-${name}`);
    panel.id = `nl-panel-${name}`;
    panel.setAttribute('role', 'tabpanel');
    panel.setAttribute('aria-labelledby', tab.id);
    tab.addEventListener('click', () => show(name));
    tabs.append(tab);
  }
  tabs.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const all = [...tabs.querySelectorAll('button')];
    const next = all[(all.indexOf(e.target as HTMLButtonElement) + (e.key === 'ArrowRight' ? 1 : all.length - 1)) % all.length];
    next.focus(); next.click();
  });
  tabs.hidden = false;
  let tab = 'Add';
  try { tab = sessionStorage.getItem(KEY) || 'Add'; } catch { /* the first */ }
  show(panels.some((p) => p.dataset.tab === tab) ? tab : 'Add');

  for (const b of list.querySelectorAll<HTMLElement>('[data-drag]')) b.hidden = page.readOnly;
  buttons();
  showPreview();
  fit();
  form.dataset.ready = 'true';
  if (!page.readOnly) void ensurePictures().then(() => { if (dirty() && !page.dirty) note('Pictures were made ready for email. Save to keep them.'); });
}

const form = document.querySelector<HTMLFormElement>('form[data-builder]');
const data = document.getElementById('nl-data');
if (form && data) start(form, JSON.parse(data.textContent!) as PageData);
