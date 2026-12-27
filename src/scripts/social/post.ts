// The confirmation page of a posting (issue #284): the pictures are drawn here with the same code that saves them, sent to
// this site for this one posting, and shown back before anything is confirmed. Nothing is posted from here.
import type { Design } from '../../lib/design-data';
import { PictureError, fullSize, prepare, toBlob, type Source } from '../design/picture';

interface State {
  post: number; user: number; version: number; size: 'phone' | 'square'; next: string;
  photos: Record<string, string | null>;
  slides: { design: Design; story: Source['story'] }[];
}
// Typing a date means that date; going back to Now empties it (the server refuses the two together).
const dateBox = document.querySelector<HTMLInputElement>('[data-when] input[name="at"]');
const choice = (value: string) => document.querySelector<HTMLInputElement>(`[data-when] input[name="when"][value="${value}"]`);
if (dateBox) {
  const typed = () => { const later = choice('later'); if (dateBox.value && later) later.checked = true; };
  dateBox.addEventListener('input', typed);
  dateBox.addEventListener('change', typed);
  choice('now')?.addEventListener('change', () => { dateBox.value = ''; });
}
const button = document.querySelector<HTMLButtonElement>('[data-make]');
const json = document.getElementById('social-post-state');
if (button && json) {
  const state = JSON.parse(json.textContent || '{}') as State;
  const say = document.querySelector<HTMLElement>('[data-make-say]')!;
  const bad = document.querySelector<HTMLElement>('[data-make-error]')!;
  button.hidden = false;
  button.addEventListener('click', () => void (async () => {
    button.disabled = true;
    bad.hidden = true;
    try {
      const body = new FormData();
      body.set('version', String(state.version));
      body.set('size', state.size);
      for (const [i, slide] of state.slides.entries()) {
        say.textContent = `Making picture ${i + 1} of ${state.slides.length}…`;
        const painter = await prepare({ design: slide.design, story: slide.story, photo: (key) => state.photos[key] ?? null }, state.size, fullSize(state.size).w);
        try {
          const canvas = painter.paint();
          body.append('picture', await toBlob(canvas, 'image/jpeg', 0.92), `${i + 1}.jpg`);
          canvas.width = 0; canvas.height = 0;
        } finally {
          painter.done();
        }
      }
      say.textContent = 'Sending the pictures…';
      const res = await fetch(`/api/admin/social/${state.post}/pictures`, { method: 'POST', credentials: 'same-origin', headers: { Accept: 'application/json', 'X-Page-User': String(state.user) }, body });
      const answer = await res.json().catch(() => null) as { ok?: boolean; batch?: string; error?: string } | null;
      if (!answer?.ok || !answer.batch) throw new PictureError(answer?.error ?? (res.status === 401 ? 'You’re signed out. Sign in in another tab, then try again.' : 'The pictures could not be sent. Try again.'));
      location.assign(`${state.next}&batch=${encodeURIComponent(answer.batch)}`);
    } catch (err) {
      say.textContent = '';
      bad.textContent = err instanceof PictureError ? err.message : 'The pictures could not be made or sent. Check your connection and try again.';
      bad.hidden = false;
      button.disabled = false;
    }
  })());
}
