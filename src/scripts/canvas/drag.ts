// Dragging photos and parts on the page itself (issue #222), and the buttons and arrow keys that do the same.
// While something is dragged the page is drawn from a trial list (model.preview), so what is seen is what would be stored;
// the story, its history, the form and every save keep the list as it was until the drop. A drop is one ordinary change.
// Where a photo may start lower is the story page's own rule (photo-float.ts); where a part may not go is the classic
// editor's (block-drop.ts). Nothing here animates.
import { LIMIT_MESSAGE, LONG_PRESS_MS, autoScrollDelta, movedBeyondThreshold, slotRefusal } from '../../lib/block-drop';
import { Cuts, boxes, places, putAt, samePlace, takeOut, type Place, type Row, type Taken } from '../../lib/canvas-drag';
import { editable as canType } from '../../lib/canvas-ops';
import { photoStarts } from '../../lib/photo-float';
import { STORY_BLOCK_LIMIT, countStoryBlocks, findStoryBlockLocation, walkStoryBlocks, type StoryBlock } from '../../lib/story-blocks';
import type { BuilderPhoto } from '../editor-bus';
import type { Model } from './model';
import { unitsIn } from './view';
import { nameOf } from './words-for-parts';

type Side = 'left' | 'middle' | 'right';
/** What is in the hand. */
interface Subject extends Taken {
  /** A photo goes anywhere; other parts go between lines. */
  photo: boolean;
  /** Only a plain photo can stand beside the words or be sized: a flyer is always whole. */
  floats: boolean;
  /** Its paragraph number inside its module, when one paragraph of several is carried. */
  unit: number;
  /** The module that paragraph came out of. */
  source: string;
  id: string;
  /** Coming from the panel: not in the story yet. */
  added: boolean;
}
/** Where it would go. `side` null keeps what it has; `lines` is how far down, for a photo beside words. */
interface Target { place: Place; side: Side | null; lines: number }
interface MeasuredRow { row: Row; top: number; bottom: number; line: number; margin: number; floated: boolean; text: boolean }
interface Measured { box: string; rect: DOMRect; rows: MeasuredRow[] }

const WIDTH = { floated: [25, 55, 45], middle: [25, 100, 100], step: 5 } as const;
export const WIDER = 'Side and size apply on wider screens. Here a photo is full width between paragraphs.';
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const isPhoto = (b: StoryBlock | undefined) => b?.type === 'image' || b?.type === 'flyer';

