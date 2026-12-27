// The newsletter builder in the browser (issue #275). The form's own fields are the edition; this keeps a model of it,
// redraws the block cards after a change, previews the generator's real output, keeps undo, makes the email copies of
// pictures and saves with one button. Without it every button of the page posts the form instead.
import {
  LIMITS, NO_PIC, PICTURE_WIDTH, TYPE_NAMES, applyOp, dataFromForm, nextId, newBlock, readData, serializeData, withBlock,
  type Block, type EditionData, type Pic,
} from '../lib/newsletter-data';
import { byteSize, checklist, emailHtml, esc, lookSamples, type EmailContext } from '../lib/newsletter-email';
import { keptHtml, blocksHtml, shotHtml, trayCount, trayHtml, type FieldContext, type PictureChoice, type TrayStory } from '../lib/newsletter-fields';

type Card = NonNullable<FieldContext['stories'][string]> & TrayStory;
interface PageData {
  id: number; user: number; readOnly: boolean; data: EditionData; cards: Record<string, Card | null>; choices: PictureChoice[]; designs: PictureChoice[];
  social: { label: string; url: string }[]; pictures: string; site: string; orgName: string; publisher: string; email: string; lang: string;
  tray: { page: number; pages: number }; groups: Record<string, string>; dirty: boolean;
}

