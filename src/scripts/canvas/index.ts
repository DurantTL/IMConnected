// The new editor (issue #221): the story drawn as readers see it, typed into directly. Another view of the same draft, the
// same module list, the same undo history, the same form and the same save: nothing here saves anything itself.
// This file is all that loads with the editor page: the canvas's own code (app.ts and what it uses) is fetched the first
// time the new editor is shown.
import { readView, writeView } from './preference';

const root = document.querySelector<HTMLElement>('.editor-studio');
const host = document.getElementById('canvas-editor');
const toggle = document.querySelector<HTMLButtonElement>('[data-canvas-toggle]');
const form = document.getElementById('draft-form') as HTMLFormElement | null;

if (root && host && toggle && form) {
  const user = root.dataset.user ?? '';
  let started: Promise<import('./app').Canvas> | null = null;
  let canvas: import('./app').Canvas | null = null;
  let shown = false;
  let failed = false;
  const note = host.querySelector<HTMLElement>('[data-canvas-note]')!;
  const bar = host.querySelector<HTMLElement>('[data-canvas-bar]')!;
  const cards = ['ed-details', 'photos'].map((id) => document.getElementById(id)).filter((el): el is HTMLElement => !!el);

  async function show(next: boolean, remember: boolean, focus: boolean) {
    if (remember) writeView(user, next ? 'canvas' : 'classic');
    root!.dataset.editor = next ? 'canvas' : 'classic';
    host!.hidden = !next;
    toggle!.textContent = next ? 'Back to the classic editor' : 'Try the new editor';
    // The details and photo cards stay below the page, closed until wanted (not remembered as the person's own choice).
    // Back from a photo action, the photos stay open.
    const photoAction = /^(photos|uploaded|photo_moved|photos_markers|photo_replaced|photo_unchanged|library_added|library_failed)$/.test(new URLSearchParams(location.search).get('n') ?? '');
    if (next !== shown) for (const card of cards.filter((c) => !(photoAction && c.id === 'photos'))) {
      const button = card.querySelector<HTMLElement>('[data-card-toggle]');
      const body = card.querySelector<HTMLElement>('[data-card-body]');
      if (!button || !body) continue;
      const open = next ? false : card.dataset.classicOpen !== 'false';
      if (next) card.dataset.classicOpen = String(button.getAttribute('aria-expanded') === 'true');
      if (open) body.removeAttribute('hidden'); else body.setAttribute('hidden', 'until-found');
      button.setAttribute('aria-expanded', String(open));
      const text = button.querySelector('.sr-only');
      if (text) text.textContent = `${open ? 'Collapse' : 'Expand'} ${button.dataset.label ?? ''}`;
    }
    shown = next;
    if (next) {
      try {
        canvas = await (started ??= import('./app').then((app) => app.startCanvas({ root: root!, host: host!, form: form!, shown: () => shown })));
        if (!shown) return;
        // An earlier failure is over.
        if (failed) { failed = false; note.textContent = ''; note.hidden = true; }
        canvas.open(focus);
      } catch {
        started = null;
        failed = true;
        // A tool bar with nothing behind it would only mislead.
        bar.hidden = true;
        note.hidden = false;
        note.textContent = 'The new editor could not be opened here. Nothing is lost: use “Back to the classic editor”.';
      }
    } else if (focus) toggle!.focus();
  }

  toggle.hidden = false;
  toggle.addEventListener('click', () => void show(!shown, true, true));
  // Links that lead to a part of the classic editor the new one replaces go to the same part of the page instead.
  root.addEventListener('click', (event) => {
    if (!shown) return;
    const link = (event.target as Element).closest?.<HTMLAnchorElement>('a[data-open-panel]');
    const target = link?.getAttribute('href');
    if (target !== '#f-title' && target !== '#story-builder') return;
    event.preventDefault();
    event.stopPropagation();
    canvas?.goTo(target === '#f-title' ? 'title' : 'body');
  }, true);
  if (readView(user) === 'canvas') void show(true, false, false);
}

// A story this version can't edit (modules from a newer one): the new editor's choice shows it as readers see it.
const readOnly = document.querySelector<HTMLElement>('[data-canvas-readonly]');
if (readOnly && readView(readOnly.dataset.user ?? '') === 'canvas') {
  readOnly.hidden = false;
  void import('./app').then((app) => app.showReadOnly(readOnly))
    .catch(() => { readOnly.textContent = 'The page could not be shown just now. Open this draft again to try once more.'; });
}
