// The Review screen's extras (issue #252): who else has this draft open, a warning before typed words are lost, and saving
// them before a button posts the page away. Without it every button is an ordinary form post, and the server saves first.
import { startDock } from './editor-dock';
import { appRefused, startPresence } from './editor-presence';
import { magazineUnsaved, saveMagazine } from './magazine-choice';
import { typeOnStory } from './review-story';

const form = document.getElementById('rv-form') as HTMLFormElement | null;
if (form) {
  const status = form.querySelector<HTMLElement>('.rv-status')!;
  const version = form.elements.namedItem('version') as HTMLInputElement;
  const user = (form.elements.namedItem('page_user') as HTMLInputElement).value;
  const words = () => Array.from(form.querySelectorAll<HTMLInputElement>('[data-word]'));
  const presence = startPresence(() => { status.textContent = 'You are signed in again. Press the button once more.'; });
  startDock();
  // `edits` counts what is typed: a save covers only what was there when it was sent.
  let dirty = false, edits = 0, leaving = false, busy = false, ours = false;
  form.addEventListener('input', (e) => { if ((e.target as Element).matches('[data-word]')) { dirty = true; edits++; } });
  // A note typed for "Ask for changes" or "Reject" is lost by leaving just as much.
  // The headline, summary and text are typed on where they stand (issue #346). The two lines take no line breaks.
  const story = () => typeOnStory(form, (message) => { status.textContent = message; });
  story();
  form.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing && (e.target as Element).matches('.rv-headline, textarea.rv-dek')) e.preventDefault(); });
  const noted = () => Array.from(form.querySelectorAll<HTMLTextAreaElement>('textarea[data-keep]')).some((t) => t.value.trim());
  window.addEventListener('beforeunload', (e) => { if (!leaving && (dirty || noted() || magazineUnsaved())) e.preventDefault(); });
  // The story's lines stop taking words while the page is on its way, as the fields do.
  const lines = () => Array.from(form.querySelectorAll<HTMLElement>('.rv-text .rv-type'));
  const stay = () => {
    leaving = false;
    for (const f of words()) f.disabled = false;
    for (const line of lines()) if (line.dataset.held !== undefined) { delete line.dataset.held; line.setAttribute('contenteditable', 'true'); }
  };
  window.addEventListener('pageshow', stay);

  /** The story and the checks as they are after a save, in place of the ones drawn before it. */
  async function redraw() {
    try {
      const res = await fetch(`/admin/review?draft=${form!.dataset.draft}`, { credentials: 'same-origin' });
      const fresh = new DOMParser().parseFromString(await res.text(), 'text/html').querySelector(`.rv-paper[data-shown="${form!.dataset.draft}"]`)?.closest('form');
      // Nothing is redrawn under a page that is leaving: its lines are held.
      if (leaving || !res.ok || !fresh || (fresh.querySelector('[name="version"]') as HTMLInputElement).value !== version.value) return;
      for (const part of ['.rv-text', '.rv-checks', '.rv-jump']) {
        const now = form!.querySelector(part), next = fresh.querySelector(part);
        if (!now || !next || now.contains(document.activeElement)) continue;
        now.replaceWith(document.importNode(next, true));
        // Only a story drawn afresh is made typable again: lines someone is in are never rebuilt under them.
        if (part === '.rv-text') story();
      }
    } catch { /* the words are saved; the drawn story follows with the next page */ }
  }

  /** Saves what was typed through the editor's own save. False when it was not saved; the words stay in the page. */
  async function save(): Promise<boolean> {
    status.textContent = 'Saving…';
    const sent = edits;
    try {
      const res = await fetch(form!.action, { method: 'POST', body: new FormData(form!), credentials: 'same-origin', headers: { Accept: 'application/json', 'X-Page-User': user } });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.ok === true) {
        version.value = String(data.updatedAt);
        dirty = edits !== sent;
        presence.ok();
        status.textContent = dirty ? 'Saved. What you typed after that is not saved yet.' : 'Saved.';
        const title = (form!.elements.namedItem('title') as HTMLTextAreaElement | null)?.value.trim() || 'Untitled story';
        for (const el of document.querySelectorAll(`.rv-title, [data-queue="${form!.dataset.draft}"] strong`)) el.textContent = title;
        return true;
      }
      if (!appRefused(data)) status.textContent = 'Could not save. Your words are still here: try again.';
      else {
        if (res.status === 401) presence.lost('signed_out');
        else if (res.status === 403 && data.reason === 'mfa') presence.lost('mfa');
        else if (data.reason === 'other_user') presence.lost('other_user');
        status.textContent = `Not saved. ${data.error ?? ''} ${data.lastChange ?? ''} Your words are still here: copy them before you reload.`;
      }
    } catch {
      status.textContent = 'Could not save. Your words are still here: try again.';
    }
    return false;
  }

  form.addEventListener('submit', (e) => {
    // Only the post this script sends itself goes through: a second press while the page is on its way would be a second post.
    if (ours) return;
    e.preventDefault();
    const button = (e as SubmitEvent).submitter as HTMLButtonElement | null;
    if (busy || leaving || !button) return;
    const note = form.querySelector<HTMLTextAreaElement>('[name="review_note"]');
    if (button.hasAttribute('data-approve') && note?.value.trim() && !window.confirm('You typed a note for “Ask for changes”. Approving does not send it. Approve anyway?')) return;
    busy = true;
    void (async () => {
      if (button.hasAttribute('data-save')) { if (await save()) void redraw(); return; }
      const typed = dirty;
      if (typed ? !(await save()) : (await presence.check()) !== 'ok') {
        if (!typed) status.textContent = 'That could not be sent just now. Try again.';
        return;
      }
      const filed = await saveMagazine();
      if (filed) { status.textContent = filed; return; }
      // Typed while that was on its way: what goes out must be what is on the screen, so the person looks and presses again.
      if (dirty) { status.textContent = 'You typed more while this was being saved, so nothing else was done. Press the button again.'; return; }
      leaving = true;
      // Nothing was left unsaved, so the words are not sent again: an unchanged draft is not saved over.
      for (const f of words()) f.disabled = true;
      for (const line of lines()) if (line.isContentEditable) { line.dataset.held = ''; line.setAttribute('contenteditable', 'false'); }
      ours = true;
      form.requestSubmit(button);
      ours = false;
      // Still here (the person pressed Stop, or the network is gone): the buttons work again.
      window.setTimeout(stay, 20_000);
    })().finally(() => { busy = false; });
  });
}
