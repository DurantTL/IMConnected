// The editors' wording suggestions (issue #260): the classic editor, the new editor and Review. It reads the open draft
// after typing pauses and lists what the style guide would write differently. Nothing changes until a person presses
// "Replace", which goes the editor's own way (the field, or the module builder's list), so undo and saving work as for
// typing. Where that is not safe, only "Show" is offered. Nothing here saves anything itself.
import { findWording, inertInMarkdown, occurrences, type Match } from '../lib/wording';
import { walkStoryBlocks, qaItems, stringItems, type StoryBlock } from '../lib/story-blocks';
import { isRich } from '../lib/canvas-markdown';
import { editorBus } from './editor-bus';
import { revealEditorTarget } from './editor-groups';

const box = document.querySelector<HTMLElement>('[data-wording]');
const data = JSON.parse(document.getElementById('wording-data')?.textContent || '{"words":[],"names":[]}');
const SHOWN = 20;

/** One stretch of the draft: where it is called, what it says, and how to go to it or change one word of it. */
interface Place {
  where: string; text: string; show(m: Match): void;
  /** Absent where the words may only be read. */
  replace?: (m: Match) => void;
  /** Why this one word can't be put in just now, or ''. */
  blocked?: (m: Match) => string;
}
type Field = HTMLInputElement | HTMLTextAreaElement;

const fieldNamed = (name: string) => (document.getElementById('draft-form') as HTMLFormElement | null ?? document.getElementById('rv-form') as HTMLFormElement | null)?.elements.namedItem(name) as Field | null;
const canvasShown = () => !!editorBus.canvas?.active();
const put = (text: string, m: Match) => text.slice(0, m.start) + m.write + text.slice(m.end);
const typed = (field: Field) => field.dispatchEvent(new Event('input', { bubbles: true }));

/** The words of an element as one text, and where each piece of it stands. Lines and items never run together. */
function readElement(scope: Element, skip?: string) {
  const pieces: { node: Node; from: number }[] = [];
  const walker = scope.ownerDocument.createTreeWalker(scope, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  const lineOf = (node: Node) => node.parentElement!.closest('p, li, h1, h2, h3, h4, h5, h6, dt, dd, figcaption, td, th, div');
  let text = '', line: Element | null = null;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.nodeType !== Node.TEXT_NODE) { if (node.nodeName === 'BR') text += '\n'; continue; }
    const now = lineOf(node);
    if (line && now !== line) text += '\n\n';
    line = now;
    pieces.push({ node, from: text.length });
    text += skip && node.parentElement!.closest(skip) ? '\u0001'.repeat(node.textContent!.length) : node.textContent;
  }
  return { text, pieces };
}
function selectRange(scope: Element, pieces: { node: Node; from: number }[], from: number, to: number) {
  const doc = scope.ownerDocument, range = doc.createRange();
  const at = (n: number, end: boolean) => { const p = pieces.findLast((x) => (end ? x.from < n : x.from <= n)) ?? pieces[0]; return [p.node, Math.min(n - p.from, p.node.textContent!.length)] as const; };
  range.setStart(...at(from, false)); range.setEnd(...at(to, true));
  const near = range.startContainer.parentElement!;
  // The caret goes there too, which also puts the panel away on a small screen.
  doc.defaultView!.focus();
  near.closest<HTMLElement>('[contenteditable]:not([contenteditable="false"]), [tabindex]')?.focus({ preventScroll: true });
  const selection = doc.defaultView!.getSelection()!;
  selection.removeAllRanges(); selection.addRange(range);
  near.scrollIntoView({ block: 'center' });
}
/** The words on the new editor's page: the same one of them as in the text, counted from the start of `before` + the text. */
function showOnCanvas(where: string, before: string, text: string, m: Match) {
  const scope = document.querySelector<HTMLIFrameElement>('iframe.cv-frame')?.contentDocument?.querySelector(where);
  if (!scope) return;
  // Left out of the count, as the page doesn't show them: the addresses of links, and "_" around words in italics.
  const seen = `${before}\n\n${text.slice(0, m.start)}`.replace(/\]\((?:[^()\n]|\([^()\n]*\))*\)/g, ']').replace(/^ {0,3}\[[^\]\n]*\]:.*$/gm, '').replace(/(^|[^\p{L}\p{N}_])_+|_+(?![\p{L}\p{N}_])/gu, '$1 ');
  const { text: drawn, pieces } = readElement(scope);
  const nth = occurrences(`${seen}${m.found}`, m.found).length - 1;
  const hit = occurrences(drawn, m.found)[nth];
  // Never another word instead: typing would replace it.
  if (hit) selectRange(scope, pieces, hit[0], hit[1]);
  else scope.scrollIntoView({ block: 'center' });
}
function showField(field: Field, m: Match) {
  const closed = field.closest('details:not([open])');
  if (closed) (closed as HTMLDetailsElement).open = true;
  revealEditorTarget(field);
  field.focus({ preventScroll: true });
  field.setSelectionRange(m.start, m.end);
  field.scrollIntoView({ block: 'center' });
}
/** A plain field, as if typed: the browser's own undo takes it back. */
function typeInto(field: Field, m: Match) {
  showField(field, m);
  if (!document.execCommand('insertText', false, m.write)) { field.setRangeText(m.write, m.start, m.end, 'end'); typed(field); }
}