const META = ['name', 'subject', 'preview', 'group', 'issue', 'date'] as const;
type Field = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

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
  /** The highest number a block was ever given here. Undo doesn't lower it, so work under way for a removed block finds nothing. */
  let high = nextId(model);
  const use = (data: EditionData): void => { high = Math.max(high, nextId(data)); model = { ...data, next: high }; };
  let busy = 0;
  let leaving = false;
  const say = (text: string) => { live.textContent = ''; requestAnimationFrame(() => { live.textContent = text; }); };
  const note = (text: string) => { status.textContent = text; say(text); };

  // ---------- reading and writing the form ----------
  const meta = () => Object.fromEntries(META.map((k) => [k, control(k)?.value ?? ''])) as Record<(typeof META)[number], string>;
  const plain = (json: string): EditionData => { const { newer: _newer, ...data } = readData(json); return data; };
  const read = (): void => use(plain(JSON.stringify({ v: 1, ...(dataFromForm(new FormData(form), model) as object) })));
  let sampled = '';
  function writeSettings(): void {
    const s = model.settings;
    for (const [name, value] of Object.entries({ s_look: s.look, s_style: s.style, s_font: s.font, s_color: s.color, s_accent: s.accent, s_button: s.button, s_shape: s.shape })) { const el = control(name); if (el) el.value = value; }
    for (const [name, on] of Object.entries({ s_lead: s.lead, s_photos: s.photos, s_own: s.own })) { const el = control(name); if (el) el.checked = on; }
    showLooks();
  }
  /** Which look is worn, and the samples in the colors they would have. */
  function showLooks(): void {
    const s = model.settings;
    for (const button of document.querySelectorAll('[data-look]')) button.setAttribute('aria-pressed', String(button.getAttribute('data-look') === s.look));
    const now = s.own ? s.color + s.accent : '';
    if (now === sampled) return;
    sampled = now;
    const samples = lookSamples(s, page.orgName);
    for (const el of document.querySelectorAll<HTMLIFrameElement>('[data-sample]')) el.srcdoc = samples[el.dataset.sample!];
  }
  sampled = model.settings.own ? model.settings.color + model.settings.accent : '';

  // ---------- history ----------
  const words = (data: EditionData) => serializeData({ ...data, next: 1 });
  const snapshot = () => JSON.stringify({ meta: meta(), data: words(model) });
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
    use(plain(s.data));
    for (const k of META) { const el = control(k); if (el) el.value = s.meta[k]; }
    writeSettings();
    draw();
    buttons();
    note(by < 0 ? 'Undone.' : 'Redone.');
    status.textContent = dirty() ? 'Not saved.' : 'Saved.';
    void ensurePictures();
  }

  // ---------- drawing ----------
  const fieldContext = (): FieldContext => ({ pictures: page.pictures, stories: page.cards, choices: page.choices, designs: page.designs, readOnly: page.readOnly });
  const emailCtx = (): EmailContext => ({
    site: page.site, pictures: page.pictures, orgName: page.orgName, publisher: page.publisher, email: page.email, lang: page.lang,
    month: control('date')?.value.trim() ?? '', group: page.groups[control('group')?.value ?? ''] ?? '', stories: page.cards,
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
    desk.style.overflow = 'hidden'; // sized to the whole email, so there is nothing to scroll
    desk.style.height = `${Math.max(320, height + 4) * scale}px`;
  }
  frame.addEventListener('load', () => { fit(); for (const img of frame.contentDocument?.images ?? []) img.addEventListener('load', fit); });
  new ResizeObserver(() => fit()).observe($('.nl-preview')!);

  /** The control being used and its selection, to be put back after the cards are drawn again. */
  function holdFocus(): () => void {
    const el = document.activeElement as (HTMLInputElement & HTMLButtonElement) | null;
    if (!el || !list.contains(el)) return () => {};
    const block = el.closest<HTMLElement>('[data-block]')?.id ?? '';
    const find = el.name && el.name !== 'do' ? `[name="${el.name}"]` : el.matches('[data-drag]') ? '[data-drag]' : el.tagName === 'BUTTON' ? `button[value="${el.value}"]` : el.tagName === 'SUMMARY' ? 'summary' : '';
    let from: number | null = null, to: number | null = null;
    try { from = el.selectionStart; to = el.selectionEnd; } catch { /* not a text field */ }
    return () => {
      const next = find && block ? list.querySelector<HTMLInputElement>(`#${block} ${find}`) : null;
      next?.focus({ preventScroll: true });
      if (next && from !== null) try { next.setSelectionRange(from, to); } catch { /* not a text field */ }
    };
  }
  const usedStories = () => new Set(model.blocks.map((b) => b.slug).filter(Boolean));
  function draw(): void {
    const open = new Set([...list.querySelectorAll<HTMLDetailsElement>('details[open]')].map((d) => d.dataset.keep));
    const refocus = holdFocus();
    list.innerHTML = blocksHtml(model, fieldContext());
    for (const d of list.querySelectorAll<HTMLDetailsElement>('details')) d.open = open.has(d.dataset.keep);
    for (const b of list.querySelectorAll<HTMLElement>('[data-drag]')) b.hidden = page.readOnly;
    refocus();
    $<HTMLElement>('[data-none]')?.toggleAttribute('hidden', model.blocks.length > 0);
    const used = usedStories();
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
    const res = await fetch('/api/admin/newsletters/pictures', { method: 'POST', body, headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(90_000) })
      .catch(() => { throw new Error('The picture could not be uploaded. Check the connection and choose it again.'); });
    const out = await res.json().catch(() => null) as { ok?: boolean; message?: string; file: string; width: number; height: number } | null;
    if (!out?.ok) throw new Error(out?.message ?? 'The picture could not be uploaded.');
    return out;
  }
  /** At most 1200 pixels wide, cut around the middle to `ratio` when given. Only the copy is re-encoded. */
  async function redraw(source: Blob, ratio = 0) {
    const image = await createImageBitmap(source).catch(() => { throw new Error('This browser can’t open that picture.'); });
    let sw = image.width, sh = image.height;
    if (ratio && sh / sw > ratio) sh = Math.round(sw * ratio); else if (ratio) sw = Math.round(sh / ratio);
    const width = Math.min(PICTURE_WIDTH, sw);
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
  const fetchBlob = async (src: string) => { const res = await fetch(src, { signal: AbortSignal.timeout(60_000) }); if (!res.ok) throw new Error('That photo is not available.'); return res.blob(); };
  const shaped = (type: Block['type']) => type === 'story' || type === 'picture' || type === 'video';
  const wantedRatio = (b: Block): number => (shaped(b.type) && model.settings.shape !== 'original' ? RATIO[model.settings.shape] : 0);
  /** The shown copy in the edition's photo shape, made from the whole one. */
  async function cut(b: Block, pic: Pic): Promise<Pic> {
    const ratio = wantedRatio(b);
    const full = await fetchBlob(page.pictures + pic.full);
    if (!ratio) {
      const size = await createImageBitmap(full);
      if (size.width <= PICTURE_WIDTH) return { ...pic, file: pic.full, w: size.width, h: size.height, raw: false };
    }
    const out = await redraw(full, ratio);
    return { ...pic, file: out.file, w: out.width, h: out.height, raw: false };
  }

  const samePic = (a: Pic, b: Pic) => a.from === b.from && a.file === b.file && a.full === b.full;
  /** Still the block the work was begun for? Its number alone doesn't say so. */
  const sameBlock = (b: Block, was: Block) => b.id === was.id && b.type === was.type && b.slug === was.slug && samePic(b.pic, was.pic);
  /** The latest work on each block's picture: a later choice replaces it, and "Remove the picture" ends it. */
  const jobs = new Map<number, object>();
  /**
   * Make a copy for one block, then put it there. `chosen`: a person picked it, so it is a step undo can take back. A copy
   * made by itself changes no step: it is filled in wherever the history shows the same block without it.
   */
  async function picture(was: Block, chosen: boolean, work: () => Promise<Pic>): Promise<void> {
    if (!chosen && jobs.has(was.id)) return;
    const job = {};
    jobs.set(was.id, job);
    busy++;
    try {
      if (chosen) note('Preparing the picture…');
      const pic = await work();
      if (jobs.get(was.id) !== job) return;
      const now = model.blocks.find((b) => b.id === was.id);
      if (chosen) {
        if (!now || !sameBlock(now, was)) return;
        flush();
      } else history = history.map((entry) => {
        const s = JSON.parse(entry) as { meta: unknown; data: string };
        const data = plain(s.data);
        return data.blocks.some((b) => sameBlock(b, was)) ? JSON.stringify({ meta: s.meta, data: words({ ...data, blocks: data.blocks.map((b) => (sameBlock(b, was) ? { ...b, pic } : b)) }) }) : entry;
      });
      if (!now || !sameBlock(now, was)) return;
      // Words that described the photo before don't describe this one, unless they were written meanwhile.
      const field = control(`b${was.id}_alt`);
      const alt = chosen && was.pic.file && now.alt === was.alt && document.activeElement !== field ? '' : now.alt;
      use({ ...model, blocks: model.blocks.map((b) => (b.id === was.id ? { ...b, pic, alt } : b)) });
      if (field) { field.value = alt; field.placeholder = pic.alt; }
      showShot(was.id);
      if (chosen) record();
      if (dirty()) status.textContent = 'Not saved.';
      preview();
      if (chosen) note('The picture is ready.');
    } catch (err) {
      if (jobs.get(was.id) === job) note(err instanceof Error ? err.message : 'The picture could not be prepared.');
    } finally {
      if (jobs.get(was.id) === job) jobs.delete(was.id);
      busy--;
    }
  }
  /** Only this block's picture changes on the page: the caret and the words being typed elsewhere stay as they are. */
  function showShot(id: number): void {
    const box = list.querySelector<HTMLElement>(`[data-shot="${id}"]`);
    const n = model.blocks.findIndex((b) => b.id === id);
    if (!box || n < 0) return;
    const had = box.contains(document.activeElement);
    box.innerHTML = shotHtml(model.blocks[n], page.pictures, `block ${n + 1}, ${TYPE_NAMES[model.blocks[n].type]}`);
    if (had) (box.querySelector<HTMLElement>('button') ?? control(`b${id}_source`))?.focus({ preventScroll: true });
  }
  const whole = async (b: Block, from: string, alt: string, source: () => Promise<Blob>): Promise<Pic> => {
    const out = await redraw(await source());
    const pic: Pic = { full: out.file, file: out.file, w: out.width, h: out.height, from, alt, raw: false };
    return wantedRatio(b) ? cut(b, pic) : pic;
  };
  let ensuring = false, again = false;
  /** Copies not made yet (a WebP or AVIF photo), kept as they came (large, or turned), or not in the chosen shape. */
  async function ensurePictures(): Promise<void> {
    if (page.readOnly) return;
    if (ensuring) { again = true; return; }
    ensuring = true;
    try {
      do {
        again = false;
        for (const { id } of [...model.blocks]) {
          const b = model.blocks.find((x) => x.id === id);
          if (!b) continue;
          if (!b.pic.file) {
            const photo = b.type === 'story' && b.pic.from && model.settings.photos ? page.cards[b.slug]?.photos.find((p) => p.from === b.pic.from) : undefined;
            if (photo) await picture(b, false, () => whole(b, photo.from, photo.alt, () => fetchBlob(photo.src)));
          } else if (b.pic.raw) await picture(b, false, () => whole(b, b.pic.from, b.pic.alt, () => fetchBlob(page.pictures + b.pic.full)));
          else if (shaped(b.type)) {
            const ratio = wantedRatio(b);
            if (ratio ? Math.abs(b.pic.h / b.pic.w - ratio) > 0.01 : b.pic.file !== b.pic.full) await picture(b, false, () => cut(b, b.pic));
          }
        }
      } while (again);
    } finally { ensuring = false; }
  }

  // ---------- something that can't be used yet ----------
  let shown: { el: Field; words: HTMLElement } | null = null;
  function clearProblem(): void {
    if (!shown) return;
    shown.el.removeAttribute('aria-invalid');
    shown.el.removeAttribute('aria-describedby');
    shown.words.remove();
    shown = null;
  }
  function wrong(el: Field): string {
    if (el.id === 'nl-name' && !el.value.trim()) return 'Give the edition a name.';
    if (el.id === 'nl-issue' && el.value.trim() && !/^[1-9]\d{0,3}$/.test(el.value.trim())) return 'The issue number is a number from 1 to 9999, or empty.';
    if (el.validity.valid) return '';
    const { min, max } = el as HTMLInputElement;
    if (/_size$/.test(el.name)) return `The size is a whole number from ${min} to ${max}, or empty.`;
    if (/_space$/.test(el.name)) return `The space is a whole number from ${min} to ${max}.`;
    return el.validationMessage;
  }
  /** The browser's own check can't show a field in a closed part, and then does nothing at all. So: open it, go there, say it. */
  function stopped(action: string): boolean {
    clearProblem();
    const fields = [...(action.startsWith('save') ? form : list).querySelectorAll<Field>('input, select, textarea')];
    const el = fields.find((f) => f.willValidate && wrong(f) && action !== `remove:${f.closest<HTMLElement>('[data-block]')?.dataset.block}`);
    if (!el) return false;
    const panel = el.closest<HTMLElement>('.nl-panel');
    if (panel) show(panel.dataset.tab!);
    for (let d = el.closest('details'); d; d = d.parentElement?.closest('details') ?? null) d.open = true;
    const text = Object.assign(document.createElement('p'), { className: 'nl-problem', id: 'nl-problem', textContent: wrong(el) });
    el.after(text);
    el.setAttribute('aria-invalid', 'true');
    el.setAttribute('aria-describedby', 'nl-problem');
    shown = { el, words: text };
    el.focus();
    el.scrollIntoView({ block: 'center' });
    status.textContent = `${action.startsWith('save') ? 'Not saved' : 'Not changed'}. ${text.textContent}`;
    return true;
  }
  form.noValidate = true;

  // ---------- changes ----------
  function focusBlock(id: number, value?: string): void {
    const li = list.querySelector<HTMLElement>(`#b${id}`);
    if (!li) return;
    const target = value ? li.querySelector<HTMLButtonElement>(`button[value="${value}"]:not(:disabled)`) : null;
    (target ?? li.querySelector<HTMLElement>('input:not([type=hidden]), textarea, select, button:not([hidden]):not(:disabled)'))?.focus({ preventScroll: true });
    (target ?? li).scrollIntoView({ block: 'nearest' });
  }
  function change(op: string): void {
    if (stopped(op)) return;
    flush();
    read();
    const before = model;
    const [what, arg] = op.split(':');
    const after = applyOp(model, op);
    if (after === before) { if (what === 'add') note(`An edition can have ${LIMITS.blocks} blocks.`); return; }
    if (what === 'nopic') jobs.delete(Number(arg));
    use(after);
    if (op === 'add:social') model.blocks.at(-1)!.links = page.social;
    if (what === 'look' || what === 'site' || what === 'palette') writeSettings();
    record(); draw();
    if (what === 'add') { focusBlock(model.blocks.at(-1)!.id); note('Block added.'); }
    else if (what === 'remove') { note('Block removed. Undo brings it back.'); (list.querySelector<HTMLElement>('button[value^="remove:"]') ?? $<HTMLElement>('[data-undo]'))?.focus(); }
    else if (what === 'up' || what === 'down') { focusBlock(Number(arg), op); note(`Moved ${what}. Now block ${model.blocks.findIndex((b) => b.id === Number(arg)) + 1} of ${model.blocks.length}.`); }
    else if (what === 'copy') { focusBlock(nextId(before)); note('Block copied.'); void ensurePictures(); }
    else if (what === 'nopic') { control(`b${arg}_source`)?.focus(); note('Picture removed.'); }
    else if (what === 'words') { control(`b${arg}_title`)?.focus(); note('The story’s own words are used again.'); }
    else if (what === 'look') { note('Look applied.'); void ensurePictures(); }
    else if (what === 'palette') note('The look’s own colors are used.');
  }
  function addStory(slug: string): void {
    const card = page.cards[slug];
    if (!card || stopped('add')) return;
    flush();
    read();
    if (model.blocks.length >= LIMITS.blocks) return note(`An edition can have ${LIMITS.blocks} blocks.`);
    const photo = card.photos[0];
    use(withBlock(model, { ...newBlock('story', nextId(model)), slug, pic: { ...NO_PIC, from: photo?.from ?? '', alt: photo?.alt ?? '' } }));
    const items = [...document.querySelectorAll<HTMLElement>('[data-story]')];
    const place = items.findIndex((li) => li.contains(document.activeElement));
    record(); draw();
    note(`${card.title} added.`);
    // Its button can't be pressed any more, so go on to the next one that can.
    if (place >= 0) (items.slice(place).map((li) => li.querySelector<HTMLButtonElement>('button:not(:disabled)')).find(Boolean) ?? $<HTMLElement>('#nl-find'))?.focus({ preventScroll: true });
    void ensurePictures();
  }

  // ---------- saving: one at a time, and at most one more waiting ----------
  let currentStatus = document.querySelector<HTMLButtonElement>('button[name=do][value=open]') ? 'done' : 'open';
  type Sent = { fields: [string, string][]; state: string; status: string };
  /** Sent, but no answer came: it may be saved. It is sent again first; the server knows it when it is there already. */
  let unsure: Sent | null = null;
  async function send(what: Sent): Promise<boolean> {
    const body = new FormData();
    body.set('page_user', String(page.user));
    body.set('version', version.value);
    for (const [k, v] of what.fields) body.set(k, v);
    let res: Response | null = null, out: { ok?: boolean; version?: number; message?: string; kept?: { key: string; name: string; files: string[] }[] } | null = null;
    try {
      res = await fetch(`/api/admin/newsletters/${page.id}/save`, { method: 'POST', body, headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(60_000) });
      out = await res.json();
    } catch { /* no answer, or not the app's own */ }
    if (typeof out?.ok !== 'boolean') {
      unsure = what;
      note(res ? 'Could not save. You may have been signed out; sign in again in a new tab, then press Save.' : 'Could not save. Check the connection, then press Save again.');
      return false;
    }
    unsure = null;
    if (!out.ok) {
      note(out.message ?? 'Could not save.');
      if (res!.status === 409) status.innerHTML = `${esc(out.message ?? 'Not saved.')} <a href="/admin/newsletters/${page.id}" target="_blank" rel="noopener">Open the newest version in a new tab</a>`;
      return false;
    }
    version.value = String(out.version);
    const kept = $<HTMLElement>('#nl-kept-list');
    if (kept && out.kept) kept.innerHTML = keptHtml(page.id, page.pictures, out.kept);
    saved = what.state;
    currentStatus = what.status;
    return true;
  }
  async function saveNow(to?: string): Promise<boolean> {
    // Every picture that is on its way, not only the one being made now: one Save should be enough.
    if (busy || ensuring) note('Saving when the picture is ready…');
    const late = Date.now() + 15_000;
    while ((busy || ensuring) && Date.now() < late) await new Promise((done) => setTimeout(done, 50));
    const slow = busy > 0 || ensuring; // the words are not kept waiting for a photo that hangs
    if (stopped('save')) return false;
    flush();
    read();
    note('Saving…');
    if (unsure && !(await send(unsure))) return false;
    read();
    const what: Sent = { state: snapshot(), status: to ?? currentStatus, fields: [...Object.entries(meta()), ['status', to ?? currentStatus], ['data', serializeData(model)]] };
    if (!(await send(what))) return false;
    note(slow ? 'Saved. A picture is still being prepared; save again when it is ready.' : dirty() ? 'Saved, but not what you changed since.' : 'Saved.');
    return true;
  }
  let running: Promise<boolean> | null = null, next: Promise<boolean> | null = null, nextTo: string | undefined;
  function save(to?: 'done' | 'open'): Promise<boolean> {
    const run = (target?: string) => (running = (async () => { try { return await saveNow(target); } finally { running = null; } })());
    if (!running) return run(to);
    nextTo = to ?? nextTo;
    next ??= running.then((ok) => {
      const target = nextTo;
      next = null; nextTo = undefined;
      return ok && !target && !dirty() ? true : run(target);
    });
    return next;
  }
  /** Save, then let the page post itself for what only the server does. */
  async function thenPost(action: string): Promise<void> {
    if ((dirty() || busy || ensuring || running) && !(await save())) return;
    leaving = true;
    const hidden = Object.assign(document.createElement('input'), { type: 'hidden', name: 'do', value: action });
    form.append(hidden);
    form.submit();
  }

  // ---------- finding a story ----------
  let asked = 0;
  async function search(more = false): Promise<void> {
    const mine = ++asked;
    const q = $<HTMLInputElement>('#nl-find')!.value.trim(), from = $<HTMLSelectElement>('#nl-from')?.value ?? '';
    const count = $<HTMLElement>('#nl-count')!, box = $<HTMLElement>('.nl-stories')!;
    try {
      const res = await fetch(`/api/admin/newsletters/stories?${new URLSearchParams({ edition: String(page.id), q, from, page: String(more ? page.tray.page + 1 : 1) })}`, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(30_000) });
      const out = await res.json() as { ok: boolean; items: Card[]; total: number; page: number; pages: number };
      if (mine !== asked) return;
      if (!out.ok) throw new Error();
      const known = new Set(page.choices.map((c) => c.from));
      for (const card of out.items) { page.cards[card.slug] = card; page.choices.push(...card.photos.filter((p) => !known.has(p.from))); }
      page.tray = { page: out.page, pages: out.pages };
      const html = trayHtml(out.items, usedStories(), page.readOnly);
      const before = more ? box.children.length : 0;
      if (more) box.insertAdjacentHTML('beforeend', html); else { box.innerHTML = html; box.scrollTop = 0; }
      count.textContent = trayCount(1, box.children.length, out.total, !!(q || from));
      moreButton();
      if (more) box.children[before]?.querySelector<HTMLElement>('button')?.focus();
    } catch { if (mine === asked) count.textContent = 'The search did not work. Check the connection and try again.'; }
  }
  const moreButton = () => { const b = $<HTMLButtonElement>('[data-more]')!; b.hidden = page.tray.page >= page.tray.pages; b.textContent = 'More stories'; };

  form.addEventListener('submit', (e) => {
    const action = (e.submitter as HTMLButtonElement | null)?.value ?? 'save';
    e.preventDefault();
    if (page.readOnly) return action === 'duplicate' ? void thenPost(action) : undefined;
    if (action === 'save') void save();
    else if (action === 'done' || action === 'open') void save(action).then((ok) => { if (ok && !dirty()) { leaving = true; location.assign(`/admin/newsletters/${page.id}?n=saved`); } });
    else if (action === 'duplicate' || action === 'add-url' || action === 'draft-ask' || action === 'draft-ask-update') void thenPost(action);
    else if (action === 'find') void search();
    else if (action.startsWith('find:')) void search(true);
    else if (action.startsWith('add-story:')) addStory(action.slice('add-story:'.length));
    else change(action);
  });
  list.addEventListener('change', (e) => {
    const el = e.target as HTMLInputElement | HTMLSelectElement;
    const block = model.blocks.find((b) => b.id === Number(el.closest<HTMLElement>('[data-block]')?.dataset.block));
    if (!block) return;
    if (el.matches('[data-upload]')) {
      const file = (el as HTMLInputElement).files?.[0];
      if (file) void picture(block, true, () => whole(block, 'upload', '', () => Promise.resolve(file)));
      el.value = '';
    } else if (el.matches('[data-source]') && el.value) {
      const choice = [...page.choices, ...page.designs].find((c) => c.from === el.value) ?? page.cards[block.slug]?.photos.find((c) => c.from === el.value);
      el.value = '';
      if (choice) void picture(block, true, () => whole(block, choice.from, choice.alt, () => fetchBlob(choice.src)));
    }
  });
  let searching = 0;
  form.addEventListener('input', (e) => {
    const el = e.target as HTMLInputElement;
    if (el.id === 'nl-find' || el.id === 'nl-from') { clearTimeout(searching); searching = window.setTimeout(() => void search(), 250); return; }
    if (el.matches('[data-source], [data-upload]') || el.id === 'nl-url') return;
    if (el === shown?.el && !wrong(el)) clearProblem();
    // Choosing a color turns "own color" on, for a block and for the edition.
    if (el.dataset.turns) control(el.dataset.turns)!.checked = true;
    if (el.name === 's_color' || el.name === 's_accent') control('s_own')!.checked = true;
    read();
    if (el.name.startsWith('s_')) showLooks();
    const own = el.closest('[data-block]')?.querySelector<HTMLElement>('[data-words]');
    if (own) { const b = model.blocks.find((x) => x.id === Number(own.dataset.words)); own.hidden = !(b?.title || b?.summary || b?.label); }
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
  addEventListener('beforeunload', (e) => { if (!leaving && !page.readOnly && (dirty() || busy || running)) { e.preventDefault(); e.returnValue = ''; } });
  for (const el of document.querySelectorAll<HTMLElement>('[data-undo], [data-redo], [data-copy]')) el.hidden = false;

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
  // Enter in these two does what their neighbours do, not a save.
  $('#nl-find')!.addEventListener('keydown', (e) => { if ((e as KeyboardEvent).key === 'Enter') { e.preventDefault(); clearTimeout(searching); void search(); } });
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
  if (page.tray.page > 1) void search(); else moreButton();
  buttons();
  showPreview();
  fit();
  form.dataset.ready = 'true';
  if (!page.readOnly) void ensurePictures().then(() => { if (dirty() && !page.dirty) note('Pictures were made ready for email. Save to keep them.'); });
}

const form = document.querySelector<HTMLFormElement>('form[data-builder]');
const data = document.getElementById('nl-data');
if (form && data) start(form, JSON.parse(data.textContent!) as PageData);
