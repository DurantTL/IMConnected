// The page inside the canvas. A frame keeps the public styles and the dashboard's apart in both directions, breaks lines by
// the column it really has (as the story page does, and as a phone view will), and keeps the selection ordinary. It runs no
// script of its own: this page's script builds it, from the server's render of the draft.
import frameCss from '../../styles/admin-canvas-frame.css?inline';

export interface Frame {
  element: HTMLIFrameElement;
  doc: Document;
  win: Window;
  /** The server's render of the draft as it stands, or null when it could not be had. */
  fetch(url: string, data: FormData, user: string): Promise<Document | null>;
  /** Puts the render's styles and page attributes on the frame. */
  dress(answer: Document): void;
  /** A node of the render, brought into the frame with nothing that could run. */
  adopt<T extends Node>(node: T): T;
  /** A read-only page: the whole article. */
  showAll(answer: Document): void;
}

export async function createFrame(into: HTMLElement): Promise<Frame> {
  const element = document.createElement('iframe');
  element.title = 'Story page';
  element.className = 'cv-frame';
  // Never translated by the browser: a translation changes the words on the page, and they would be saved as the story.
  element.srcdoc = '<!doctype html><html lang="en" translate="no" class="notranslate"><head><meta charset="utf-8"><title>Story page</title></head><body></body></html>';
  const loaded = new Promise<void>((resolve) => element.addEventListener('load', () => resolve(), { once: true }));
  into.append(element);
  await loaded;
  const doc = element.contentDocument!, win = element.contentWindow!;
  const own = doc.createElement('style');
  own.textContent = frameCss;
  doc.head.append(own);
  let styles = '';

  const clean = (node: Node) => {
    if (node.nodeType !== 1) return;
    const root = node as Element;
    for (const el of [root, ...root.querySelectorAll('*')]) {
      if (/^(SCRIPT|STYLE|IFRAME|OBJECT|EMBED)$/i.test(el.tagName) && el !== root) { el.remove(); continue; }
      for (const attr of [...el.attributes]) if (attr.name.startsWith('on')) el.removeAttribute(attr.name);
    }
  };
  const frame: Frame = {
    element, doc, win,
    async fetch(url, data, user) {
      try {
        const res = await window.fetch(url, { method: 'POST', body: data, credentials: 'same-origin', redirect: 'error', headers: user ? { 'X-Page-User': user } : {} });
        if (!res.ok || !/text\/html/.test(res.headers.get('content-type') ?? '')) return null;
        const answer = new DOMParser().parseFromString(await res.text(), 'text/html'); // inert until adopted
        return answer.querySelector('article.article') ? answer : null;
      } catch { return null; }
    },
    dress(answer) {
      for (const attr of ['data-theme', 'data-section-accents']) {
        const value = answer.documentElement.getAttribute(attr);
        if (value === null) doc.documentElement.removeAttribute(attr); else doc.documentElement.setAttribute(attr, value);
      }
      const wanted = [...answer.head.querySelectorAll('link[rel="stylesheet"], style')];
      const signature = wanted.map((el) => el.outerHTML).join('');
      if (signature === styles) return;
      styles = signature;
      for (const el of doc.head.querySelectorAll('[data-page-style]')) el.remove();
      for (const el of wanted) {
        const copy = doc.importNode(el, true) as Element;
        copy.setAttribute('data-page-style', '');
        doc.head.insertBefore(copy, own);
      }
    },
    adopt<T extends Node>(node: T): T {
      const copy = doc.importNode(node, true);
      clean(copy);
      return copy;
    },
    showAll(answer) {
      frame.dress(answer);
      const article = frame.adopt(answer.querySelector('article.article')!) as Element;
      for (const extra of article.querySelectorAll('.share')) extra.remove();
      for (const link of article.querySelectorAll('a')) link.addEventListener('click', (e) => e.preventDefault());
      const main = doc.createElement('main');
      const wrap = doc.createElement('div');
      wrap.className = 'wrap';
      wrap.append(article);
      main.append(wrap);
      doc.body.replaceChildren(main);
    },
  };
  // The frame is as tall as its page: the dashboard scrolls, never the frame.
  // While something is dragged it only ever grows: the dashboard around it is not laid out again at every step, and the
  // page under the person's hand is never pulled up by a shorter trial.
  const size = () => {
    const height = Math.ceil(doc.documentElement.getBoundingClientRect().height);
    if (doc.documentElement.hasAttribute('data-dragging') && height <= element.offsetHeight) return;
    element.style.height = `${height}px`;
  };
  new (win as Window & typeof globalThis).ResizeObserver(size).observe(doc.documentElement);
  new (win as Window & typeof globalThis).MutationObserver(size).observe(doc.documentElement, { attributeFilter: ['data-dragging'] });
  return frame;
}
