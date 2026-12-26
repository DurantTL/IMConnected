// The Review screen's extras (issue #252): who else has this draft open, a warning before typed words are lost, and saving
// them before a button posts the page away. Without it every button is an ordinary form post, and the server saves first.
import { appRefused, startPresence } from './editor-presence';

const form = document.getElementById('rv-form') as HTMLFormElement | null;
if (form) {
  const status = document.getElementById('rv-status')!;
  const version = form.elements.namedItem('version') as HTMLInputElement;
  const user = (form.elements.namedItem('page_user') as HTMLInputElement).value;
  const words = () => Array.from(form.querySelectorAll<HTMLInputElement>('[data-word]'));
  const presence = startPresence(() => { status.textContent = 'You are signed in again. Press the button once more.'; });
  let dirty = false, leaving = false, busy = false;
  form.addEventListener('input', (e) => { if ((e.target as Element).matches('[data-word]')) dirty = true; });
  // A note typed for "Ask for changes" or "Reject" is lost by leaving just as much.
  const noted = () => Array.from(form.querySelectorAll<HTMLTextAreaElement>('textarea[data-keep]')).some((t) => t.value.trim());
  window.addEventListener('beforeunload', (e) => { if (!leaving && (dirty || noted())) e.preventDefault(); });
  window.addEventListener('pageshow', () => { leaving = false; for (const f of words()) f.disabled = false; });

  /** Saves what was typed through the editor's own save. False when it was not saved; the words stay in the page. */
  async function save(): Promise<boolean> {
    status.textContent = 'Saving…';
    try {
      const res = await fetch(form!.action, { method: 'POST', body: new FormData(form!), credentials: 'same-origin', headers: { Accept: 'application/json', 'X-Page-User': user } });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.ok === true) {
        version.value = String(data.updatedAt);
        dirty = false;
        status.textContent = 'Saved.';
        const title = (form!.elements.namedItem('title') as HTMLTextAreaElement | null)?.value.trim() || 'Untitled story';
        for (const el of document.querySelectorAll(`.rv-title, [data-queue="${form!.dataset.draft}"] strong`)) el.textContent = title;
        return true;
      }
      if (!appRefused(data)) status.textContent = 'Could not save. Your words are still here: try again.';
      else {
        if (res.status === 401) presence.lost('signed_out');
        else if (res.status === 403 && data.reason === 'mfa') presence.lost('mfa');
        status.textContent = `Not saved. ${data.error ?? ''} ${data.lastChange ?? ''} Your words are still here: copy them before you reload.`;
      }
    } catch {
      status.textContent = 'Could not save. Your words are still here: try again.';
    }
    return false;
  }

  form.addEventListener('submit', (e) => {
    if (leaving) return;
    e.preventDefault();
    const button = (e as SubmitEvent).submitter as HTMLButtonElement | null;
    if (busy || !button) return;
    const note = form.querySelector<HTMLTextAreaElement>('[name="review_note"]');
    if (button.hasAttribute('data-approve') && note?.value.trim() && !window.confirm('You typed a note for “Ask for changes”. Approving does not send it. Approve anyway?')) return;
    busy = true;
    void (async () => {
      if (button.hasAttribute('data-save')) return void (await save());
      if (dirty ? !(await save()) : (await presence.check()) !== 'ok') {
        if (!dirty) status.textContent = 'That could not be sent just now. Try again.';
        return;
      }
      leaving = true;
      // Nothing was left unsaved, so the words are not sent again: an unchanged draft is not saved over.
      for (const f of words()) f.disabled = true;
      form.requestSubmit(button);
    })().finally(() => { busy = false; });
  });
}
