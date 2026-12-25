// The publish screen's protection of a typed correction (issue #191), like the editor's (issue #182): warn before leaving
// with it unsent, ask that the same person is still signed in before posting (a refused post would take the text with it),
// and keep it in this tab for that person and draft until the draft is published or they sign out. Without this script
// the screen works, but typed text is not protected, and the page says so.
import { guardSend, store } from './send-guard';

const form = document.querySelector<HTMLFormElement>('#note-form');
if (form) {
  const box = form.querySelector<HTMLTextAreaElement>('textarea[name="correction"]')!;
  const lost = document.getElementById('note-lost')!;
  const restored = document.getElementById('note-restored')!;
  const user = form.dataset.user!;
  const key = `imc.correction.${user}.${form.dataset.draft}`;
  const chosen = () => form.querySelector<HTMLInputElement>('input[name="publishNote"]:checked')?.value;

  const keep = () => store(() => { if (box.value.trim()) sessionStorage.setItem(key, box.value); else sessionStorage.removeItem(key); });
  // Only into an empty box, and only when a correction is what is chosen.
  const restore = () => store(() => {
    if (box.value || chosen() !== 'correction') return;
    const kept = sessionStorage.getItem(key);
    if (!kept) return;
    box.value = kept;
    restored.textContent = 'What you typed earlier in this tab is back. Check whether it was already published before you send it.';
  });
  if (box.value) keep(); else restore();
  box.addEventListener('input', () => { restored.textContent = ''; keep(); });
  form.addEventListener('change', restore);

  guardSend({
    form,
    lost,
    keep,
    unsent: () => !!box.value.trim(),
    words: {
      401: 'You’re signed out, so nothing was sent. Your text is still on this page. Sign in with the same account, then press the button again.',
      403: 'Two-step sign-in is needed again, so nothing was sent. Your text is still on this page. Finish signing in, then press the button again.',
      409: 'Someone else is signed in on this computer, so nothing was sent. Sign them out, sign in as yourself, then press the button again.',
      404: 'You can no longer open this draft, so nothing was sent. Copy your text before you leave.',
      0: 'The server could not be reached, so nothing was sent. Your text is still on this page. Try again in a moment.',
    },
    // The editor's own question (a "goodbye" heartbeat, which lists nobody and does not slide the idle timeout).
    ask: () => fetch(form.dataset.presence!, { method: 'POST', credentials: 'same-origin', headers: { Accept: 'application/json', 'X-Page-User': user }, body: new URLSearchParams({ tab: 'publishnote0', n: '1', leave: '1' }) }),
  });
}
