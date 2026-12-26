// Keeps the editor's "Search and sharing" preview and advice (issue #264) in step with what is typed. Without it the
// server's rendering of the saved draft stands. Listens on the whole editor, since fields may be moved between panels.
import { checksDone, clipText, searchChecks, searchDescriptionOf, searchTitleOf } from '../lib/search-details';
import { editorBus } from './editor-bus';

const box = document.querySelector<HTMLElement>('[data-search-check]');
const root = document.querySelector<HTMLElement>('.editor-studio');
if (box && root) {
  const form = document.getElementById('draft-form') as HTMLFormElement;
  const field = (name: string) => (form.elements.namedItem(name) as HTMLInputElement | HTMLTextAreaElement | null)?.value ?? '';
  const put = (selector: string, text: string) => { const el = box.querySelector(selector); if (el && el.textContent !== text) el.textContent = text; };

  function update() {
    let blocks: unknown = null;
    try { blocks = JSON.parse(field('storyBlocks') || 'null'); } catch { /* the Markdown box stands */ }
    const state = editorBus.builder?.state();
    if (state) blocks = state.modular ? state.blocks : null;
    const photo = root!.querySelector<HTMLElement>('ol.ed-photos > li[data-photo-item]');
    const input = {
      searchTitle: field('searchTitle'), searchDescription: field('searchDescription'), focusWords: field('focusWords'),
      title: field('title'), dek: field('dek'), body: field('body'), blocks, fallback: box!.dataset.fallback ?? '',
      photoAlt: photo ? field(`photo_${photo.dataset.photoItem}_alt`) : null,
      // A story has no link buttons of its own, whatever its hidden boxes still hold.
      linkButton: ['announcement', 'event'].includes(field('announcementKind')) && [0, 1, 2].some((i) => field(`announcementLink${i}Url`).trim()),
    };
    const description = searchDescriptionOf(input);
    put('[data-search-title]', clipText(`${searchTitleOf(input) || 'Untitled'} | ${box!.dataset.site}`, 65));
    put('[data-search-description]', clipText(description, 165));
    put('[data-search-share-title]', searchTitleOf(input) || 'Untitled');
    put('[data-search-share-description]', clipText(description, 165));
    (form.elements.namedItem('searchTitle') as HTMLInputElement).placeholder = input.title;
    (form.elements.namedItem('searchDescription') as HTMLTextAreaElement).placeholder = input.dek;
    // Only ever an image with a picture in it: one without would sit broken on the page.
    let image = box!.querySelector<HTMLImageElement>('[data-search-image]');
    const thumb = photo?.querySelector<HTMLImageElement>('img[data-photo-thumb]')?.getAttribute('src') ?? '';
    if (!thumb) image?.remove();
    else {
      if (!image) {
        image = Object.assign(document.createElement('img'), { alt: '', referrerPolicy: 'no-referrer' });
        image.setAttribute('data-search-image', '');
        box!.querySelector('.adm-search-card')!.prepend(image);
      }
      if (image.getAttribute('src') !== thumb) image.src = thumb;
    }
    const checks = searchChecks(input);
    for (const check of checks) {
      const li = box!.querySelector<HTMLElement>(`[data-check="${check.key}"]`);
      if (!li) continue;
      li.classList.toggle('is-todo', !check.ok);
      li.firstElementChild!.textContent = check.ok ? '✓' : '•';
      li.querySelector('[data-check-text]')!.textContent = check.text;
      li.querySelector('[data-check-state]')!.textContent = check.ok ? ' (done)' : ' (to do)';
    }
    put('[data-search-done]', checksDone(checks));
  }

  let waiting = 0;
  const later = () => { window.clearTimeout(waiting); waiting = window.setTimeout(update, 250); };
  for (const type of ['input', 'change']) root.addEventListener(type, later);
  for (const type of ['editor:saved', 'editor:upload']) form.addEventListener(type, later);
  editorBus.builder?.onChange(later);
  update();
}
