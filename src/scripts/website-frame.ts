// The picture on the Website screen's Menu and Colors tabs (#351): posts the form to a preview route that saves nothing
// and shows the answer with its scripts and link addresses taken out, as the Home page tab does.
import { still } from './home-preview';

export interface FrameOptions {
  url: string;
  /** Changes the fields before they are posted. */
  body?: (data: URLSearchParams) => void;
  /** Changes the answered page before it is shown, while its links still have their addresses. */
  prepare?: (page: Document, width: 'computer' | 'phone') => void;
  /** The picture is on screen: press handlers go here. */
  ready?: (doc: Document) => void;
}

/** What marks an answer as one of the two previews. */
const PICTURE = '[data-ws-preview], .appearance-preview';

export function websiteFrame(form: HTMLFormElement, options: FrameOptions) {
  const view = form.querySelector<HTMLElement>('[data-preview]')!;
  const stage = view.querySelector<HTMLElement>('.ws-stage')!;
  const frame = stage.querySelector('iframe')!;
  const note = view.querySelector<HTMLElement>('[data-preview-status]')!;
  view.hidden = false;
  form.querySelector<HTMLElement>('.ws-widths')!.hidden = false;

  const width = () => (stage.dataset.width === 'phone' ? 'phone' : 'computer');
  const fit = () => {
    const wide = width() === 'phone' ? 390 : 1280;
    const scale = Math.min(1, stage.clientWidth / wide);
    Object.assign(frame.style, { width: `${wide}px`, height: `${stage.clientHeight / scale}px`, transform: `scale(${scale})`, left: `${Math.max(0, (stage.clientWidth - wide * scale) / 2)}px` });
  };

  let shown: Document | null = null, scroll = 0, asking: AbortController | undefined, wait: number | undefined;
  const ready = () => {
    const doc = frame.contentDocument;
    if (!doc || doc === shown || !doc.querySelector(PICTURE)) return;
    shown = doc;
    const press = (e: Event) => { e.preventDefault(); };
    for (const type of ['click', 'auxclick', 'submit']) doc.addEventListener(type, press, true);
    frame.contentWindow!.scrollTo(0, scroll);
    options.ready?.(doc);
  };
  frame.addEventListener('load', ready);
  const watch = (before: Document | null) => {
    const doc = frame.contentDocument;
    if (doc && doc !== before && doc.querySelector(PICTURE) && doc.readyState !== 'loading') ready();
    else if (shown === before || shown === null) requestAnimationFrame(() => watch(before));
  };

  const failed = (words: string) => { note.textContent = `${words} Your changes are still here.`; };
  const draw = async () => {
    asking?.abort();
    asking = new AbortController();
    const body = new URLSearchParams();
    for (const [name, value] of new FormData(form)) if (typeof value === 'string') body.append(name, value);
    options.body?.(body);
    try {
      const res = await fetch(options.url, { method: 'POST', credentials: 'same-origin', body, signal: asking.signal });
      const page = new DOMParser().parseFromString(await res.text(), 'text/html');
      if (res.redirected) return failed('You may be signed out, so the picture could not be updated.');
      if (!res.ok || !page.querySelector(PICTURE)) return failed('The picture could not be updated.');
      options.prepare?.(page, width());
      page.querySelectorAll('a[href], area[href]').forEach((a) => { a.removeAttribute('href'); a.removeAttribute('target'); });
      page.querySelectorAll('[formaction]').forEach((b) => b.removeAttribute('formaction'));
      page.querySelectorAll('form').forEach((f) => f.removeAttribute('action'));
      scroll = shown ? frame.contentWindow?.scrollY ?? 0 : 0;
      note.textContent = 'This is how it will look. Nothing is saved yet.';
      const before = frame.contentDocument;
      // The "Preview: not saved" bar is said by this screen instead.
      frame.srcdoc = still(page, '<style>.appearance-preview{display:none}body *{cursor:default}a,button{cursor:pointer}</style>');
      requestAnimationFrame(() => watch(before));
    } catch (e) {
      if ((e as Error).name !== 'AbortError') failed('The server could not be reached, so the picture is out of date.');
    }
  };
  const later = (ms: number) => { clearTimeout(wait); wait = window.setTimeout(draw, ms); };

  form.addEventListener('click', (e) => {
    const button = (e.target as Element).closest<HTMLElement>('button[data-width]');
    if (!button) return;
    stage.dataset.width = button.dataset.width;
    form.querySelectorAll<HTMLElement>('button[data-width]').forEach((b) => b.setAttribute('aria-pressed', String(b === button)));
    fit();
    later(0);
  });
  new ResizeObserver(fit).observe(stage);
  fit();
  draw();
  return { later };
}
