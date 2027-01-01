// "Edit on the page" (issue #347): which line of the story is at the top of the preview, and the same line in the new
// editor. The two are drawn differently (ids only for modules, soft breaks as spaces), so a line is known by its words
// with the spaces left out, its module, and its place among that module's lines.
export interface Place { id?: string; index: number; text: string }

const LINES = 'p, h2, h3, h4, li, blockquote, figure, hr';
const words = (el: Element) => (el.textContent ?? '').replace(/\s+/g, '').slice(0, 60);
/** The innermost lines only: a quote or list item holding paragraphs is counted by its paragraphs. */
const lines = (scope: Element) => [...scope.querySelectorAll<HTMLElement>(LINES)].filter((el) => !el.querySelector(LINES));
const moduleOf = (el: Element) => el.closest<HTMLElement>('[data-module-id]');

/** The first line still in sight in the preview, or null at the very top. */
export function placeInPreview(doc: Document, scrolled: number): Place | null {
  const body = doc.getElementById('article-body');
  if (!body || scrolled <= 0) return null;
  const all = lines(body);
  let at = all.findIndex((el) => el.getBoundingClientRect().bottom > 40);
  if (at < 0) return null;
  while (at > 0 && !words(all[at])) at--; // a picture or a divider: the words before it
  const line = all[at];
  const module = moduleOf(line);
  return { id: module?.dataset.moduleId, index: lines(module ?? body).indexOf(line), text: words(line) };
}

/** That line in the new editor's page: else its module, else nothing. */
export function findPlace(body: Element, place: Place): Element | null {
  const module = place.id ? body.querySelector(`[data-module-id="${CSS.escape(place.id)}"]`) : null;
  const all = lines(module ?? body);
  const same = place.text ? all.map((el, i) => ({ el, i })).filter(({ el }) => words(el).startsWith(place.text) || (words(el).length > 11 && place.text.startsWith(words(el)))) : [];
  same.sort((a, b) => Math.abs(a.i - place.index) - Math.abs(b.i - place.index));
  return same[0]?.el ?? (module ? all[place.index] ?? module : null);
}
