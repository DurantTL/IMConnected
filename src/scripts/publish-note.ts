// The publish screen's protection of a typed correction (issue #191), like the editor's (issue #182): warn before leaving
// with it unsent, ask that the same person is still signed in before posting (a refused post would take the text with it),
// and keep it in this tab for that person and draft until the draft is published or they sign out. Without this script
// the screen works, but typed text is not protected, and the page says so.
import { appRefused } from './editor-presence';

const form = document.querySelector<HTMLFormElement>('#note-form');
if (form) {
  const box = form.querySelector<HTMLTextAreaElement>('textarea[name="correction"]')!;
  const lost = document.getElementById('note-lost')!;
  const restored = document.getElementById('note-restored')!;
  const user = form.dataset.user!;
  const key = `imc.correction.${user}.${form.dataset.draft}`;
  const store = (fn: () => void) => { try { fn(); } catch { /* storage may be off: the text is then only on the page */ } };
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

  let sending = false, asking = false;
  window.addEventListener('beforeunload', (e) => { if (!sending && box.value.trim()) e.preventDefault(); });
  // Back from the browser's cache: nothing is on its way any more.
  window.addEventListener('pageshow', () => { sending = false; });

  /** The editor's own question (a "goodbye" heartbeat, which lists nobody and does not slide the idle timeout). */
  async function problem(): Promise<string> {
    try {
      const res = await fetch(form!.dataset.presence!, { method: 'POST', credentials: 'same-origin', headers: { Accept: 'application/json', 'X-Page-User': user }, body: new URLSearchParams({ tab: 'publishnote0', n: '1', leave: '1' }) });
      if (res.status === 204) return '';
      const data = await res.json().catch(() => null);
      if (appRefused(data)) {
        if (res.status === 401) return 'You’re signed out, so nothing was sent. Your text is still on this page. Sign in with the same account, then press the button again.';
        if (res.status === 403) return 'Two-step sign-in is needed again, so nothing was sent. Your text is still on this page. Finish signing in, then press the button again.';
        if (res.status === 409) return 'Someone else is signed in on this computer, so nothing was sent. Sign them out, sign in as yourself, then press the button again.';
        if (res.status === 404) return 'You can no longer open this draft, so nothing was sent. Copy your text before you leave.';
      }
    } catch { /* offline */ }
    return 'The server could not be reached, so nothing was sent. Your text is still on this page. Try again in a moment.';
  }

  form.addEventListener('submit', (e) => {
    if (sending) return;
    e.preventDefault();
    if (asking) return;
    asking = true;
    const button = e.submitter as HTMLButtonElement | null;
    void problem().then((why) => {
      asking = false;
      lost.hidden = !why;
      lost.querySelector('[data-lost-text]')!.textContent = why;
      if (why) return;
      keep();
      sending = true;
      form.requestSubmit(button); // the submit event is sent before this returns
    });
  });
}
