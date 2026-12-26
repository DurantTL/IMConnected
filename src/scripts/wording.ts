// The editors' wording suggestions (issue #260): the classic editor, the new editor and Review. It reads the open draft
// after typing pauses and lists what the style guide would write differently. Nothing changes until a person presses
// "Replace", which goes the editor's own way (the field, or the module builder's list), so undo and saving work as for
// typing. Where that is not safe, only "Show" is offered. Nothing here saves anything itself.
import { findWording, inertInMarkdown, type Match } from '../lib/wording';
import { walkStoryBlocks, qaItems, stringItems, type StoryBlock } from '../lib/story-blocks';
import { isRich } from '../lib/canvas-markdown';
import { editorBus } from './editor-bus';
import { revealEditorTarget } from './editor-groups';

const box = document.querySelector<HTMLElement>('[data-wording]');
const data = JSON.parse(document.getElementById('wording-data')?.textContent || '{"words":[],"names":[]}');
const SHOWN = 20;

/** One stretch of the draft: where it is called, what it says, and how to go to it or change one word of it. */
interface Place { where: string; text: string; names?: string[]; show(m: Match): void; replace?: (m: Match) => void }
type Field = HTMLInputElement | HTMLTextAreaElement;

const fieldNamed = (name: string) => (document.getElementById('draft-form') as HTMLFormElement | null ?? document.getElementById('rv-form') as HTMLFormElement | null)?.elements.namedItem(name) as Field | null;
const canvasShown = () => !!editorBus.canvas?.active();
const put = (text: string, m: Match) => text.slice(0, m.start) + m.write + text.slice(m.end);
const typed = (field: Field) => field.dispatchEvent(new Event('input', { bubbles: true }));

/** Selects the words on the new editor's page, inside `scope` where it is known. */
function showOnCanvas(found: string, id?: string) {
  const doc = document.querySelector<HTMLIFrameElement>('iframe.cv-frame')?.contentDocument;
  if (!doc) return;
  const scope = (id && doc.querySelector(`[data-module-id="${CSS.escape(id)}"]`)) || doc.body;
  selectIn(scope, found);
}
function selectIn(scope: Element, found: string, nth = 0) {
  const doc = scope.ownerDocument;
  const walker = doc.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
  let left = nth;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    for (let at = node.textContent!.indexOf(found); at >= 0; at = node.textContent!.indexOf(found, at + 1)) {
      if (left-- > 0) continue;
      const range = doc.createRange();
      range.setStart(node, at); range.setEnd(node, at + found.length);
      const selection = doc.defaultView!.getSelection()!;
      selection.removeAllRanges(); selection.addRange(range);
      node.parentElement?.scrollIntoView({ block: 'center' });
      return;
    }
  }
  scope.scrollIntoView({ block: 'center' });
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
    show: (m) => (canvasShown() ? showOnCanvas(m.found) : showField(field, m)),
    replace: locked ? undefined : (m) => {
      if (field.maxLength > 0 && field.value.length - m.found.length + m.write.length > field.maxLength) return;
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
  return walkStoryBlocks(blocks).flatMap((block) => slots(block).map((slot): Place => {
    const text = slot.get(block);
    return {
      where: slot.where, text,
      show: (m) => {
        if (canvasShown()) { showOnCanvas(m.found, block.id); return; }
        builder.select(block.id, true);
        const fields = [...document.querySelectorAll<Field>('#studio-panel-module textarea, #studio-panel-module input[type="text"]')];
        const field = fields.find((f) => f.value === text) ?? fields.find((f) => f.value.includes(m.found));
        if (field) showField(field, { ...m, start: field.value === text ? m.start : field.value.indexOf(m.found), end: field.value === text ? m.end : field.value.indexOf(m.found) + m.found.length });
      },
      replace: !builder.editable ? undefined : (m) => {
        const next = JSON.parse(JSON.stringify(builder.state().blocks)) as StoryBlock[];
        const target = walkStoryBlocks(next).find((b) => b.id === block.id);
        if (!target || slot.get(target) !== text) return;
        // The new editor types only into what it can write back exactly; a word must not change that.
        const changed = put(text, m);
        if (canvasShown() && block.type === 'text' && !(isRich(text) && isRich(changed))) { showOnCanvas(m.found, block.id); return; }
        slot.set(target, changed);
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
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let text = '';
      for (let node = walker.nextNode(); node; node = walker.nextNode()) text += node.parentElement!.closest('a, code') ? '\u0001'.repeat(node.textContent!.length) : node.textContent;
      return { where: 'Story', text, show: (m: Match) => selectIn(el, m.found) };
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
    const found = places().flatMap((place, at) => findWording(place.text, data.words, names, true).map((m) => ({ place, at, m })));
    const key = JSON.stringify(found.map((f) => [f.at, f.m.start, f.m.found, f.m.write, f.place.text]));
    if (key === last) return;
    const before = count.textContent;
    last = key;
    ul.replaceChildren(...found.slice(0, SHOWN).map(({ at, m }) => {
      const li = element('li');
      const line = element('p', `${places()[at].where}: “${m.found}”. Write “${m.write}”${m.why ? `. ${m.why}` : ''}`);
      const about = `“${m.found}” to “${m.write}”`;
      // Found again at the press, so an older list can never change the wrong words.
      const again = () => {
        const place = places()[at];
        const now = place && findWording(place.text, data.words, names, true).find((x) => x.start === m.start && x.found === m.found);
        return now ? { place, now } : null;
      };
      li.append(line);
      const here = places()[at];
      if (here.replace && inertInMarkdown(here.text, m.start, m.write)) {
        li.append(button('Replace', about, () => {
          const hit = again();
          if (hit) hit.place.replace!(hit.now);
          scan();
          live.textContent = hit ? `Replaced ${about}.` : 'The words have changed since. The list is up to date now.';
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
  // Every script of the page has run by "load", the one that starts the module builder among them.
  const begin = () => { editorBus.builder?.onChange(later); scan(); };
  if (document.readyState === 'complete') begin(); else window.addEventListener('load', begin, { once: true });
}

if (box && data.words.length) start(box);