/** A headline, summary or the Markdown story. */
function fieldPlace(where: string, name: 'title' | 'dek' | 'body'): Place | null {
  const field = fieldNamed(name);
  if (!field) return null;
  const locked = field.disabled || field.readOnly || !!field.closest('fieldset:disabled');
  return {
    where, text: field.value,
    show: (m) => (canvasShown() ? showOnCanvas({ title: '[data-title]', dek: '[data-dek]', body: '.prose' }[name], '', field.value, m) : showField(field, m)),
    blocked: (m) => (field.maxLength > 0 && field.value.length - m.found.length + m.write.length > field.maxLength ? `It would be longer than ${field.maxLength} characters.` : ''),
    replace: locked ? undefined : (m) => {
      if (!canvasShown()) { typeInto(field, m); return; }
      // The new editor: one step of the builder's own history, then the field as the canvas writes it.
      if (name === 'body') editorBus.builder?.remember(); else editorBus.builder?.rememberField(name);
      field.value = put(field.value, m);
      typed(field);
    },
  };
}

type Slot = { get(b: StoryBlock): string; set(b: StoryBlock, v: string): void; where: string };
/** The words of one module. Quotations are someone's own words and are never looked at. */
function slots(b: StoryBlock): Slot[] {
  const own = (where: string, key: 'text' | 'heading'): Slot => ({ where, get: (x) => x[key] ?? '', set: (x, v) => { x[key] = v; } });
  if (b.type === 'text') return [own('Story', 'text')];
  if (b.type === 'heading') return [own('Heading', 'text')];
  if (b.type === 'list') return stringItems(b).map((_, i): Slot => ({ where: 'List', get: (x) => stringItems(x)[i], set: (x, v) => { (x.items as string[])[i] = v; } }));
  if (b.type === 'factbox') return [own('Fact box', 'heading'), ...stringItems(b).map((_, i): Slot => ({ where: 'Fact box', get: (x) => stringItems(x)[i], set: (x, v) => { (x.items as string[])[i] = v; } }))];
  if (b.type === 'timeline') return [own('Timeline', 'heading'), ...(b.entries ?? []).flatMap((_, i) => (['label', 'text'] as const).map((key): Slot => ({ where: 'Timeline', get: (x) => x.entries![i][key] ?? '', set: (x, v) => { x.entries![i][key] = v; } })))];
  if (b.type === 'qa') return qaItems(b).flatMap((_, i) => (['question', 'answer'] as const).map((key): Slot => ({ where: 'Q&A', get: (x) => qaItems(x)[i][key] ?? '', set: (x, v) => { qaItems(x)[i][key] = v; } })));
  return [];
}

function modulePlaces(blocks: StoryBlock[]): Place[] {
  const builder = editorBus.builder!;
  return walkStoryBlocks(blocks).flatMap((block) => slots(block).map((slot, i, all): Place => {
    const text = slot.get(block);
    return {
      where: slot.where, text,
      show: (m) => {
        if (canvasShown()) { showOnCanvas(`[data-module-id="${CSS.escape(block.id)}"]`, all.slice(0, i).map((s) => s.get(block)).join('\n\n'), text, m); return; }
        builder.select(block.id, true);
        const fields = [...document.querySelectorAll<Field>('#studio-panel-module textarea, #studio-panel-module input[type="text"]')];
        const field = fields.find((f) => f.value === text) ?? fields.find((f) => f.value.includes(text));
        if (field) {
          // A list's items are lines of one box: the line that is the item, before one that only holds its words.
          const line = `\n${field.value}\n`.indexOf(`\n${text}\n`), from = line < 0 ? field.value.indexOf(text) : line; showField(field, { ...m, start: from + m.start, end: from + m.end }); }
      },
      // The new editor types only into what it can write back exactly; a word must not change that.
      blocked: (m) => (canvasShown() && block.type === 'text' && !(isRich(text) && isRich(put(text, m))) ? 'This part is changed with “Edit as text”.' : ''),
      replace: !builder.editable ? undefined : (m) => {
        const next = JSON.parse(JSON.stringify(builder.state().blocks)) as StoryBlock[];
        const target = walkStoryBlocks(next).find((b) => b.id === block.id);
        if (!target || slot.get(target) !== text) return;
        slot.set(target, put(text, m));
        builder.remember();
        builder.apply(next);
      },
    };
  }));
}

