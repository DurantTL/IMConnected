// The home page layout screen (issue #282): warn before leaving with a changed or typed layout, and ask that the same person is
// still signed in before a button posts the form away (send-guard.ts), so an expired sign-in never takes the text. Without
// JavaScript the form works as it is.
import { guardSend } from './send-guard';

const form = document.querySelector<HTMLFormElement>('form.homepage-editor');
if (form) {
  // A page sent back with changes says so; that text is not saved either.
  const staged = !!document.querySelector('.homepage-status .homepage-unsaved');
  const typed = form.querySelector<HTMLElement>('[data-typed]')!;
  let dirty = false;
  form.addEventListener('input', (e) => {
    if (dirty || (e.target as HTMLInputElement).name === 'pq') return; // the photo search is not part of the layout
    dirty = true;
    if (staged) return;
    typed.hidden = false;
    typed.textContent = form.dataset.unsaved ?? 'Unsaved changes. Save layout to put them on the home page.';
  });
  // Before the guard, on the same form: these two leave this page as it is, so there is nothing to protect.
  form.addEventListener('submit', (e) => {
    const button = (e as SubmitEvent).submitter as HTMLButtonElement | null;
    // Enter in a field: nothing to do, the words are already on the page.
    if (button?.matches('.layout-default')) { e.preventDefault(); e.stopImmediatePropagation(); }
    // Preview opens in its own tab.
    else if (button?.formTarget === '_blank') e.stopImmediatePropagation();
  });
  // The Website screen's Menu and Colors tabs (#351) name their own permission.
  const need = form.dataset.need ?? 'homepage';
  const still = ' What you typed is still on this page.';
  guardSend({
    form,
    lost: form.querySelector<HTMLElement>('[data-send-lost]')!,
    words: {
      401: `You’re signed out, so nothing was sent.${still} Sign in with the same account, then press the button again.`,
      403: `Two-step sign-in is needed again, so nothing was sent.${still} Finish signing in, then press the button again.`,
      409: `Someone else is signed in on this computer, so nothing was sent.${still} Sign them out, sign in as yourself, then press the button again.`,
      404: `Your account can no longer change ${need === 'homepage' ? 'the home page' : 'this'}, so nothing was sent. Copy your text before you leave.`,
      0: `The server could not be reached, so nothing was sent.${still} Try again in a moment.`,
    },
    ask: () => fetch('/api/admin/profile/check', { method: 'POST', credentials: 'same-origin', headers: { Accept: 'application/json', 'X-Page-User': form.querySelector<HTMLInputElement>('[name=page_user]')!.value }, body: new URLSearchParams({ need }) }),
    unsent: () => staged || dirty,
    keep: () => {},
  });
}
