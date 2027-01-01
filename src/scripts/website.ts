// The Website screen (issue #351): draws the home page with the changes on screen, and lets a press on it choose the
// block to change. The picture is the layout preview, which saves nothing. No script of the page runs in the frame: they
// are taken out and a policy in the page refuses any, so the frame may keep "allow-scripts", which Safari needs before
// this script can hear a press inside it.
import { still } from './home-preview';

const form = document.querySelector<HTMLFormElement>('form.ws');
if (form) {
  const view = form.querySelector<HTMLElement>('[data-preview]')!;
  const stage = view.querySelector<HTMLElement>('.ws-stage')!;
  const frame = stage.querySelector('iframe')!;
  const note = view.querySelector<HTMLElement>('[data-preview-status]')!;
  const chosen = form.querySelector<HTMLInputElement>('[name=selected]')!;
  let parts = new Map<string, Element[]>();
  form.classList.add('ws-js');
  view.hidden = false;
  form.querySelector<HTMLElement>('.ws-widths')!.hidden = false;

  const fit = () => {
    const width = stage.dataset.width === 'phone' ? 390 : 1280;
    const scale = Math.min(1, stage.clientWidth / width);
    frame.style.width = `${width}px`;
    frame.style.height = `${stage.clientHeight / scale}px`;
    frame.style.transform = `scale(${scale})`;
    frame.style.left = `${Math.max(0, (stage.clientWidth - width * scale) / 2)}px`;
  };

  /** Outline the chosen block in the picture and, when asked, bring it into view there. */
  const mark = (scroll: boolean) => {
    const doc = frame.contentDocument;
    if (!doc?.body) return;
    doc.querySelectorAll('[data-ws-chosen]').forEach((el) => el.removeAttribute('data-ws-chosen'));
    const found = parts.get(chosen.value) ?? [];
    found.forEach((el) => el.setAttribute('data-ws-chosen', ''));
    if (scroll && found[0]) frame.contentWindow!.scrollTo(0, Math.max(0, found[0].getBoundingClientRect().top + frame.contentWindow!.scrollY - 60));
    if (chosen.value && !found.length) note.textContent = 'The chosen block shows nothing on the page right now: it is hidden, or has nothing to show.';
    else if (note.dataset.failed === undefined) note.textContent = 'Press a part of the page to change it.';
  };

  const select = (key: string, fromPage: boolean) => {
    chosen.value = key;
    form.querySelectorAll('[data-panel]').forEach((el) => el.toggleAttribute('data-current', (el as HTMLElement).dataset.panel === key));
    form.querySelectorAll<HTMLElement>('[data-pick]').forEach((el) => {
      if (el.dataset.pick === key) el.setAttribute('aria-current', 'true');
      else el.removeAttribute('aria-current');
    });
    mark(!fromPage);
  };

  // Each block's content sits between the comments <!--b:key--> and <!--/b--> (HomePage.astro, preview only).
  const findParts = (doc: Document) => {
    const found = new Map<string, Element[]>();
    const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_COMMENT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const key = node.nodeValue!.startsWith('b:') ? node.nodeValue!.slice(2) : '';
      if (!key) continue;
      const elements: Element[] = [];
      for (let next = node.nextSibling; next && !(next.nodeType === 8 && next.nodeValue === '/b'); next = next.nextSibling) {
        if (next.nodeType === 1 && (next as Element).tagName !== 'STYLE') elements.push(next as Element);
      }
      if (elements.length) found.set(key, elements);
    }
    return found;
  };

  let keepScroll: number | undefined;
  frame.addEventListener('load', () => {
    const doc = frame.contentDocument;
    if (!doc?.querySelector('[data-ws-preview]')) return;
    parts = findParts(doc);
    // Nothing in the picture leads anywhere: a press chooses the block under it (the smallest one, for parts side by side).
    const press = (e: Event) => {
      e.preventDefault();
      if (e.type !== 'click') return;
      const target = e.target as Element;
      const hits = [...parts].flatMap(([key, els]) => els.filter((el) => el.contains(target)).map((el) => ({ key, size: el.getElementsByTagName('*').length })));
      const hit = hits.sort((a, b) => a.size - b.size)[0];
      if (hit) select(hit.key, true);
    };
    doc.addEventListener('click', press, true);
    doc.addEventListener('auxclick', press, true);
    doc.addEventListener('submit', press, true);
    if (keepScroll === undefined) mark(true);
    else { frame.contentWindow!.scrollTo(0, keepScroll); mark(false); }
  });

  let asking: AbortController | undefined;
  const failed = (words: string) => {
    note.dataset.failed = '';
    note.textContent = `${words} Your changes are still here.`;
  };
  const draw = async () => {
    asking?.abort();
    asking = new AbortController();
    const body = new URLSearchParams();
    for (const [name, value] of new FormData(form)) if (typeof value === 'string') body.append(name, value);
    body.set('marks', '1');
    try {
      const res = await fetch('/admin/homepage/preview', { method: 'POST', credentials: 'same-origin', body, signal: asking.signal });
      const page = new DOMParser().parseFromString(await res.text(), 'text/html');
      if (res.redirected) return failed('You may be signed out, so the picture could not be updated.');
      if (!res.ok || !page.querySelector('[data-ws-preview]')) {
        return failed(page.querySelector('.preview-error')?.textContent?.split(' Close this tab')[0] || 'The picture could not be updated.');
      }
      delete note.dataset.failed;
      keepScroll = parts.size ? frame.contentWindow?.scrollY : undefined;
      frame.srcdoc = still(page, '<style>[data-ws-chosen]{outline:4px solid #f0b429;outline-offset:-4px}body *{cursor:default}a,button{cursor:pointer}</style>');
    } catch (e) {
      if ((e as Error).name !== 'AbortError') failed('The server could not be reached, so the picture is out of date.');
    }
  };

  let wait: number | undefined;
  const later = (ms: number) => { clearTimeout(wait); wait = window.setTimeout(draw, ms); };
  const changed = (e: Event) => {
    const field = e.target as HTMLInputElement;
    if (!field.name || field.name === 'pq') return;
    if (field.dataset.visible) {
      const off = form.querySelector<HTMLElement>(`[data-pick="${field.dataset.visible}"] .ws-off`)!;
      if (off.textContent !== 'Turned off') off.textContent = field.checked ? '' : 'Hidden';
    }
    later(field.type === 'checkbox' || field.type === 'radio' || field.tagName === 'SELECT' ? 50 : 700);
  };
  form.addEventListener('input', changed);
  form.addEventListener('change', changed);

  form.addEventListener('click', (e) => {
    const link = (e.target as Element).closest<HTMLElement>('[data-pick]');
    if (link) {
      e.preventDefault();
      select(link.dataset.pick!, false);
      if (matchMedia('(max-width: 899px)').matches) form.querySelector(`[data-panel="${link.dataset.pick}"]`)?.scrollIntoView({ block: 'start' });
    }
    const width = (e.target as Element).closest<HTMLElement>('button[data-width]');
    if (width) {
      stage.dataset.width = width.dataset.width;
      form.querySelectorAll<HTMLElement>('button[data-width]').forEach((b) => b.setAttribute('aria-pressed', String(b === width)));
      fit();
    }
  });

  new ResizeObserver(fit).observe(stage);
  fit();
  draw();

  // After a staged change the server drew the page again: put keyboard focus where the person was working.
  const id = form.dataset.focus;
  const photo = id?.match(/^block-(.+)-alt-(\d+)$/);
  const field = photo ? document.querySelectorAll<HTMLInputElement>(`#block-${photo[1]} .pf-photo input:not([type=hidden])`)[Number(photo[2])] : id ? document.getElementById(id) : null;
  const place = () => { if (field && !(field as HTMLButtonElement).disabled) field.focus(); };
  if (document.readyState === 'complete') place();
  else addEventListener('load', () => setTimeout(place, 0));
  form.querySelector('[data-picker-search]')?.addEventListener('keydown', (e) => {
    if ((e as KeyboardEvent).key !== 'Enter') return;
    e.preventDefault();
    form.querySelector<HTMLButtonElement>('[data-picker-go]')?.click();
  });
}
