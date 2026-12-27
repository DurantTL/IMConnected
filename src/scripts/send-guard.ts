// The protection of typed text shared by the publish screen (issue #191) and the profile forms (issue #219): warn before
// leaving with it unsent, and ask that the same person is still signed in before posting, because a refused post would take
// the text (and a chosen file) with it. Without JavaScript the forms work; only this protection is missing.
import { appRefused } from './editor-presence';

/** sessionStorage may be off: the text is then only on the page. */
export const store = (fn: () => void): void => { try { fn(); } catch { /* storage off */ } };

/** How long the question may take before it counts as unanswered. */
const ASK_MS = 10_000;

/** What to say for the app's own refusal (by status), and when nothing answered. */
export type Refusals = Record<401 | 403 | 409 | 404 | 0, string>;

export interface Guard {
  form: HTMLFormElement;
  /** Where the refusal is shown; holds a [data-lost-text] element. */
  lost: HTMLElement;
  words: Refusals;
  /** A request that changes nothing and answers 204 for the same, still allowed person. */
  ask: () => Promise<Response>;
  unsent: () => boolean;
  keep: () => void;
}

export function guardSend({ form, lost, words, ask, unsent, keep }: Guard): void {
  let sending = false, asking = false;
  window.addEventListener('beforeunload', (e) => { if (!sending && unsent()) e.preventDefault(); });
  // Back from the browser's cache: nothing is on its way any more.
  window.addEventListener('pageshow', () => { sending = false; });

  const checking = document.createElement('p');
  checking.setAttribute('role', 'status');
  checking.dataset.checking = '';
  lost.before(checking);
  const signIn = lost.querySelector('a[target="_blank"]')?.parentElement;

  /** '' to go ahead; otherwise what to say, and whether signing in would help. */
  async function answer(): Promise<{ why: string; signIn: boolean }> {
    try {
      const res = await ask();
      if (res.status === 204) return { why: '', signIn: false };
      const data = await res.json().catch(() => null);
      // Only the app's own JSON is proof of anything (issue #182).
      if (appRefused(data) && (res.status === 401 || res.status === 403 || res.status === 409)) return { why: words[res.status], signIn: true };
      if (appRefused(data) && res.status === 404) return { why: words[404], signIn: false };
    } catch { /* offline */ }
    return { why: words[0], signIn: false };
  }
  async function problem(): Promise<{ why: string; signIn: boolean }> {
    let timer = 0;
    const late = new Promise<{ why: string; signIn: boolean }>((done) => { timer = window.setTimeout(() => done({ why: words[0], signIn: false }), ASK_MS); });
    try { return await Promise.race([answer(), late]); } finally { window.clearTimeout(timer); }
  }

  form.addEventListener('submit', (e) => {
    if (sending) return;
    e.preventDefault();
    if (asking) return;
    asking = true;
    const button = e.submitter as HTMLButtonElement | null;
    lost.hidden = true;
    checking.textContent = 'Checking…';
    void problem().then(({ why, signIn: helps }) => {
      asking = false;
      checking.textContent = '';
      if (signIn) signIn.hidden = !helps;
      lost.hidden = !why;
      lost.querySelector('[data-lost-text]')!.textContent = why;
      if (why) {
        // The button may be far from the message: a refusal nobody sees looks like a dead button.
        const at = lost.getBoundingClientRect();
        if (at.top < 0 || at.bottom > window.innerHeight * 0.85) lost.scrollIntoView({ block: 'center' });
        return;
      }
      keep();
      sending = true;
      form.requestSubmit(button); // the submit event is sent before this returns
    });
  });
}
