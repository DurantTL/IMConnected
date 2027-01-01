// What the canvas holds and how it is changed, put together from its parts:
//   model/state.ts    what there is to show, and messages
//   model/draw.ts     the server's render and the parts with words
//   model/caret.ts    the caret and selection as places in the module list
//   model/changes.ts  planned changes and typing
import { order, editable as canType } from '../../lib/canvas-ops';
import { editorBus } from '../editor-bus';
import { findPlace } from '../preview-place';
import type { BuilderBridge } from '../editor-bus';
import type { Frame } from './frame';
import { createCaret, type Selection } from './model/caret';
import { createChanges } from './model/changes';
import { createDrawing } from './model/draw';
import { createState } from './model/state';

export type { Selection };
export interface Setup { root: HTMLElement; host: HTMLElement; form: HTMLFormElement; bridge: BuilderBridge; frame: Frame }
export interface Words { sync(): void; hold(): () => void; mount(article: HTMLElement): void; focus(which: 'title' | 'dek', end?: boolean): void }

export function createModel({ root, host, form, bridge, frame }: Setup) {
  const { doc, win } = frame;
  const state = createState(bridge, host);
  /** True once the person has used the page since it was opened: nothing may then move their caret by itself. */
  let used = false;
  const drawing = createDrawing({
    form, bridge, frame, state, user: root.dataset.user ?? '',
    words: () => model.words,
    drawn: () => { caret.rescue(); caret.mark(); model.controlsUpdate?.(); },
    dragging: () => !!model.isDragging?.(),
  });
  const caret = createCaret({ host, frame, bridge, state, drawing });
  const changes = createChanges({ host, bridge, state, drawing, caret, composing: () => model.composing, dragging: () => !!model.isDragging?.() });
  for (const type of ['pointerdown', 'keydown', 'wheel', 'touchstart']) {
    doc.addEventListener(type, () => { used = true; }, true);
    host.addEventListener(type, () => { used = true; }, true);
  }

  const model = {
    doc, win, frame, host, root, form, bridge,
    prose: drawing.prose,
    article: drawing.article,
    composing: false,
    words: null as Words | null,
    controlsUpdate: null as null | (() => void),
    isDragging: null as null | (() => boolean),
    /** Drawn from a trial list while something is dragged, and back with null. */
    preview: drawing.preview,
    prefetch: drawing.prefetch,
    /** Said to screen readers only: a note above the page would move it under the person's hand. */
    say: state.say,
    blocks: state.blocks,
    canEdit: state.canEdit,
    read: state.read,
    announce: state.announce,
    moduleEl: drawing.moduleEl,
    reconcile: drawing.reconcile,
    commit: changes.commit,
    typed: changes.typed,
    typingKey: changes.typingKey,
    flush: changes.flush,
    selection: caret.selection,
    setCaret: caret.set,
    caretAt: caret.caretAt,
    caretRect: caret.rect,
    reveal: caret.reveal,
    length: caret.length,
    markCurrent: caret.mark,
    lastCaret: caret.last,
    rescueCaret: caret.rescue,
    setLast: caret.setLast,
    /** The builder's list changed (here or in the sidebar), or an undo ran. */
    changed() { drawing.reconcile(); model.words?.sync(); drawing.schedule(); caret.mark(); model.controlsUpdate?.(); },
    scheduleRender: drawing.schedule,
    /** Editable, but not on the page: its Markdown holds something the page can't take apart. */
    readOnly: () => bridge.editable && !state.canEdit(),
    restore(value: unknown) {
      const c = value as (import('../../lib/canvas-ops').Caret & { field?: 'title' | 'dek' }) | null | undefined;
      drawing.reconcile();
      model.words?.sync();
      if (c && typeof c.id === 'string' && drawing.moduleEl(c.id)) caret.set(c);
      else if (c?.field) model.words?.focus(c.field, true);
    },
    open(focus: boolean) {
      used = false;
      state.forget();
      drawing.forget();
      drawing.reconcile();
      model.words?.sync();
      // The first drawing arrives later: by then the person may be writing already, and stays where they are.
      // Asked for a part (from the preview): shown there, with no caret set that would pull the page back to the start.
      const asked = !!editorBus.openAt;
      void drawing.render().then(() => { if (asked) void model.showPart(); else if (focus && !used) model.goTo('body'); });
      model.controlsUpdate?.();
    },
    /** Scrolls to the line asked for in `editorBus.openAt` and gives the page the keyboard. Never once the person has started. */
    async showPart() {
      const at = editorBus.openAt;
      editorBus.openAt = null;
      if (used) return;
      frame.element.focus({ preventScroll: true });
      // The dashboard can only scroll to a place once the frame is as tall as its page, photos included.
      const doc = frame.element.contentDocument;
      const body = doc?.getElementById('article-body');
      if (!doc || !body) return;
      await Promise.race([Promise.all([...doc.images].map((img) => img.decode().catch(() => {}))), new Promise((done) => setTimeout(done, 2000))]);
      if (used) return;
      frame.element.style.height = `${Math.ceil(doc.documentElement.getBoundingClientRect().height)}px`;
      frame.element.contentWindow?.scrollTo(0, 0);
      const target = at ? findPlace(body, at) : null;
      const tall = !target || target.getBoundingClientRect().height > window.innerHeight / 2;
      (target ?? frame.element).scrollIntoView({ block: tall ? 'start' : 'center' });
    },
    goTo(where: 'title' | 'body') {
      if (where === 'title') { model.words?.focus('title', true); frame.element.scrollIntoView({ block: 'nearest' }); return; }
      if (!state.canEdit()) { frame.element.focus({ preventScroll: true }); return; }
      const first = order(state.blocks())[0]?.block;
      if (first) caret.set(canType(first) ? { id: first.id, index: 0, offset: 0 } : { id: first.id, index: -1, offset: 0 });
    },
  };
  // Asked for by a press while the page is already showing: what was done on it before doesn't count.
  editorBus.showPart = () => { used = false; void model.showPart(); };
  return model;
}
export type Model = ReturnType<typeof createModel>;
