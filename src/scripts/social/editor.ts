// One social post in the browser (issue #277). The page works without this; it adds saving the pictures, the ZIP and the
// video, copying the words and opening a network, and a warning before unsaved changes are left behind. Nothing is posted
// or uploaded from here.
import type { Design, SizeKey } from '../../lib/design-data';
import { countLetters, fileSlug, isNet, network, openUrl, otherLimits } from '../../lib/social-rules';
import { guardSend } from '../send-guard';
import { PictureError, fullSize, prepare, toBlob, type Source } from '../design/picture';
import { videoKind, videoSize } from '../design/video';
import { makeFilm, record, run, type Motion } from './film';
import { zip } from './zip';

interface State {
  id: number; user: number; title: string; size: SizeKey; at: number; link: string; org: string; host: string;
  photos: Record<string, string | null>;
  slides: { kind: string; design: Design; story: Source['story']; gone: number }[];
  words: Record<string, string>;
}
const root = document.querySelector<HTMLElement>('[data-social]');
const json = document.getElementById('social-state');
if (root && json) start(root, JSON.parse(json.textContent || '{}') as State);

function start(root: HTMLElement, state: State): void {
  const all = <T extends Element = HTMLElement>(q: string) => [...root.querySelectorAll<T & Element>(q)];
  const one = <T extends Element = HTMLElement>(q: string) => root.querySelector<T>(q);
  for (const el of all('[data-js], [data-save]')) el.hidden = false;

  // ---------- unsaved changes ----------
  // A page sent back with what was typed starts unsaved: what it shows is not what is stored.
  const changed = new Set<HTMLFormElement>();
  let unsavedPage = root.hasAttribute('data-unsaved');
  const lost = one('[data-send-lost]')!;
  for (const form of all<HTMLFormElement>('form[data-edit]')) {
    form.addEventListener('input', () => { changed.add(form); });
    form.addEventListener('change', () => { changed.add(form); });
    // Asked first, because a post refused for another person or a signed-out one would take the typed words with it.
    guardSend({
      form, lost, unsent: () => changed.has(form) || unsavedPage, keep: () => { changed.delete(form); unsavedPage = false; },
      ask: () => fetch('/api/admin/profile/check', { method: 'POST', credentials: 'same-origin', headers: { Accept: 'application/json', 'X-Page-User': String(state.user) }, body: new URLSearchParams() }),
      words: {
        401: 'You’re signed out, so nothing was saved. What you typed is still on this page. Sign in with the same account, then press the button again.',
        403: 'Two-step sign-in is needed again, so nothing was saved. What you typed is still on this page. Finish signing in, then press the button again.',
        409: 'Someone else is signed in on this computer, so nothing was saved. Sign them out, sign in as yourself, then press the button again.',
        404: 'Your account can no longer do this, so nothing was saved. Copy your words before you leave.',
        0: 'The server could not be reached, so nothing was saved. What you typed is still on this page. Try again in a moment.',
      },
    });
  }

  // The preview follows the sliders at once; saving makes it so.
  for (const slider of all<HTMLInputElement>('[data-look]')) {
    slider.addEventListener('input', () => {
      const id = slider.dataset.look!, on = (k: string) => one<HTMLInputElement>(`#so-${k}${id}`)?.value ?? '50';
      for (const img of all<HTMLImageElement>(id === 'screen' ? '[data-preview] .ds-scroll img' : `[data-preview] [data-layer="${id}"] img`)) {
        const at = `${on('px')}% ${on('py')}%`;
        img.style.objectPosition = at;
        if (id !== 'screen') { img.style.transformOrigin = at; img.style.transform = `scale(${on('z')})`; }
      }
    });
  }

  // ---------- words ----------
  const chips = one('[data-netchips]');
  if (chips) {
    const boxes = all('[data-netbox]');
    const show = (net: string) => {
      for (const box of boxes) box.hidden = box.dataset.netbox !== net;
      for (const b of chips.querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.net === net));
    };
    chips.hidden = boxes.length < 2;
    show(boxes[0]?.dataset.netbox ?? '');
    chips.addEventListener('click', (e) => { const net = (e.target as Element).closest('button')?.dataset.net; if (net) show(net); });
  }
  for (const count of all('[data-count]')) {
    const net = count.dataset.count;
    if (!isNet(net)) continue;
    const box = one<HTMLTextAreaElement>(`#so-w-${net}`);
    box?.addEventListener('input', () => {
      const n = countLetters(net, box.value, state.host);
      const more = one(`[data-more="${net}"]`), words = otherLimits(net, box.value);
      if (more && more.textContent !== words) more.textContent = words;
      count.querySelector('[data-n]')!.textContent = String(n);
      const over = n > network(net).limit;
      count.classList.toggle('so-over', over);
      count.querySelector<HTMLElement>('[data-over]')!.hidden = !over;
    });
  }

  // ---------- the dialog ----------
  const dialog = one<HTMLDialogElement>('[data-dialog]')!;
  const title = one('[data-dialog-title]')!, say = one('[data-dialog-say]')!, problem = one('[data-dialog-error]')!, bar = one('[data-dialog-bar]')!, out = one('[data-dialog-out]')!;
  const close = one<HTMLButtonElement>('[data-dialog-close]')!;
  let job: AbortController | null = null, urls: string[] = [];
  const clear = () => {
    job?.abort(); job = null;
    for (const url of urls) URL.revokeObjectURL(url);
    urls = [];
    // Safari keeps a canvas's memory long after it is off the page.
    for (const canvas of out.querySelectorAll('canvas')) { canvas.width = 0; canvas.height = 0; }
    out.replaceChildren();
    bar.hidden = true;
    problem.hidden = true;
  };
  dialog.addEventListener('close', clear);
  close.addEventListener('click', () => dialog.close());
  const tell = (words: string) => { if (say.textContent !== words) say.textContent = words; };
  const open = (heading: string): AbortController => {
    clear();
    title.textContent = heading;
    tell('');
    close.textContent = 'Cancel';
    if (!dialog.open) dialog.showModal();
    return (job = new AbortController());
  };
  /** The percentage is for the eye only; the status line speaks at a few moments. */
  const progress = (done: number) => { bar.hidden = done >= 1; bar.textContent = `${Math.floor(done * 100)}%`; };
  const fail = (words: string) => { tell(''); bar.hidden = true; problem.textContent = words; problem.hidden = false; close.textContent = 'Close'; };
  async function work(heading: string, make: (signal: AbortSignal) => Promise<void>): Promise<void> {
    const mine = open(heading);
    try {
      await make(mine.signal);
      if (job === mine) close.textContent = 'Close';
    } catch (err) {
      if (job !== mine || mine.signal.aborted) return;
      fail(err instanceof PictureError ? err.message : 'That could not be done. Check your connection and try again.');
    }
  }
  const download = (blob: Blob, name: string, words: string) => {
    const link = document.createElement('a');
    const url = URL.createObjectURL(blob);
    urls.push(url);
    link.href = url; link.download = name; link.textContent = words;
    out.append(link);
    link.click();
  };
  const slug = fileSlug(state.title);

  // ---------- pictures ----------
  const source = (i: number): Source => ({ design: state.slides[i].design, story: state.slides[i].story, photo: (key) => state.photos[key] ?? null });
  const unsaved = () => (changed.size || unsavedPage ? 'You have changes that are not saved. Pictures are made from what is saved: close this, save, then try again.' : '');
  const missing = (list: number[]) => {
    const bad = list.filter((i) => state.slides[i].gone);
    return bad.length ? `A photo is missing on picture ${bad.map((i) => i + 1).join(', ')}. Choose another photo or take it off, save, then try again.` : '';
  };
  async function picture(i: number, size: SizeKey, signal: AbortSignal): Promise<Blob> {
    const painter = await prepare(source(i), size, fullSize(size).w, signal);
    try {
      const canvas = painter.paint();
      const blob = await toBlob(canvas, 'image/png');
      canvas.width = 0; canvas.height = 0;
      return blob;
    } finally {
      painter.done();
    }
  }
  one('[data-save-one]')?.addEventListener('click', () => void work('Save this picture', async (signal) => {
    const bad = unsaved() || missing([state.at]);
    if (bad) return fail(bad);
    tell('Making the picture…');
    const blob = await picture(state.at, state.size, signal);
    const word = state.size === 'phone' ? 'post' : state.size === 'tall' ? 'story' : 'square';
    download(blob, `${slug}-${word}-${state.at + 1}.png`, 'Save it again');
    tell('Your picture is ready.');
  }));
  const everyWords = () => Object.entries(state.words).filter(([k, v]) => isNet(k) && v).map(([k, v]) => `${network(k as never).label}\n\n${v}`).join('\n\n----------\n\n');
  one('[data-save-all]')?.addEventListener('click', () => void work('Save every picture, both sizes', async (signal) => {
    const bad = unsaved() || missing(state.slides.map((_, i) => i));
    if (bad) return fail(bad);
    const files: [string, Blob | string][] = [];
    const total = state.slides.length * 2;
    for (const [size, word] of [['phone', 'post'], ['tall', 'story']] as const) {
      for (let i = 0; i < state.slides.length; i++) {
        tell(`Making picture ${files.length + 1} of ${total}…`);
        files.push([`${word}-${i + 1}.png`, await picture(i, size, signal)]);
      }
    }
    const text = everyWords();
    if (text) files.push(['words.txt', `${text}\n`]);
    tell('Putting them in one file…');
    const blob = await zip(files);
    if (signal.aborted) return;
    download(blob, `${slug}.zip`, 'Save the ZIP file again');
    tell(`${total} pictures and your words are in one ZIP file.`);
  }));

  // ---------- video ----------
  const video = one('[data-video]');
  if (video) {
    const kind = videoKind();
    const secs = one<HTMLSelectElement>('[data-secs]')!;
    const length = one('[data-length]')!;
    const note = () => { const n = state.slides.length * Number(secs.value); length.textContent = `${n} seconds long. Saving takes about that long, so keep this page open.`; };
    secs.addEventListener('change', note);
    note();
    const recordButton = one<HTMLButtonElement>('[data-record]')!;
    if (!kind) { one('[data-novideo]')!.hidden = false; recordButton.disabled = true; }
    if (kind?.extension === 'webm') one('[data-webm]')!.hidden = false;
    const motion = () => (one<HTMLInputElement>('input[name="motion"]:checked')?.value ?? 'rise') as Motion;
    const indexes = state.slides.map((_, i) => i);
    const stage = (width: number, height: number): HTMLCanvasElement => {
      const canvas = document.createElement('canvas');
      canvas.width = width; canvas.height = height;
      canvas.setAttribute('role', 'img');
      canvas.setAttribute('aria-label', 'The video of your pictures');
      out.append(canvas);
      return canvas;
    };
    one('[data-play]')!.addEventListener('click', () => void work('Play it', async (signal) => {
      const bad = unsaved() || missing(indexes);
      if (bad) return fail(bad);
      const full = videoSize(state.size);
      const w = 540, h = Math.round((w * full.h) / full.w);
      const film = await makeFilm(indexes.map(source), state.size, w, h, motion(), Number(secs.value), tell, signal);
      try {
        const ctx = stage(w, h).getContext('2d')!;
        tell('Playing. There is no sound here; it is in the saved video.');
        await run(film, ctx, signal);
        tell('That was the whole video.');
      } finally {
        film.done();
      }
    }));
    recordButton.addEventListener('click', () => {
      // Made now, inside the press: a browser only lets sound start from one.
      const file = one<HTMLInputElement>('[data-music]')?.files?.[0];
      let context: AudioContext | null = null;
      try { context = file ? new AudioContext() : null; } catch { context = null; }
      void work('Save the video', async (signal) => {
        const bad = unsaved() || missing(indexes);
        if (bad) return fail(bad);
        if (!kind) return fail('This browser can’t make videos. Try Chrome, Edge or Safari on a computer.');
        if (file && !context) return fail('This browser can’t add sound to a video. Make it without the sound file.');
        const { w, h } = videoSize(state.size);
        const film = await makeFilm(indexes.map(source), state.size, w, h, motion(), Number(secs.value), tell, signal);
        try {
          const blob = await record(film, kind.type, file && context ? { context, file } : null, tell, progress, signal);
          if (signal.aborted) return;
          download(blob, `${slug}.${kind.extension}`, 'Save the video again');
          tell(kind.extension === 'mp4' ? 'Your video is ready (MP4).' : 'Your video is ready (WebM). If a network does not take it, make it again in Safari, or in Chrome or Edge on Windows or Mac, for an MP4.');
        } finally {
          film.done();
        }
      }).finally(() => void context?.close());
    });
  }

  // ---------- copy and open ----------
  const copy = async (text: string): Promise<boolean> => {
    try { await navigator.clipboard.writeText(text); return true; } catch { return false; }
  };
  const flash = (button: HTMLElement, words: string) => {
    const was = button.dataset.was ?? (button.dataset.was = button.textContent ?? '');
    button.textContent = words;
    window.setTimeout(() => { button.textContent = was; }, 2500);
  };
  for (const button of all<HTMLButtonElement>('[data-copy]')) {
    button.addEventListener('click', async () => {
      const box = one<HTMLTextAreaElement>(`#so-w-${button.dataset.copy}`);
      if (!box) return;
      const ok = await copy(box.value);
      if (!ok) box.select();
      flash(button, ok ? 'Copied' : 'Press Ctrl+C to copy');
    });
  }
  for (const button of all<HTMLButtonElement>('[data-copy-from]')) {
    button.addEventListener('click', async () => {
      const box = one<HTMLTextAreaElement>(`#${button.dataset.copyFrom}`)!;
      const ok = await copy(box.value);
      if (!ok) box.select();
      flash(button, ok ? 'Copied' : 'Press Ctrl+C to copy');
    });
  }
  for (const button of all<HTMLButtonElement>('[data-open]')) {
    button.addEventListener('click', () => {
      const net = button.dataset.open;
      if (!isNet(net)) return;
      const words = state.words[net] ?? '';
      // Both start inside the press; the copy first, while this page is still in front.
      const copied = copy(words);
      window.open(openUrl(net, words, state.link), '_blank', 'noopener,noreferrer');
      void copied.then((ok) => flash(button, ok ? 'Copied. Paste it there.' : 'Could not copy. Open “The words”.'));
    });
  }
}
