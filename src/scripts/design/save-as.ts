// "Save as picture or video" in Studio (issue #274). The page gives the saved design; the editor hands over the one on
// screen with setDesignSource(), so what is saved is what is seen.
import { currentKeys } from '../../lib/design-edit';
import { EDITOR_SIZES, SIZES, type Design, type SizeKey } from '../../lib/design-data';
import { drawDesign, fullSize, toBlob, PictureError, type Source } from './picture';
import { makeVideo, videoKind, videoSize } from './video';

interface PageData { from: string; design: Design; size: SizeKey; story: Source['story']; photos: { key: string; src: string }[]; aliases: Record<string, string> }

let live: (() => { design: Design; size: SizeKey }) | null = null;
export function setDesignSource(get: () => { design: Design; size: SizeKey }): void { live = get; }

const NAMES: Partial<Record<SizeKey, string>> = { wide: 'website', phone: 'phone', cover: 'cover', tall: 'phone-story', square: 'square' };
export const fileName = (title: string, size: SizeKey, extension: string): string =>
  `${title.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '') || 'design'}-${NAMES[size] ?? size}.${extension}`;

export function pageSource(): { from: string; source: () => Source; size: () => SizeKey } | null {
  const element = document.getElementById('ds-export');
  if (!element) return null;
  const data = JSON.parse(element.textContent ?? '{}') as PageData;
  const photos = new Map(data.photos.map((p) => [p.key, p.src]));
  const photo = (key: string) => photos.get(key) ?? photos.get(data.aliases[key] ?? '') ?? null;
  return {
    from: data.from,
    source: () => ({ design: currentKeys(structuredClone(live?.().design ?? data.design), data.aliases), story: data.story, photo }),
    size: () => live?.().size ?? data.size,
  };
}

const opener = document.getElementById('ds-export-open');
const dialog = document.getElementById('ds-export-dialog') as HTMLDialogElement | null;
const page = pageSource();
if (opener && dialog && page) start(opener, dialog, page);

function start(opener: HTMLElement, dialog: HTMLDialogElement, page: NonNullable<ReturnType<typeof pageSource>>) {
  const form = dialog.querySelector('form')!;
  const sizeSelect = form.querySelector<HTMLSelectElement>('[name=size]')!;
  const kind = () => new FormData(form).get('kind') as string;
  const motion = form.querySelector<HTMLFieldSetElement>('[data-motion]')!;
  const note = form.querySelector<HTMLElement>('[data-note]')!;
  const status = form.querySelector<HTMLElement>('[data-status]')!;
  const go = form.querySelector<HTMLButtonElement>('[data-go]')!;
  const cancel = form.querySelector<HTMLButtonElement>('[data-cancel]')!;
  const again = form.querySelector<HTMLAnchorElement>('[data-download]')!;
  let running: AbortController | null = null;
  let address = '';

  for (const key of EDITOR_SIZES) sizeSelect.append(new Option(`${SIZES[key].label} (${fullSize(key).w} × ${fullSize(key).h})`, key));

  const describe = () => {
    const video = kind() === 'video';
    motion.hidden = !video;
    const size = sizeSelect.value as SizeKey;
    const found = videoKind();
    go.disabled = video && !found;
    const { w, h } = video ? videoSize(size) : fullSize(size);
    note.textContent = !video ? `A PNG picture, ${w} × ${h} pixels.`
      : !found ? 'This browser can’t make videos. Try Chrome, Edge or Safari on a computer.'
        : `A 6 second ${found.extension === 'mp4' ? 'MP4 (H.264) video' : 'WebM video, because this browser can’t make MP4'}, ${w} × ${h} pixels.`;
  };
  const forget = () => { if (address) URL.revokeObjectURL(address); address = ''; again.hidden = true; };
  const busy = (on: boolean) => {
    for (const field of form.querySelectorAll<HTMLSelectElement | HTMLInputElement>('select, input')) field.disabled = on;
    go.hidden = on;
    cancel.textContent = on ? 'Cancel' : 'Close';
  };

  opener.hidden = false;
  opener.addEventListener('click', () => {
    sizeSelect.value = page.size();
    status.textContent = '';
    forget();
    describe();
    dialog.showModal();
  });
  form.addEventListener('change', () => { forget(); status.textContent = ''; describe(); });
  cancel.addEventListener('click', () => { if (running) running.abort(); else dialog.close(); });
  dialog.addEventListener('close', () => { running?.abort(); forget(); });
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (running) return;
    const size = sizeSelect.value as SizeKey;
    const video = kind() === 'video';
    const still = new FormData(form).get('motion') === 'still';
    const source = page.source();
    const mine = new AbortController();
    running = mine;
    forget();
    busy(true);
    const say = (words: string) => { if (running === mine && !mine.signal.aborted && status.textContent !== words) status.textContent = words; };
    try {
      say('Loading the fonts and photos…');
      const blob = video ? await makeVideo(source, size, still, say, mine.signal)
        : await toBlob(await drawDesign(source, size, fullSize(size).w, { signal: mine.signal }), 'image/png');
      if (mine.signal.aborted) throw new DOMException('Cancelled', 'AbortError');
      address = URL.createObjectURL(blob);
      again.href = address;
      again.download = fileName(source.story.title, size, video ? (blob.type === 'video/mp4' ? 'mp4' : 'webm') : 'png');
      again.textContent = `Download ${again.download}`;
      again.hidden = false;
      again.click();
      status.textContent = 'Saved to your downloads.';
    } catch (error) {
      status.textContent = mine.signal.aborted ? 'Cancelled. Nothing was saved.' : error instanceof PictureError ? error.message : 'It could not be made. Nothing was saved.';
    } finally {
      running = null;
      busy(false);
      describe();
    }
  });
}
