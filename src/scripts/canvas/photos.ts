// Photos onto the page (issue #222): from the panel above the page or the Photos step below it (dragged, or pressed), and
// files dropped from the computer or chosen here. Files go through the story's ordinary upload route, so the checks, limits,
// metadata removal, permissions and messages are the Upload button's. The page is never left and no words are lost.
import * as ops from '../../lib/canvas-ops';
import { Cuts, boxes, paragraphsIn, putAt, type Place } from '../../lib/canvas-drag';
import { LIMITS } from '../../lib/limits';
import { ERRORS } from '../../lib/messages';
import { STORY_BLOCK_LIMIT, countStoryBlocks, findStoryBlockLocation, walkStoryBlocks, type StoryBlock } from '../../lib/story-blocks';
import { editorBus, type BuilderPhoto } from '../editor-bus';
import type { Drag } from './drag';
import type { Model } from './model';

export const PICTURES_ONLY = 'Only photos can be dropped onto the story. To bring text in, copy and paste it.';
const hasFiles = (data: DataTransfer | null | undefined) => !!data && [...data.types].includes('Files');

export function initPhotos(model: Model, drag: Drag) {
  const { doc, host, bridge } = model;
  const uid = () => bridge.uid();
  // In the side panel's Photos tab while the new editor is shown (panel.ts moves it there).
  const tray = document.querySelector<HTMLElement>('[data-canvas-tray]')!;
  const list = tray.querySelector<HTMLElement>('[data-tray-photos]')!;
  const input = tray.querySelector<HTMLInputElement>('input[type="file"]')!;

  /** The photo's picture part, as "+ Add" makes it, for this photo. */
  function blockFor(photo: BuilderPhoto): StoryBlock | null {
    const block = bridge.make('image');
    return block && Object.assign(block, { photoId: photo.id, alt: photo.alt });
  }
  // ---- where the person is writing: a photo arriving never takes the caret or the keys from them ----
  const TEXT = 'textarea, input:not([type="button"]):not([type="file"]):not([type="checkbox"]):not([type="radio"]), select, [contenteditable="true"]';
  /** 'story': the caret is in the story's text; 'elsewhere': in a field; '' : in neither. */
  function writing(): 'story' | 'elsewhere' | '' {
    if (document.activeElement === model.frame.element) {
      const active = doc.activeElement as HTMLElement | null;
      return active === model.prose ? 'story' : active?.matches('[data-title], [data-dek]') ? 'elsewhere' : '';
    }
    return document.activeElement?.matches(TEXT) ? 'elsewhere' : '';
  }
  const lines = (blocks: StoryBlock[]) => ops.order(blocks).flatMap(({ block }) => (ops.editable(block) ? ops.unitsOf(block).map((_, index) => ({ id: block.id, index })) : []));
  /** The place just after the paragraph (or part) the caret is in. */
  function afterCaret(blocks: StoryBlock[], caret: ops.Caret): Place | null {
    const found = findStoryBlockLocation(blocks, caret.id);
    if (!found) return null;
    const block = found.siblings[found.index];
    const box = found.section ? `${found.section.id}:${found.column}` : '';
    if (block.type === 'text' && caret.index + 1 < paragraphsIn(block)) return { box, before: block.id, para: caret.index + 1 };
    return { box, before: found.siblings[found.index + 1]?.id ?? null, para: 0 };
  }

  /** Puts parts at a place (or after the caret), as one change. */
  function insert(added: StoryBlock[], place: Place | null): boolean {
    if (!added.length || !model.canEdit()) return false;
    let blocks = model.blocks();
    if (countStoryBlocks(blocks) + added.length > STORY_BLOCK_LIMIT) { model.announce(`A story can have up to ${STORY_BLOCK_LIMIT} parts. Nothing was added to the page.`); return false; }
    const [first, ...rest] = added;
    model.flush();
    blocks = model.blocks();
    const where = writing();
    // The caret, and a selection, as they stand: put back on the same words afterwards.
    const held = where === 'story' ? model.selection() : null;
    const at = held && lines(blocks);
    const ordinal = (caret: ops.Caret) => at!.findIndex((u) => u.id === caret.id && u.index === Math.max(0, caret.index));
    const target = place ?? (held && held.to.index >= 0 ? afterCaret(blocks, held.to) : null);
    const cuts = new Cuts(drag.cuts());
    if (target) {
      // What was there when the files were dropped may have gone while they uploaded.
      blocks = (putAt(blocks, first, target, uid, undefined, cuts) ?? putAt(blocks, first, { box: target.box, before: null, para: 0 }, uid))?.blocks ?? [...blocks, first];
    } else {
      const caret = model.lastCaret() ?? { id: ops.order(blocks).at(-1)?.block.id ?? '', index: -1, offset: 0 };
      blocks = ops.insertBlock(blocks, caret, first, uid).blocks;
    }
    let previous = first.id;
    for (const block of rest) {
      const found = findStoryBlockLocation(blocks, previous)!;
      found.siblings.splice(found.index + 1, 0, found.section ? { ...block } : block);
      previous = block.id;
    }
    const done = model.commit({ blocks, caret: where ? null : { id: first.id, index: -1, offset: 0 } });
    if (!done) return false;
    // A drop's cut may be joined again when the photo leaves; a photo added at the caret is the writer's own division.
    if (place) drag.keepCuts(cuts);
    if (held && at) {
      const now = lines(model.blocks());
      const back = (caret: ops.Caret) => (ordinal(caret) >= 0 && now[ordinal(caret)] ? { ...now[ordinal(caret)], offset: caret.offset } : null);
      const from = back(held.from), to = back(held.to);
      if (from && to) model.setCaret(from, to);
    }
    return true;
  }

  // ---- a spot that is still the same spot after the person has gone on writing ----
  interface Spot { place: Place; here: string; above: string }
  const said = (block: StoryBlock) => (block.type === 'text' && ops.editable(block) ? ops.unitsOf(block).map((u) => ops.cellText(u.cells)) : null);
  function spotOf(place: Place): Spot {
    const paragraphs = place.before ? said(walkStoryBlocks(model.blocks()).find((b) => b.id === place.before) ?? { id: '', type: 'divider' }) : null;
    return { place, here: paragraphs?.[place.para] ?? '', above: paragraphs?.[place.para - 1] ?? '' };
  }
  /** The same spot in the story as it is now: before the same words, or after the words that were above it. */
  function placeOf({ place, here, above }: Spot): Place {
    if (!place.before || !here && !above) return place;
    const all = boxes(model.blocks()).find((b) => b.box === place.box)?.rows.filter((r) => r.type === 'text' && r.unit >= 0) ?? [];
    const words = (r: (typeof all)[number]) => said(walkStoryBlocks(model.blocks()).find((b) => b.id === r.id)!)![r.unit];
    const near = (list: typeof all) => list.sort((a, b) => Number(b.id === place.before) - Number(a.id === place.before) || Math.abs(a.unit - place.para) - Math.abs(b.unit - place.para))[0];
    let found = here ? near(all.filter((r) => words(r) === here)) : undefined;
    found ??= here ? near(all.filter((r) => words(r).endsWith(here) || words(r).startsWith(here))) : undefined;
    if (found) return { box: place.box, before: found.id, para: found.unit };
    const over = above ? near(all.filter((r) => words(r) === above)) : undefined;
    if (!over) return place;
    const block = walkStoryBlocks(model.blocks()).find((b) => b.id === over.id)!;
    return afterCaret(model.blocks(), { id: block.id, index: over.unit, offset: 0 }) ?? place;
  }
  async function addExisting(photo: BuilderPhoto) {
    const block = blockFor(photo);
    if (!block) return;
    await model.prefetch(block);
    await composed();
    if (insert([block], null)) model.say(`Photo added, ${drag.where(model.blocks(), block.id)}.`);
  }

  /** An input method in the middle of a word is not interrupted. */
  const composed = async () => { while (model.composing) await new Promise((resolve) => window.setTimeout(resolve, 100)); };

  let busy = false;
  async function add(files: File[], place: Place | null) {
    if (!model.canEdit()) { model.announce('You can only read this story, so nothing was added.'); return; }
    if (!editorBus.draft) return;
    if (busy) { model.announce('Photos are still uploading. Try again in a moment.'); return; }
    if (!files.length) { model.announce(PICTURES_ONLY); return; }
    // What would certainly be refused is not sent; the server still checks everything.
    if (bridge.photos.length + files.length > LIMITS.maxPhotos) { model.announce(`${ERRORS.photo_limit} Nothing was uploaded.`); return; }
    if (files.some((f) => f.size > LIMITS.maxPhotoMB * 1024 * 1024)) { model.announce(`${ERRORS.photo_big} Nothing was uploaded.`); return; }
    if (files.some((f) => f.type && !/^image\/(jpeg|png|webp|avif)$/.test(f.type))) { model.announce(`${ERRORS.photo_type} Nothing was uploaded.`); return; }
    if (!navigator.onLine) { model.announce('You are offline, so nothing was uploaded. Try again when you are connected.'); return; }
    busy = true;
    const many = files.length === 1 ? 'photo' : `${files.length} photos`;
    model.announce(`Uploading ${files.length === 1 ? 'the photo' : many}…`);
    try {
      model.flush();
      const spot = place && spotOf(place);
      const answer = await editorBus.draft.upload(files);
      if ('error' in answer) { model.announce(answer.error); return; }
      fill();
      const blocks = answer.added.map(blockFor).filter((b): b is StoryBlock => !!b);
      for (const block of blocks) await model.prefetch(block);
      await composed();
      model.flush();
      if (insert(blocks, spot && placeOf(spot))) model.announce(`${files.length === 1 ? 'Photo' : many} added to the story. Add a description and caption under Photos.`);
    } finally {
      busy = false;
    }
  }

  // ---- the panel ----
  const buttons = new Map<number, HTMLButtonElement>();
  function fill() {
    const editable = model.canEdit();
    const focused = list.contains(document.activeElement) ? document.activeElement as HTMLElement : null;
    list.replaceChildren(...bridge.photos.filter((p) => p.src).map((photo, i) => {
      let button = buttons.get(photo.id);
      if (!button) {
        button = document.createElement('button');
        button.type = 'button';
        button.className = 'cv-thumb';
        const img = document.createElement('img');
        img.src = photo.src;
        img.alt = '';
        img.draggable = false;
        button.append(img);
        buttons.set(photo.id, button);
        const own = button;
        own.addEventListener('pointerdown', (event) => drag.begin(event, { kind: 'add', photo }, { source: own }));
        own.addEventListener('click', () => void addExisting(photo));
      }
      button.setAttribute('aria-label', `Add photo ${i + 1}${photo.alt ? `: ${photo.alt}` : ''} to the story. Or drag it onto the page.`);
      return button;
    }));
    focused?.focus({ preventScroll: true });
    tray.querySelector<HTMLElement>('[data-tray-empty]')!.hidden = bridge.photos.length > 0;
    input.disabled = !editable;
  }
  /** The tray is offered only while a photo can be put on the page; asked again after every change. */
  function offer() { if (tray.closest('[data-studio-panel]')) tray.hidden = !model.canEdit(); }
  /** The bar's Photos button: the panel's Photos tab, where the tray is. */
  function show() {
    fill();
    tray.hidden = !model.canEdit();
    editorBus.showTab('pictures');
  }
  fill();
  bridge.onChange(() => fill());
  model.form.addEventListener('editor:upload', (event) => model.announce(String((event as CustomEvent).detail)));
  input.addEventListener('change', () => {
    const files = [...(input.files ?? [])];
    input.value = '';
    if (files.length) void add(files, null);
  });
  tray.querySelector('[data-tray-choose]')!.addEventListener('click', () => input.click());

  // The Photos step's own thumbnails can be carried up onto the page too.
  document.addEventListener('pointerdown', (event) => {
    if (host.hidden || !model.canEdit()) return;
    // The picture and the words on it ("Lead photo") alike.
    const thumb = (event.target as Element).closest?.('#photos .ed-photo-thumb')?.querySelector<HTMLImageElement>('img[data-photo-thumb]');
    const photo = thumb && bridge.photos.find((p) => p.id === Number(thumb.dataset.photoThumb));
    if (!thumb || !photo) return;
    if (event.pointerType === 'mouse') event.preventDefault();
    drag.begin(event, { kind: 'add', photo }, { source: thumb });
  });

  // ---- files from the computer ----
  let landing: Place | null = null;
  /** Where a file held over the story page would land. */
  function placeAt(event: DragEvent): Place | null {
    const subject = { base: model.blocks(), block: { id: '', type: 'image' as const }, id: '', source: '', unit: -1, photo: true, floats: false, added: true, from: { box: '', before: null, para: 0 } };
    const seen = drag.measure(subject);
    const found = drag.targetAt(subject, seen, event.clientX, event.clientY, event.clientY - 8)?.place ?? null;
    if (found) drag.showLine(seen, found, null);
    else drag.hideLine();
    return found;
  }
  function overFrame(event: DragEvent) {
    event.preventDefault();
    const can = model.canEdit();
    if (event.dataTransfer) event.dataTransfer.dropEffect = can ? 'copy' : 'none';
    if (event.type === 'dragover') { if (can) landing = placeAt(event); return; }
    const files = [...(event.dataTransfer?.files ?? [])];
    const at = can ? placeAt(event) ?? landing : null;
    drag.hideLine();
    void add(files, at);
  }
  for (const type of ['dragover', 'drop']) doc.addEventListener(type, (event) => { if (hasFiles((event as DragEvent).dataTransfer)) overFrame(event as DragEvent); });
  doc.addEventListener('dragleave', (event) => { if (!(event as DragEvent).relatedTarget) drag.hideLine(); });
  // A file let go anywhere else on the editor must not replace the page (and what is not saved) with the picture.
  for (const type of ['dragover', 'drop']) window.addEventListener(type, (event) => {
    const e = event as DragEvent;
    if (host.hidden || !hasFiles(e.dataTransfer) || (e.target as Element).matches?.('input[type="file"]')) return;
    e.preventDefault();
    if (type === 'dragover') { if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'; return; }
    if (tray.contains(e.target as Node)) void add([...(e.dataTransfer?.files ?? [])], null);
    else model.announce('Drop photos onto the story page to add them.');
  });

  return { show, add, fill, offer };
}
export type Photos = ReturnType<typeof initPhotos>;