export function initDrag(model: Model) {
  const { doc, win, frame, host, prose, bridge } = model;
  const main = doc.querySelector('main')!;
  const uid = () => bridge.uid();
  const narrowNote = host.querySelector<HTMLElement>('[data-canvas-narrow]')!;
  /** How far down the window the sticky bar and photo panel reach. */
  const covered = () => Math.max(0, ...[...host.querySelectorAll<HTMLElement>('[data-canvas-bar]:not([hidden]), [data-canvas-tray]:not([hidden])')].map((el) => el.getBoundingClientRect().bottom));

  const blockOf = (id: string) => walkStoryBlocks(model.blocks()).find((b) => b.id === id);
  const figureOf = (id: string) => model.moduleEl(id)?.querySelector<HTMLElement>('.story-module-image') ?? null;
  /** Announcement flyers stay whole: an announcement's first photo, wherever a part shows it (the renderer's rule). */
  const isFlyer = (block: StoryBlock) => block.type === 'flyer' || !!figureOf(block.id)?.classList.contains('story-flyer')
    || block.photoId !== undefined && block.photoId === bridge.photos[0]?.id && !/^(story)?$/.test(String(new FormData(model.form).get('announcementKind') ?? ''));
  /** On a phone's width (the story's own breakpoint) nothing stands beside the words. */
  const narrow = () => !win.matchMedia('(min-width: 768px)').matches;

  // What this editing session's drags have taken apart: only that is put back together (canvas-drag.ts).
  let cuts = new Cuts();
  /** A trial: the list, where the part is in it, and what was cut and joined to make it. */
  interface Made { blocks: StoryBlock[]; id: string; unit: number; cuts: Cuts }

  // ---- taking and putting ----
  function subjectFor(id: string, unit: number, cutId: () => string): Subject | null {
    const block = blockOf(id);
    if (!block) return null;
    const carried = block.type === 'text' && unit >= 0 ? unit : -1;
    const taken = takeOut(model.blocks(), id, carried, cutId);
    if (!taken) return null;
    const one = taken.block.id !== id;
    return { ...taken, id: taken.block.id, source: id, unit: one ? carried : -1, photo: isPhoto(block), floats: floats(block), added: false };
  }

  /** The part as it would be at a target. */
  function shaped(subject: Subject, target: Target): StoryBlock {
    const block = clone(subject.block);
    const moved = !samePlace(target.place, subject.from);
    if (!subject.floats) {
      // A flyer only moves up and down: it never carries a side, width or start line, and loses any on the way.
      if (subject.photo && (subject.added || moved)) { delete block.placement; delete block.width; delete block.linesDown; }
      return block;
    }
    if (target.side === 'left' || target.side === 'right') {
      if (block.width && block.width > WIDTH.floated[1]) delete block.width;
      block.placement = target.side;
      if (target.lines) block.linesDown = target.lines; else delete block.linesDown;
    } else if (target.side === 'middle') {
      if (block.placement === 'left' || block.placement === 'right') { delete block.placement; delete block.width; delete block.linesDown; }
    } else if (moved) delete block.linesDown; // on a phone: the line was counted from the old paragraph
    return block;
  }

  /** The whole list with the part at a target, or why not. Its start line is the one the page can really give. */
  function trial(subject: Subject, target: Target, cutId: () => string): Made | { refused: string } | null {
    const block = shaped(subject, target);
    // Back where it was, as it was: the story's own list, to the letter.
    if (!subject.added && samePlace(target.place, subject.from) && JSON.stringify(block) === JSON.stringify(subject.block)) {
      return { blocks: model.blocks(), id: subject.unit >= 0 ? subject.source : subject.id, unit: subject.unit, cuts };
    }
    if (target.place.box && !subject.photo) {
      const at = target.place.box.lastIndexOf(':');
      const refusal = slotRefusal(block, { parentId: target.place.box.slice(0, at), column: Number(target.place.box.slice(at + 1)), index: 0 });
      if (refusal) return { refused: refusal };
    }
    const own = new Cuts(cuts);
    if (subject.unit >= 0) own.took(subject.id, subject.source);
    const made = putAt(subject.base, block, target.place, cutId, subject.added ? undefined : subject.from, own);
    if (!made) return null;
    const { blocks } = made;
    if (countStoryBlocks(blocks) > STORY_BLOCK_LIMIT) return { refused: LIMIT_MESSAGE };
    const placed = walkStoryBlocks(blocks).find((b) => b.id === subject.id);
    const start = placed?.linesDown ? photoStarts(blocks).get(placed.id) : undefined;
    if (placed && start?.held) { if (start.lines) placed.linesDown = start.lines; else delete placed.linesDown; }
    return { ...made, cuts: own };
  }

  /** "beside paragraph 3, 2 lines down", from the list as it would be. `unit`: the paragraph of a paragraph module. */
  function where(blocks: StoryBlock[], id: string, unit = -1): string {
    const all = boxes(blocks);
    const box = all.find((b) => b.rows.some((r) => r.id === id));
    if (!box) return 'in the story';
    const at = box.rows.findIndex((r) => r.id === id && (unit < 0 || r.unit === unit));
    const block = walkStoryBlocks(blocks).find((b) => b.id === id)!;
    const beside = !narrow() && block.type === 'image' && (block.placement === 'left' || block.placement === 'right') && !box.box;
    // Its own paragraphs are not counted: the person counts the ones around it.
    const own = unit >= 0 ? 1 : box.rows.filter((r) => r.id === id && r.number).length;
    const next = box.rows.slice(at + 1).find((r) => unit >= 0 || r.id !== id);
    const column = box.box ? `in column ${Number(box.box.slice(box.box.lastIndexOf(':') + 1)) + 1}, ` : '';
    let place: string;
    if (!next) place = box.box ? 'at the end' : 'at the end of the story';
    else if (next.type === 'text' && next.number) place = `${beside ? 'beside' : 'before'} paragraph ${next.number - own}`;
    else place = `before the ${nameOf({ id: '', type: next.type }).toLowerCase()}`;
    const lines = beside && block.linesDown ? `, ${block.linesDown} ${block.linesDown === 1 ? 'line' : 'lines'} down` : '';
    return `${column}${place}${lines}`;
  }
  function moved(subject: Subject, made: Made): string {
    const { blocks } = made;
    const block = walkStoryBlocks(blocks).find((b) => b.id === made.id)!;
    const side = !subject.floats || narrow() ? '' : block.placement === 'left' ? 'to the left, ' : block.placement === 'right' ? 'to the right, '
      : block.placement === 'wide' ? 'as a wide photo, ' : block.placement === 'full' ? 'as a full-width photo, ' : findStoryBlockLocation(blocks, made.id)?.section ? '' : 'across the column, ';
    const lost = findStoryBlockLocation(blocks, made.id)?.section && (subject.block.placement || subject.block.width) ? ' It takes the column’s width there.' : '';
    return `${nameOf(block)} ${subject.added ? 'added' : 'moved'} ${side}${where(blocks, made.id, made.unit)}.${lost}`;
  }

  /** Makes the trial the story: one change, one undo step. */
  function commit(subject: Subject, made: Made): boolean {
    const { blocks } = made;
    if (blocks === model.blocks() || JSON.stringify(blocks) === JSON.stringify(model.blocks())) return false;
    const block = walkStoryBlocks(blocks).find((b) => b.id === made.id)!;
    const said = moved(subject, made);
    if (!model.commit({ blocks, caret: { id: block.id, index: canType(block) ? Math.max(0, made.unit) : -1, offset: 0 } })) return false;
    cuts = made.cuts;
    model.say(said);
    return true;
  }

  // ---- measuring the page ----
  function elementFor(row: Row, subject: Subject): Element | null {
    if (row.type === 'section') return prose.querySelector(`[data-section="${CSS.escape(row.id)}"]`);
    const module = model.moduleEl(row.id);
    if (!module) return null;
    if (module.dataset.island !== undefined) return module.firstElementChild ?? module;
    if (row.unit < 0) return module;
    // The page still shows the paragraph that is being carried: the ones after it are one further on.
    const shift = subject.unit >= 0 && row.id === subject.source && row.unit >= subject.unit ? 1 : 0;
    return unitsIn(module)[row.unit + shift] ?? module;
  }

  function measure(subject: Subject): Measured[] {
    const column = prose.getBoundingClientRect();
    return boxes(subject.base).map(({ box, rows }) => {
      let rect = column;
      if (box) {
        const at = box.lastIndexOf(':');
        rect = prose.querySelector(`[data-section="${CSS.escape(box.slice(0, at))}"]`)?.children[Number(box.slice(at + 1))]?.getBoundingClientRect() ?? new DOMRect();
      }
      const measured: MeasuredRow[] = [];
      for (const row of rows) {
        // The module being carried may still be on the page: it is not a place beside itself.
        if (row.id === subject.id) continue;
        const el = elementFor(row, subject);
        if (!el) continue;
        const r = el.getBoundingClientRect(), style = win.getComputedStyle(el);
        const text = row.type === 'text' && el.matches('[data-unit], .story-module-text');
        // A photo that starts lower also has a little room above it (PHOTO_SIZE_CSS: .3em).
        measured.push({ row, top: r.top, bottom: r.bottom, line: parseFloat(style.lineHeight) || 28, margin: .3 * (parseFloat(style.fontSize) || 17), floated: style.float !== 'none', text });
      }
      return { box, rect, rows: measured };
    });
  }

  const end = (box: string): Place => ({ box, before: null, para: 0 });
  /** The target under a point of the story page. `top` is where a photo's top edge would be. */
  function targetAt(subject: Subject, seen: Measured[], x: number, y: number, top: number): Target | null {
    const column = prose.getBoundingClientRect();
    if (x < column.left - 40 || x > column.right + 40) return null;
    const inside = seen.find((m) => m.box && x >= m.rect.left - 8 && x <= m.rect.right + 8 && y >= m.rect.top - 8 && y <= m.rect.bottom + 8 && !(subject.block.type === 'section'));
    const box = inside ?? seen[0];
    const rows = box.rows.filter((r) => !r.floated);
    let side: Side | null = null;
    if (subject.floats) {
      const u = (x - column.left) / column.width;
      side = narrow() ? null : inside ? 'middle' : u < .36 ? 'left' : u > .64 ? 'right' : 'middle';
    }
    if (side === 'left' || side === 'right') {
      // Beside words: the line of the paragraph it starts in.
      const last = rows[rows.length - 1];
      if (!last || top > last.bottom + last.line / 2) return { place: end(box.box), side, lines: 0 };
      let anchor = rows[0];
      for (const r of rows) if (r.top <= top + 4) anchor = r;
      const lines = anchor.text ? Math.max(0, Math.min(Math.round((top - anchor.top - anchor.margin) / anchor.line), Math.floor((anchor.bottom - anchor.top) / anchor.line + .2) - 1)) : 0;
      return { place: anchor.row.place, side, lines };
    }
    const point = subject.photo ? top + 8 : y;
    const next = rows.find((r) => (r.top + r.bottom) / 2 > point);
    return { place: next ? next.row.place : end(box.box), side, lines: 0 };
  }

  // ---- the line that shows where a part (or a file) will land ----
  const line = doc.createElement('div');
  line.className = 'cv-line';
  line.hidden = true;
  line.setAttribute('aria-hidden', 'true');
  const lineWhy = doc.createElement('span');
  line.append(lineWhy);
  main.append(line);
  function showLine(seen: Measured[], place: Place, why: string | null) {
    const box = seen.find((m) => m.box === place.box);
    if (!box) { line.hidden = true; return; }
    const at = box.rows.find((r) => samePlace(r.row.place, place));
    const y = at ? at.top - 6 : Math.max(box.rect.top, ...box.rows.map((r) => r.bottom)) + 4;
    line.hidden = false;
    line.dataset.state = why ? 'invalid' : 'ok';
    line.style.left = `${box.rect.left}px`;
    line.style.width = `${box.rect.width}px`;
    line.style.top = `${y + win.scrollY - 2}px`;
    lineWhy.textContent = why ? `Not allowed: ${why}` : '';
  }

  // ---- one drag at a time ----
  interface Session { cancel(message?: string): void }
  let session: Session | null = null;
  const active = () => !!session;
  function cancel(message?: string) { session?.cancel(message); }

  type Job = { kind: 'move'; id: string; unit: number } | { kind: 'add'; photo: BuilderPhoto } | { kind: 'size'; id: string };

  /** Where a pointer event is on the dashboard page, wherever it happened. */
  const onPageOf = (e: PointerEvent) => {
    if (e.view !== (win as unknown)) return { x: e.clientX, y: e.clientY };
    const f = frame.element.getBoundingClientRect();
    return { x: e.clientX + f.left, y: e.clientY + f.top };
  };

  function begin(down: PointerEvent, job: Job, { handle = false, source }: { handle?: boolean; source: Element }) {
    if (session || !model.canEdit() || !down.isPrimary || down.pointerType === 'mouse' && down.button !== 0) return;
    const touch = down.pointerType === 'touch';
    const pointerId = down.pointerId;
    const start = onPageOf(down);
    let now = start;
    let dragging = false, done = false, armed = !touch || handle;
    let timer = 0, raf = 0, dirty = true;
    let subject: Subject | null = null;
    let seen: Measured[] = [];
    let target: Target | null = null;
    let trialled: Made | { refused: string } | null = null;
    let key = '';
    let ghost: HTMLElement | null = null;
    let grab = 40;
    let sizing: { left: number; column: number; width: number; way: number; twice: number; min: number; max: number; usual: number } | null = null;
    // Where the person was before they picked this up: a cancel puts them back there.
    const caret = model.lastCaret();
    const cutId = uid();
    const cut = () => cutId;

    const off: (() => void)[] = [];
    const on = <E extends Event>(at: EventTarget, type: string, fn: (e: E) => void, options: AddEventListenerOptions | boolean = true) => {
      at.addEventListener(type, fn as EventListener, options);
      off.push(() => at.removeEventListener(type, fn as EventListener, options));
    };
    session = { cancel: (message) => finish(false, message) };

    for (const at of [window, win]) {
      on<PointerEvent>(at, 'pointermove', (e) => {
        if (e.pointerId !== pointerId) return;
        now = onPageOf(e);
        dirty = true;
        if (!dragging) {
          // A finger that moves before the press has been held is scrolling.
          if (!movedBeyondThreshold(now.x - start.x, now.y - start.y)) return;
          if (!armed) { finish(false); return; }
          lift();
        }
        e.preventDefault();
      });
      on<PointerEvent>(at, 'pointerup', (e) => { if (e.pointerId === pointerId) { now = onPageOf(e); dirty = true; finish(true); } });
      on<PointerEvent>(at, 'pointercancel', (e) => { if (e.pointerId === pointerId) finish(false); });
      on<PointerEvent>(at, 'pointerdown', (e) => { if (e.pointerId !== pointerId) finish(false, dragging ? 'Move cancelled.' : undefined); });
      // While something is in the hand no key reaches the page or the form: Escape puts it back, the others do nothing.
      on<KeyboardEvent>(at, 'keydown', (e) => {
        if (/^(Shift|Control|Alt|Meta)$/.test(e.key)) return;
        if (!dragging) { finish(false); return; }
        e.preventDefault();
        e.stopImmediatePropagation();
        if (e.key === 'Escape') finish(false);
      });
      for (const type of ['keypress', 'keyup', 'beforeinput', 'paste', 'cut']) on(at, type, (e) => { if (dragging) { e.preventDefault(); e.stopImmediatePropagation(); } });
      // The window losing the person's attention; a click into the story page is not that.
      on(at, 'blur', () => { window.setTimeout(() => { if (!done && !document.hasFocus()) finish(false); }); }, false);
      on(at, 'contextmenu', (e) => { if (touch) e.preventDefault(); });
      on(at, 'selectstart', (e) => { if (dragging) e.preventDefault(); });
    }
    on(window, 'resize', () => finish(false), false);
    on(document, 'visibilitychange', () => { if (document.visibilityState === 'hidden') finish(false); });
    on(window, 'scroll', () => { dirty = true; }, false);
    // The browser decides at a touch's first move whether it scrolls, on the element touched (which may leave the page).
    on(source, 'touchmove', (e) => { if ((dragging || touch && armed) && e.cancelable) e.preventDefault(); }, { passive: false });
    if (touch && !handle) timer = window.setTimeout(() => { armed = true; lift(); }, LONG_PRESS_MS);

    function lift() {
      if (dragging || done) return;
      window.clearTimeout(timer);
      model.flush(); // anything the browser typed and not yet taken in belongs to the list before the drag
      if (!model.canEdit()) { finish(false); return; }
      if (job.kind === 'add') {
        const block = bridge.make('image');
        if (!block) { finish(false); return; }
        Object.assign(block, { photoId: job.photo.id, alt: job.photo.alt });
        subject = { base: clone(model.blocks()), block, from: end(''), id: block.id, source: '', unit: -1, photo: true, floats: floats(block), added: true };
        const mine = subject;
        void model.prefetch(block).then(() => { if (!done && subject === mine) { key = ''; dirty = true; } });
      } else {
        subject = subjectFor(job.id, job.kind === 'move' ? job.unit : -1, () => `${cutId}-own`);
      }
      if (!subject) { finish(false); return; }
      dragging = true;
      // Nothing moves on the page yet: what is measured here is what the hand is on.
      if (job.kind === 'size') {
        const image = figureOf(subject.id)?.querySelector('a[data-photo]') ?? figureOf(subject.id);
        if (!image) { dragging = false; finish(false); return; }
        const beside = subject.block.placement === 'left' || subject.block.placement === 'right';
        const [min, max, usual] = beside ? WIDTH.floated : WIDTH.middle;
        const column = prose.getBoundingClientRect().width;
        sizing = { left: start.x, column, width: subject.block.width ?? usual, way: subject.block.placement === 'right' ? -1 : 1, twice: beside ? 1 : 2, min, max, usual };
      } else {
        const element = subject.photo && !subject.added ? figureOf(subject.id) : null;
        if (element) grab = Math.min(Math.max(0, start.y - (frame.element.getBoundingClientRect().top + element.getBoundingClientRect().top)), 120);
      }
      win.getSelection()?.removeAllRanges();
      doc.documentElement.setAttribute('data-dragging', '');
      document.documentElement.classList.add('cv-dragging');
      // Held by something that stays on the page whatever is redrawn. Losing the hold is losing the pointer.
      const holder = source.ownerDocument === doc ? doc.documentElement : source;
      try { holder.setPointerCapture(pointerId); } catch { /* a synthetic pointer has nothing to capture */ }
      on<PointerEvent>(holder, 'lostpointercapture', (e) => { if (e.pointerId === pointerId && e.target === holder) finish(false); }, false);
      if (job.kind !== 'size') {
        ghost = document.createElement('div');
        ghost.className = 'cv-ghost';
        ghost.setAttribute('aria-hidden', 'true');
        const src = job.kind === 'add' ? job.photo.src : subject.photo ? figureOf(subject.id)?.querySelector('img')?.getAttribute('src') : '';
        if (src) { const img = document.createElement('img'); img.src = src; img.alt = ''; ghost.append(img); } else ghost.textContent = nameOf(subject.block);
        document.body.append(ghost);
      }
      // A photo is drawn where it would go; the page without it is what is measured.
      if (subject.photo && job.kind !== 'size') { model.preview(subject.base); seen = measure(subject); model.preview(null); }
      else if (job.kind === 'move') { seen = measure(subject); model.moduleEl(job.id)?.setAttribute('data-lifted', ''); }
      update();
      tick();
    }

    function update() {
      if (!subject) return;
      dirty = false;
      if (ghost) { ghost.style.left = `${now.x + 14}px`; ghost.style.top = `${now.y + 14}px`; }
      const f = frame.element.getBoundingClientRect();
      if (sizing) {
        const s = sizing;
        const width = Math.max(s.min, Math.min(s.max, Math.round(s.width + (now.x - s.left) * s.way * s.twice / s.column * 100)));
        if (String(width) === key) return;
        key = String(width);
        const blocks = clone(model.blocks());
        const block = walkStoryBlocks(blocks).find((b) => b.id === subject!.id)!;
        if (width === s.usual) delete block.width; else block.width = width;
        trialled = { blocks, id: subject.id, unit: -1, cuts };
        model.preview(blocks);
        return;
      }
      const x = now.x - f.left, y = now.y - f.top;
      // Over the bar or the photo panel is not over the page.
      target = now.x >= f.left - 24 && now.x <= f.right + 24 && now.y >= covered() ? targetAt(subject, seen, x, y, y - grab) : null;
      const next = target ? JSON.stringify(target) : '';
      if (next !== key) {
        key = next;
        trialled = target ? trial(subject, target, cut) : null;
        if (subject.photo) model.preview(trialled && 'blocks' in trialled ? trialled.blocks : null);
      }
      if (subject.photo) model.moduleEl(subject.id)?.setAttribute('data-lifted', '');
      // Parts move by a line that shows where they land; a photo is shown there itself.
      if (!subject.photo) {
        if (target && trialled && !samePlace(target.place, subject.from)) showLine(seen, target.place, 'refused' in trialled ? trialled.refused : null);
        else line.hidden = true;
      }
    }

    function tick() {
      if (done) return;
      const under = document.querySelector('.studio-mobile-actions')?.getBoundingClientRect();
      const top = covered();
      const bottom = under && under.height ? under.top : window.innerHeight;
      // Not while the hand is still on what it was picked up from (the panel, the bar's handle).
      const by = dragging && now.y < top && start.y < top ? 0 : autoScrollDelta(now.y - top, bottom - top, 48);
      if (by) { window.scrollBy({ top: by, behavior: 'instant' }); dirty = true; }
      if (dirty) update();
      raf = window.requestAnimationFrame(tick);
    }

    function finish(drop: boolean, message?: string) {
      if (done) return;
      done = true;
      window.clearTimeout(timer);
      window.cancelAnimationFrame(raf);
      for (const remove of off) remove();
      if (!dragging) { session = null; return; }
      if (drop && dirty) { done = false; update(); done = true; }
      try { if (source.ownerDocument === doc) doc.documentElement.releasePointerCapture(pointerId); else source.releasePointerCapture(pointerId); } catch { /* not captured */ }
      doc.documentElement.removeAttribute('data-dragging');
      document.documentElement.classList.remove('cv-dragging');
      ghost?.remove();
      line.hidden = true;
      for (const el of prose.querySelectorAll('[data-lifted]')) el.removeAttribute('data-lifted');
      // The story's own list again, before anything else can look at the page.
      model.preview(null);
      session = null;
      swallowClick();
      if (caret) model.setLast(caret);
      const made = trialled && 'blocks' in trialled ? trialled : null;
      if (drop && subject && made && (sizing || target)) {
        const changed = sizing ? resized(made.blocks, subject.id) : commit(subject, made);
        if (changed) return;
      }
      restoreCaret(caret);
      if (drop && trialled && 'refused' in trialled) model.announce(trialled.refused);
      else model.say(drop ? 'Left where it was.' : message ?? 'Move cancelled.');
    }
  }

  function restoreCaret(caret: ReturnType<Model['lastCaret']>) {
    const module = caret && model.moduleEl(caret.id);
    if (!caret || !module) { model.controlsUpdate?.(); return; }
    if (module.dataset.island !== undefined) module.focus({ preventScroll: true });
    else { const y = window.scrollY; model.setCaret(caret); window.scrollTo({ top: y, behavior: 'instant' }); }
    model.markCurrent();
    model.controlsUpdate?.();
  }
  /** The click a release makes belongs to the drag, not to what is under the pointer. */
  function swallowClick() {
    const swallow = (e: Event) => { e.preventDefault(); e.stopPropagation(); };
    for (const at of [document, doc]) at.addEventListener('click', swallow, true);
    window.setTimeout(() => { for (const at of [document, doc]) at.removeEventListener('click', swallow, true); }, 60);
  }

  // ---- size and side ----
  function widthSaid(block: StoryBlock): string {
    if (block.placement === 'wide') return 'Photo is now wide.';
    if (block.placement === 'full') return 'Photo is now full width.';
    const beside = block.placement === 'left' || block.placement === 'right';
    return `Photo is now ${block.width ?? (beside ? WIDTH.floated[2] : WIDTH.middle[2])}% of the text width.`;
  }
  function changeTo(blocks: StoryBlock[], id: string, said: (block: StoryBlock) => string): boolean {
    const block = walkStoryBlocks(blocks).find((b) => b.id === id)!;
    const start = photoStarts(blocks).get(id);
    if (start?.held) { if (start.lines) block.linesDown = start.lines; else delete block.linesDown; }
    if (JSON.stringify(blocks) === JSON.stringify(model.blocks())) return false;
    const words = `${said(block)}${narrow() ? ' It applies on wider screens.' : ''}`;
    if (!model.commit({ blocks, caret: { id, index: -1, offset: 0 } })) return false;
    model.say(words);
    return true;
  }
  const resized = (blocks: StoryBlock[], id: string) => changeTo(blocks, id, widthSaid);

  /** The photo in hand for the buttons: the one last chosen. */
  function chosen(): StoryBlock | null {
    const caret = model.lastCaret();
    const block = caret && blockOf(caret.id);
    return block && isPhoto(block) && model.canEdit() ? block : null;
  }
  function floats(block: StoryBlock | null): boolean { return !!block && block.type === 'image' && !isFlyer(block); }

  function setSide(side: Side) {
    const block = chosen();
    if (!block || !floats(block)) { model.announce('Only a photo can stand beside the words.'); return; }
    if (findStoryBlockLocation(model.blocks(), block.id)?.section) { model.announce('A photo in a column is always the column’s width. Move it out of the column to put it beside the words.'); return; }
    const blocks = clone(model.blocks());
    const own = walkStoryBlocks(blocks).find((b) => b.id === block.id)!;
    if (side === 'middle') { delete own.placement; delete own.width; delete own.linesDown; }
    else { own.placement = side; if (own.width && own.width > WIDTH.floated[1]) delete own.width; }
    if (!changeTo(blocks, block.id, () => `Photo moved ${side === 'middle' ? 'across the column' : `to the ${side}`}, ${where(blocks, block.id)}.`)) model.say(side === 'middle' ? 'Already across the column.' : `Already on the ${side}.`);
  }

  function resize(by: -1 | 1) {
    const block = chosen();
    if (!block || !floats(block)) { model.announce('Only a photo can be sized.'); return; }
    if (findStoryBlockLocation(model.blocks(), block.id)?.section) { model.announce('A photo in a column is always the column’s width.'); return; }
    const blocks = clone(model.blocks());
    const own = walkStoryBlocks(blocks).find((b) => b.id === block.id)!;
    const beside = own.placement === 'left' || own.placement === 'right';
    const [min, max, usual] = beside ? WIDTH.floated : WIDTH.middle;
    if (own.placement === 'full') { if (by < 0) own.placement = 'wide'; }
    else if (own.placement === 'wide') { if (by > 0) own.placement = 'full'; else delete own.placement; }
    else if (by > 0 && !beside && (own.width ?? 100) >= 100) { own.placement = 'wide'; delete own.width; }
    else {
      const width = Math.max(min, Math.min(max, (own.width ?? usual) + by * WIDTH.step));
      if (width === usual) delete own.width; else own.width = width;
    }
    if (!changeTo(blocks, block.id, widthSaid)) model.say(by < 0 ? 'As small as it can be.' : 'As large as a photo beside text can be.');
  }

  /** One step up or down, as a drag would: a line for a photo beside words, otherwise the next place. */
  function step(by: -1 | 1, at = model.lastCaret()) {
    if (!at || !model.canEdit()) return;
    // Measuring takes the photo off the page for a moment: it gets the focus back whatever happens next.
    const held = (doc.activeElement as HTMLElement | null)?.closest<HTMLElement>('[data-island]')?.dataset.moduleId;
    const keep = () => { if (held && document.activeElement === frame.element) model.moduleEl(held)?.focus({ preventScroll: true }); };
    const ownId = uid(), cutId = uid();
    const subject = subjectFor(at.id, at.index, () => ownId);
    if (!subject) return;
    const cut = () => cutId;
    const beside = subject.floats && !narrow() && (subject.block.placement === 'left' || subject.block.placement === 'right') && !subject.from.box;
    let target: Target | null = null;
    if (beside) {
      model.preview(subject.base);
      const rows = measure(subject)[0].rows.filter((r) => !r.floated);
      model.preview(null);
      const side = subject.block.placement as Side;
      const here = rows.findIndex((r) => samePlace(r.row.place, subject.from));
      const current = here < 0 ? rows.length : here;
      const lines = photoStarts(model.blocks()).get(subject.id)?.lines ?? 0;
      const count = (r: MeasuredRow) => (r.text ? Math.max(1, Math.floor((r.bottom - r.top) / r.line + .2)) : 1);
      const make = (i: number, down: number): Target => ({ place: rows[i]?.row.place ?? end(''), side, lines: down });
      /** How far down it really starts when asked for `down` lines there. */
      const real = (i: number, down: number) => {
        const made = trial(subject, make(i, down), cut);
        return made && 'blocks' in made ? walkStoryBlocks(made.blocks).find((b) => b.id === subject.id)!.linesDown ?? 0 : -1;
      };
      if (by > 0) {
        if (current < rows.length && lines + 1 < count(rows[current]) && real(current, lines + 1) === lines + 1) target = make(current, lines + 1);
        else if (current < rows.length) target = make(current + 1, 0);
      } else if (current < rows.length && lines > 0) target = make(current, lines - 1);
      else if (current > 0) target = make(current - 1, Math.max(0, real(current - 1, count(rows[current - 1]) - 1)));
    } else {
      // Only a photo already across the column, or a part that may go there, steps through the columns.
      const all = places(subject.base).filter((p) => !p.box || (subject.photo ? !subject.block.placement : subject.block.type !== 'section'));
      const here = all.findIndex((p) => samePlace(p, subject.from));
      for (let i = here + by; here >= 0 && i >= 0 && i < all.length && !target; i += by) {
        const next: Target = { place: all[i], side: subject.floats && !narrow() && all[i].box ? 'middle' : null, lines: 0 };
        const made = trial(subject, next, cut);
        if (made && 'blocks' in made) target = next;
      }
    }
    const made = target && trial(subject, target, cut);
    if (!made || !('blocks' in made) || !commit(subject, made)) { keep(); model.say(by < 0 ? 'As high as it can go.' : 'As low as it can go.'); }
  }

  /** Arrow keys on a handle, or Shift and an arrow on a chosen photo. True when the key was one of them. */
  function arrows(event: KeyboardEvent): boolean {
    const key = event.key;
    if (key === 'ArrowUp' || key === 'ArrowDown') { event.preventDefault(); step(key === 'ArrowUp' ? -1 : 1); return true; }
    if (key !== 'ArrowLeft' && key !== 'ArrowRight') return false;
    event.preventDefault();
    const block = chosen();
    if (!block || !floats(block)) return true;
    const order: Side[] = ['left', 'middle', 'right'];
    const now = order.indexOf(block.placement === 'left' ? 'left' : block.placement === 'right' ? 'right' : 'middle');
    setSide(order[Math.max(0, Math.min(2, now + (key === 'ArrowLeft' ? -1 : 1)))]);
    return true;
  }

  // ---- the round handle of the chosen photo ----
  const sizer = doc.createElement('button');
  sizer.type = 'button';
  sizer.className = 'cv-size';
  sizer.hidden = true;
  sizer.setAttribute('aria-label', 'Photo size. Drag, or press the left and right arrow keys.');
  main.append(sizer);
  sizer.addEventListener('pointerdown', (event) => {
    const block = chosen();
    if (!block) return;
    event.preventDefault();
    begin(event, { kind: 'size', id: block.id }, { handle: true, source: sizer });
  });
  sizer.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const way = chosen()?.placement === 'right' ? -1 : 1;
    resize(((event.key === 'ArrowRight' ? 1 : -1) * way) as -1 | 1);
    update();
    sizer.focus({ preventScroll: true });
  });
  function update() {
    const block = chosen();
    const caret = model.lastCaret();
    const can = floats(block) && !findStoryBlockLocation(model.blocks(), block!.id)?.section;
    narrowNote.hidden = !(block && floats(block) && caret?.index === -1 && narrow());
    narrowNote.textContent = WIDER;
    const image = can && !narrow() && caret?.index === -1 && block!.placement !== 'wide' && block!.placement !== 'full'
      ? figureOf(block!.id)?.querySelector('a[data-photo]') : null;
    sizer.hidden = !image;
    if (!image) return;
    const box = image.getBoundingClientRect();
    sizer.style.left = `${(block!.placement === 'right' ? box.left : box.right) - 22}px`;
    sizer.style.top = `${box.bottom + win.scrollY - 22}px`;
    sizer.style.cursor = block!.placement === 'right' ? 'nesw-resize' : 'nwse-resize';
  }
  new (win as Window & typeof globalThis).ResizeObserver(() => { if (!session) update(); }).observe(prose);

  // ---- a photo on the page is picked up by itself ----
  prose.addEventListener('pointerdown', (event) => {
    const figure = (event.target as Element).closest?.('.cv-island > .story-module-image');
    const island = figure?.closest<HTMLElement>('[data-island]');
    if (!figure || !island || !model.canEdit()) return;
    begin(event, { kind: 'move', id: island.dataset.moduleId!, unit: -1 }, { source: event.target as Element });
    // A mouse would start a text selection or the browser's own picture drag; a finger must stay free to scroll.
    if (event.pointerType === 'mouse') { event.preventDefault(); island.focus({ preventScroll: true }); }
  });

  return {
    begin, cancel, active, step, setSide, resize, arrows, update, chosen, floats,
    targetAt, measure, showLine, hideLine: () => { line.hidden = true; }, where, narrow,
    cuts: () => cuts, keepCuts: (made: Cuts) => { cuts = made; },
  };
}
export type Drag = ReturnType<typeof initDrag>;
