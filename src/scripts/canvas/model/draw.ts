// Drawing the page: the server's render (header, photos and every part without words) and the parts with words, which are
// built here and left alone while they say what the module list says.
import { order, editable as canType } from '../../../lib/canvas-ops';
import { photoStarts, photoSizeAttrs, floated, PHOTO_SIZE_CSS, usesPhotoSize } from '../../../lib/photo-float';
import { storyBlocksToMarkdown, type StoryBlock } from '../../../lib/story-blocks';
import type { BuilderBridge } from '../../editor-bus';
import type { Frame } from '../frame';
import { textModule } from '../view';
import { nameOf } from '../words-for-parts';
import type { State } from './state';

interface Deps {
  form: HTMLFormElement;
  bridge: BuilderBridge;
  frame: Frame;
  state: State;
  user: string;
  /** The headline and summary elements, which stay while the header around them is replaced. */
  words: () => { hold(): () => void; mount(article: HTMLElement): void } | null;
  drawn: () => void;
  /** Is something being dragged? A new render then waits: it must not replace what is in the hand. */
  dragging: () => boolean;
}

export function createDrawing({ form, bridge, frame, state, user, words, drawn: afterRender, dragging }: Deps) {
  const { doc, win } = frame;
  const url = form.action.replace('/api/admin/drafts/', '/admin/drafts/').replace(/\/save$/, '/canvas');

  const main = doc.createElement('main');
  main.id = 'main';
  const wrap = doc.createElement('div');
  wrap.className = 'wrap';
  const article = doc.createElement('article');
  article.className = 'article';
  const prose = doc.createElement('div');
  prose.className = 'prose';
  prose.id = 'article-body';
  prose.dataset.host = '';
  article.append(prose);
  wrap.append(article);
  main.append(wrap);
  doc.body.append(main);
  if (bridge.editable) article.dataset.editing = '';
  const sizeStyle = doc.createElement('style');
  sizeStyle.textContent = PHOTO_SIZE_CSS;

  // ---- what the page holds that the browser has changed since it was last looked at ----
  /** A text module's element and what it was built to say; gone from here once anything in it changes. */
  const clean = new WeakMap<Element, string>();
  const changed = new Set<string>();
  /** Told when the page changes other than by a redraw here (the typing handler has usually taken it by then). */
  let outside = () => {};
  const observer = new (win as Window & typeof globalThis).MutationObserver((records) => { note(records); window.setTimeout(() => outside()); });
  /** True once anything here changed other than by a redraw, until the model has looked. */
  let touched = false;
  function note(records: MutationRecord[]) {
    if (records.length) touched = true;
    for (const record of records) {
      const target = record.target.nodeType === 1 ? record.target as Element : record.target.parentElement;
      const module = target?.closest<HTMLElement>('[data-module-id]');
      if (module) { clean.delete(module); changed.add(module.dataset.moduleId!); }
    }
  }
  observer.observe(prose, { childList: true, characterData: true, subtree: true });
  /** The parts changed by the browser (or a tool in it) since the last time this was asked. */
  function takeChanged(): string[] {
    note(observer.takeRecords());
    touched = false;
    const ids = [...changed];
    changed.clear();
    return ids;
  }
  const says = (block: StoryBlock) => JSON.stringify([block.type, block.level, block.align, block.spacing, block.text, block.items]);

  /** While something is being dragged: the list the page is drawn from instead, which nothing else sees. */
  let override: StoryBlock[] | null = null;

  // ---- the server's render ----
  const rendered = new Map<string, Element>();
  let body: Node[] = [];
  let lastSignature = '';
  let timer = 0;
  let sequence = 0;
  let drawnOnce = false;

  function signature(): string {
    const data = new FormData(form);
    const out: string[] = [];
    for (const [name, value] of data) {
      if (['title', 'dek', 'body', 'storyBlocks', 'version', 'page_user'].includes(name)) continue;
      out.push(`${name}=${typeof value === 'string' ? value : value.name}`);
    }
    const now = state.read();
    const bare = (list: StoryBlock[]): unknown[] => list.map((b) => {
      if (b.content) return { ...b, content: b.content.map(bare) };
      if (!canType(b)) return b;
      return { id: b.id, type: b.type, level: b.level };
    });
    // A Markdown story the canvas can't type into is drawn from its body, so a change there draws it again.
    return JSON.stringify([out, now.virtual ? (state.typeable(now) ? 'markdown' : bridge.state().body) : bare(now.blocks)]);
  }

  async function render() {
    // Nothing is asked for while something is in the hand: it could not be placed, and a long story takes a while to draw.
    if (dragging()) { schedule(); return; }
    const wanted = signature();
    // Counted before the early return: going back to what is already drawn makes an answer still on its way old (issue #354).
    const mine = ++sequence;
    if (wanted === lastSignature) return;
    const answer = await frame.fetch(url, new FormData(form), user);
    if (mine !== sequence) return;
    if (dragging()) { schedule(); return; }
    if (!answer) {
      if (!drawnOnce) state.announce('The page could not be drawn just now. Your text is safe; “Back to the classic editor” works as usual.');
      return;
    }
    lastSignature = wanted;
    place(answer);
  }
  const schedule = () => { window.clearTimeout(timer); timer = window.setTimeout(() => void render(), 300); };

  function place(answer: Document) {
    frame.dress(answer);
    const source = answer.querySelector('article.article')!;
    const serverProse = source.querySelector(':scope > .prose')!;
    article.className = source.getAttribute('class') ?? 'article';
    const section = source.getAttribute('data-sec');
    if (section) article.dataset.sec = section; else delete article.dataset.sec;
    rendered.clear();
    for (const el of serverProse.querySelectorAll('[data-module-id]')) rendered.set((el as HTMLElement).dataset.moduleId!, el);
    body = [...serverProse.children];
    // Everything around the text is replaced; the text itself stays where it is, with the caret in it.
    const before: Node[] = [], after: Node[] = [];
    let past = false;
    for (const child of source.children) {
      if (child === serverProse) { past = true; continue; }
      if (child.matches('.share, script, style')) continue;
      (past ? after : before).push(frame.adopt(child));
    }
    const held = words()?.hold();
    for (const child of [...article.children]) if (child !== prose) child.remove();
    prose.before(...before);
    prose.after(...after);
    words()?.mount(article);
    held?.();
    drawnOnce = true;
    reconcile();
    afterRender();
  }

  /** Asks for the look of a photo part the page does not hold yet (one being dragged in from the panel). */
  async function prefetch(block: StoryBlock): Promise<void> {
    const data = new FormData(form);
    data.set('storyBlocks', JSON.stringify([block]));
    data.set('body', storyBlocksToMarkdown([block])); // the server insists the two agree
    const answer = await frame.fetch(url, data, user);
    const el = answer?.querySelector(`article.article .prose [data-module-id="${CSS.escape(block.id)}"]`);
    if (el) rendered.set(block.id, el);
  }

  // ---- the parts in the text ----
  const islands = new Map<string, { el: HTMLElement; source: Element | null; words: string }>();
  /** What each thing without typing in it said when it was made: photos and other parts, and the canvas's own buttons. */
  const made = new WeakMap<Element, string>();
  /** Has something put words inside one of those? They could never be saved from there. */
  const intruded = () => [...prose.querySelectorAll('[data-island], .cv-action:not([data-island] .cv-action), .story-photo-clear')].some((el) => made.has(el) && el.textContent !== made.get(el));

  function island(block: StoryBlock, n: number, total: number, editableNow: boolean): HTMLElement {
    const source = rendered.get(block.id) ?? null;
    const unreadable = ['text', 'quote', 'heading', 'list'].includes(block.type);
    const key = `${editableNow}/${nameOf(block)}`;
    const label = `${nameOf(block)}, part ${n} of ${total}.${editableNow ? ' Press Enter for its settings.' : ''}`;
    const cached = islands.get(block.id);
    if (cached && cached.source === source && cached.words === key) { cached.el.setAttribute('aria-label', label); return cached.el; }
    const el = doc.createElement('div');
    el.className = 'cv-island';
    el.dataset.moduleId = block.id;
    el.dataset.island = '';
    el.contentEditable = 'false';
    el.setAttribute('role', 'group');
    el.setAttribute('aria-label', label);
    if (editableNow) el.tabIndex = 0;
    if (source) {
      const copy = frame.adopt(source) as HTMLElement;
      for (const node of [copy, ...copy.querySelectorAll<HTMLElement>('[data-module-id]')]) delete node.dataset.moduleId;
      for (const control of copy.querySelectorAll<HTMLElement>('a, button, input, select, textarea, summary')) control.tabIndex = -1;
      el.append(copy);
    }
    if (!source || !el.textContent?.trim() && !el.querySelector('img, hr, iframe')) {
      const empty = doc.createElement('p');
      empty.className = 'cv-empty';
      empty.textContent = emptyWords(block);
      el.append(empty);
    }
    if (unreadable && editableNow) {
      const action = doc.createElement('button');
      action.type = 'button';
      action.className = 'cv-action';
      action.textContent = 'Edit as text';
      action.dataset.editAsText = block.id;
      el.append(action);
    }
    islands.set(block.id, { el, source, words: key });
    made.set(el, el.textContent!);
    return el;
  }
  function emptyWords(block: StoryBlock): string {
    const name = nameOf(block);
    if (block.type === 'divider' || block.type === 'section') return name;
    if (block.type === 'image' || block.type === 'flyer') return `${name}: choose a photo in its settings.`;
    if (block.type === 'gallery') return 'Photo gallery: choose photos in its settings.';
    if (block.type === 'button') return 'Button: add a label and a link in its settings.';
    if (block.type === 'audio') return 'Audio: upload a recording or add a link in its settings.';
    if (block.type === 'clip') return 'Video: upload a clip in its settings.';
    if (block.type === 'video') return 'Video: add a YouTube or Vimeo link in its settings.';
    return `${name}: add its words in its settings.`;
  }

  const current = (parent: Node, wanted: Node[]) => {
    // What goes is taken out first, so nothing that stays has to move: moving a line would lose the caret in it.
    const keep = new Set(wanted);
    for (const node of [...parent.childNodes]) if (!keep.has(node)) node.remove();
    for (const [i, node] of wanted.entries()) {
      let there: Node | null = parent.childNodes[i] ?? null;
      // A photo that moved later steps out of the way, so the lines it passed stay put (and are not laid out again).
      if (there && there !== node && parent.childNodes[i + 1] === node && (there as HTMLElement).matches?.('.cv-island, .story-photo-clear')) { parent.removeChild(there); there = node; }
      if (there !== node) parent.insertBefore(node, there);
    }
  };
  const sections = new Map<string, HTMLElement>();
  const clears = new Map<string, HTMLElement>();
  const button = (text: string, data: Record<string, string>) => {
    const el = doc.createElement('button');
    el.type = 'button';
    el.className = 'cv-action';
    el.contentEditable = 'false';
    el.textContent = text;
    Object.assign(el.dataset, data);
    made.set(el, text);
    return el;
  };
  let endButton: HTMLElement | null = null;
  const columnButtons = new Map<string, HTMLElement>();
  const moduleEl = (id: string) => prose.querySelector<HTMLElement>(`[data-module-id="${CSS.escape(id)}"]`);

  /** Puts the parts in the order of the module list. `again` names parts to build afresh whatever they say. */
  function reconcile(again: readonly string[] | 'all' = []) {
    const now = override ? { ...state.read(), blocks: override } : state.read();
    const editableNow = state.canEdit();
    note(observer.takeRecords());
    const existing = new Map<string, HTMLElement>();
    for (const el of prose.querySelectorAll<HTMLElement>('[data-module-id]')) existing.set(el.dataset.moduleId!, el);
    if (again === 'all') islands.clear();
    if (now.virtual && !state.typeable(now)) {
      // Markdown the canvas can't take apart: the page as the server draws it.
      const notice = doc.createElement('p');
      notice.className = 'cv-empty';
      notice.textContent = 'This story is written in Markdown with parts the new editor can’t change yet. Use the classic editor for its text.';
      current(prose, [...(bridge.editable ? [notice] : []), ...body.map((node) => frame.adopt(node))]);
      prose.contentEditable = 'false';
      prose.removeAttribute('role');
      prose.removeAttribute('aria-label');
      prose.tabIndex = -1;
      observer.takeRecords();
      return;
    }
    prose.contentEditable = String(editableNow);
    if (editableNow) { prose.setAttribute('role', 'group'); prose.setAttribute('aria-label', 'Story text'); prose.spellcheck = true; }
    const starts = photoStarts(now.blocks);
    const total = order(now.blocks).length;
    let n = 0;
    const build = (list: StoryBlock[]): Node[] => list.flatMap((block): Node[] => {
      if (block.type === 'section') {
        let el = sections.get(block.id);
        if (!el) { el = doc.createElement('div'); el.className = 'story-module story-section'; el.dataset.section = block.id; sections.set(block.id, el); }
        if (block.align) el.dataset.align = block.align; else delete el.dataset.align;
        if (block.spacing) el.dataset.spacing = block.spacing; else delete el.dataset.spacing;
        const columns = block.content ?? [];
        el.dataset.columns = String(columns.length);
        const boxes = [...el.querySelectorAll<HTMLElement>(':scope > .story-section-column')].slice(0, columns.length);
        while (boxes.length < columns.length) { const column = doc.createElement('div'); column.className = 'story-section-column'; boxes.push(column); }
        // Only its columns: anything else put in the part is taken out.
        current(el, boxes);
        columns.forEach((column, i) => {
          const nodes = build(column);
          // A column with nothing in it (the classic editor allows that) can still be written in.
          if (!nodes.length && editableNow) {
            const key = `${block.id}:${i}`;
            let write = columnButtons.get(key);
            if (!write) columnButtons.set(key, write = button(`Write in column ${i + 1}`, { writeColumn: key }));
            nodes.push(write);
          }
          current(boxes[i], nodes);
        });
        return [el];
      }
      n++;
      if (!canType(block)) {
        const el = island(block, n, total, editableNow);
        const figure = el.querySelector<HTMLElement>('.story-module-image');
        if (figure && block.type === 'image') {
          // As the renderer writes it, at once: the side, the width and the start line, which also follows the words
          // beside the photo as they are typed.
          const attrs = photoSizeAttrs(block, starts.get(block.id)?.lines ?? 0);
          if (block.placement) figure.dataset.placement = block.placement; else delete figure.dataset.placement;
          figure.toggleAttribute('data-photo-width', attrs.includes(' data-photo-width'));
          figure.toggleAttribute('data-photo-lines', attrs.includes(' data-photo-lines'));
          const style = /style="([^"]*)"/.exec(attrs)?.[1];
          if (style) figure.setAttribute('style', style); else figure.removeAttribute('style');
        }
        if (floated(block) && starts.get(block.id)?.lines && block !== now.blocks[0]) {
          let clear = clears.get(block.id);
          if (!clear) { clear = doc.createElement('div'); clear.className = 'story-photo-clear'; clear.style.clear = 'both'; clear.contentEditable = 'false'; clears.set(block.id, clear); made.set(clear, ''); }
          return [clear, el];
        }
        return [el];
      }
      let old = existing.get(block.id);
      if (old && (again === 'all' || again.includes(block.id))) { old.dataset.canvas = ''; clean.delete(old); }
      const want = says(block);
      // Nothing changed it and it was built for these words: nothing to read, however long it is.
      const el = old && clean.get(old) === want ? old : textModule(doc, block, old, editableNow);
      clean.set(el, want);
      const name = `${nameOf(block)}, part ${n} of ${total}`;
      if (editableNow) {
        if (block.type === 'text' || block.type === 'quote') { el.setAttribute('role', 'textbox'); el.setAttribute('aria-multiline', 'true'); el.setAttribute('aria-label', name); }
        else if (block.type === 'list') el.setAttribute('aria-label', name);
        else el.setAttribute('aria-description', name);
      }
      return [el];
    });
    for (const el of [endButton, ...columnButtons.values()]) if (el) el.textContent = made.get(el)!;
    for (const el of clears.values()) el.textContent = '';
    const nodes = build(now.blocks);
    // A story that ends on a photo still needs somewhere to go on writing.
    const last = order(now.blocks).at(-1)?.block;
    if (editableNow && (!last || !canType(last))) {
      endButton ??= button('Write below', { writeBelow: '' });
      nodes.push(endButton);
    }
    // A photo or other part with the focus keeps it, though drawing again (or moving it) makes or moves its element.
    const focused = (doc.activeElement as HTMLElement | null)?.closest<HTMLElement>('[data-island]')?.dataset.moduleId;
    current(prose, nodes);
    // Only while the person is on the page: a redraw never takes the focus from the sidebar or a button.
    if (focused && document.activeElement === frame.element && !doc.activeElement?.closest('[data-island]')) moduleEl(focused)?.focus({ preventScroll: true });
    if (usesPhotoSize(now.blocks)) { if (!sizeStyle.isConnected) doc.head.append(sizeStyle); } else sizeStyle.remove();
    // What was just done here is not a change the browser made.
    observer.takeRecords();
  }

  return {
    article, prose, moduleEl, reconcile, takeChanged, schedule, render, prefetch,
    /** Draws the page from another list (a drag), or from the story's own again (null). */
    preview(blocks: StoryBlock[] | null) { override = blocks; reconcile(); },
    onOutside(fn: () => void) { outside = fn; },
    /** Is there a change the model has not looked at? */
    pending() { note(observer.takeRecords()); return touched; },
    intruded,
    /** The element says these words now (it was typed into and the module took them). */
    trust(el: Element, block: StoryBlock) { note(observer.takeRecords()); changed.delete(block.id); clean.set(el, says(block)); },
    forget() { lastSignature = ''; },
  };
}
export type Drawing = ReturnType<typeof createDrawing>;