/** Review's drawn story, for a story built from modules or one that may only be read: words are shown, never changed. */
function drawnPlaces(): Place[] {
  return [...document.querySelectorAll<HTMLElement>('.rv-text :is(p, li, h2, h3, h4, dt, dd)')]
    .filter((el) => !el.closest('blockquote, figure') && !el.querySelector('p, li'))
    .map((el) => {
      const { text, pieces } = readElement(el, 'a, code');
      return { where: 'Story', text, show: (m: Match) => selectRange(el, pieces, m.start, m.end) };
    });
}

function places(): Place[] {
  const review = !!document.getElementById('rv-form');
  const state = editorBus.builder?.state();
  const list = [fieldPlace('Headline', 'title'), fieldPlace('Summary', 'dek')].filter((p): p is Place => !!p);
  if (state?.modular) list.push(...modulePlaces(state.blocks));
  else {
    const body = fieldPlace('Story', 'body');
    if (body) list.push(body);
    else if (review) list.push(...drawnPlaces());
  }
  return list;
}

function start(box: HTMLElement) {
  const ul = box.querySelector('ul')!;
  const count = box.querySelector<HTMLElement>('[data-wording-count]')!;
  const more = box.querySelector<HTMLElement>('[data-wording-more]')!;
  const live = box.querySelector<HTMLElement>('[data-wording-live]')!;
  let timer = 0, last = '';

  const element = <K extends keyof HTMLElementTagNameMap>(tag: K, text = '') => Object.assign(document.createElement(tag), { textContent: text });
  function button(label: string, about: string, act: () => void) {
    const b = element('button', label);
    b.type = 'button';
    b.setAttribute('aria-label', `${label}: ${about}`);
    b.addEventListener('click', act);
    return b;
  }

  function scan() {
    clearTimeout(timer);
    const names = [...data.names, ...['author', 'church'].map((n) => fieldNamed(n)?.value ?? '')];
    const list = places();
    const found = list.flatMap((place, at) => findWording(place.text, data.words, names, true).map((m) => ({ place, at, m })));
    const key = JSON.stringify(found.map((f) => [f.at, f.m.start, f.m.found, f.m.write, f.place.text, f.place.blocked?.(f.m)]));
    if (key === last) return;
    const before = count.textContent;
    last = key;
    ul.replaceChildren(...found.slice(0, SHOWN).map(({ place: here, at, m }) => {
      const li = element('li');
      const line = element('p', `${here.where}: “${m.found}”. Write “${m.write}”${m.why ? `. ${m.why}` : ''}`);
      const about = `“${m.found}” to “${m.write}”`;
      // Found again at the press, so an older list can never change the wrong words.
      const again = () => {
        const place = places()[at];
        const now = place && findWording(place.text, data.words, names, true).find((x) => x.start === m.start && x.found === m.found);
        return now ? { place, now } : null;
      };
      li.append(line);
      if (here.replace && !here.blocked?.(m) && inertInMarkdown(here.text, m.start, m.write, m.end)) {
        li.append(button('Replace', about, () => {
          const hit = again(), why = hit ? hit.place.blocked?.(hit.now) ?? '' : '';
          if (hit && !why) hit.place.replace!(hit.now);
          scan();
          live.textContent = why ? `Not replaced. ${why}` : hit ? `Replaced ${about}.` : 'The words have changed since. The list is up to date now.';
          (ul.querySelector('button') ?? box.querySelector<HTMLElement>('h3'))?.focus({ preventScroll: true });
        }));
      }
      li.append(button('Show', about, () => { const hit = again(); if (hit) hit.place.show(hit.now); else scan(); }));
      return li;
    }));
    count.textContent = found.length ? `(${found.length})` : '';
    more.hidden = found.length <= SHOWN;
    more.textContent = `And ${found.length - SHOWN} more.`;
    box.hidden = !found.length;
    if (found.length && count.textContent !== before) live.textContent = `${found.length} wording ${found.length === 1 ? 'suggestion' : 'suggestions'}.`;
  }

  box.querySelector('h3')!.tabIndex = -1;
  const later = () => { clearTimeout(timer); timer = window.setTimeout(scan, 700); };
  document.addEventListener('input', later, true);
  // The list moves between the classic and the new editor, and what may be replaced differs between them.
  let home = box.parentElement;
  new MutationObserver(() => { if (box.parentElement !== home) { home = box.parentElement; later(); } }).observe(document.body, { childList: true, subtree: true });
  // Every script of the page has run by "load", the one that starts the module builder among them.
  const begin = () => { editorBus.builder?.onChange(later); scan(); };
  if (document.readyState === 'complete') begin(); else window.addEventListener('load', begin, { once: true });
}

if (box && data.words.length) start(box);
