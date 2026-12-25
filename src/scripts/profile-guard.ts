// My profile and the review note (issue #219): typed text is kept in this tab for that person until it is sent, withdrawn
// or they sign out, and a send is checked first (send-guard.ts). The file a person chose stays because the page stays.
import { guardSend, store } from './send-guard';

// The page that says it was sent (or withdrawn) forgets what was kept, once: its address loses the notice, so a reload
// does not forget what was typed since.
const sent = document.querySelectorAll<HTMLElement>('[data-forget]');
sent.forEach((el) => store(() => sessionStorage.removeItem(el.dataset.forget!)));
if (sent.length) {
  const url = new URL(location.href);
  url.searchParams.delete('n');
  url.searchParams.delete('answered');
  history.replaceState(history.state, '', url);
}

document.querySelectorAll<HTMLFormElement>('form[data-guard]').forEach((form) => {
  const key = form.dataset.guard!, names = form.dataset.keep!.split(',');
  const restored = document.querySelector<HTMLElement>('[data-restored]');
  const field = (name: string) => form.elements.namedItem(name) as HTMLInputElement | HTMLTextAreaElement | null;
  const version = () => (field('seen') ?? field('token'))?.value ?? '';
  let dirty = form.hasAttribute('data-dirty');
  type Kept = { version?: string; values?: Record<string, unknown> } | null;
  const read = () => JSON.parse(sessionStorage.getItem(key) ?? 'null') as Kept;
  // A page sent back after a refusal shows the typed text as its own values, so what was kept before stays kept.
  const before = new Set<string>();
  if (dirty) store(() => Object.keys(read()?.values ?? {}).forEach((n) => before.add(n)));
  // Only what the person typed: a field left alone must come from the page, which may hold an editor's newer text.
  const keep = () => store(() => {
    if (!dirty) return;
    const typed = names.filter((n) => { const el = field(n); return !!el && (before.has(n) || el.value !== el.defaultValue); });
    if (!typed.length) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, JSON.stringify({ version: version(), values: Object.fromEntries(typed.map((n) => [n, field(n)!.value])) }));
  });

  // Text the server sent back after a refusal is already on the page; otherwise what was kept returns.
  if (dirty) keep();
  else store(() => {
    const kept = read();
    let changed = false;
    for (const name of names) {
      const el = field(name), value = kept?.values?.[name];
      if (el && typeof value === 'string' && value !== el.value) { el.value = value; changed = true; }
    }
    if (!changed || !restored) return;
    dirty = true;
    restored.hidden = false;
    restored.textContent = 'What you typed earlier in this tab is back and has not been sent.' + (kept!.version === version() ? '' : ' What this page shows has changed since you typed it, so check before you send.');
  });

  form.addEventListener('input', () => { dirty = true; keep(); });
  form.querySelectorAll<HTMLInputElement>('input[type="file"][data-max-bytes]').forEach((file) => {
    file.addEventListener('change', () => {
      const big = (file.files?.[0]?.size ?? 0) > Number(file.dataset.maxBytes);
      file.setCustomValidity(big ? 'That photo is too large. Choose a smaller one.' : '');
      if (big) file.reportValidity();
    });
  });

  const still = ' What you typed (and any file you chose) is still on this page.';
  guardSend({
    form,
    lost: form.querySelector<HTMLElement>('[data-send-lost]')!,
    words: {
      401: `You’re signed out, so nothing was sent.${still} Sign in with the same account, then press the button again.`,
      403: `Two-step sign-in is needed again, so nothing was sent.${still} Finish signing in, then press the button again.`,
      409: 'Someone else is signed in on this computer, so nothing was sent. Sign them out, sign in as yourself, then press the button again.',
      404: 'Your account can no longer do this, so nothing was sent. Copy your text before you leave.',
      0: `The server could not be reached, so nothing was sent.${still} Try again in a moment.`,
    },
    ask: () => fetch('/api/admin/profile/check', { method: 'POST', credentials: 'same-origin', headers: { Accept: 'application/json', 'X-Page-User': form.dataset.user! }, body: new URLSearchParams(form.dataset.need ? { need: form.dataset.need } : {}) }),
    unsent: () => dirty,
    keep,
  });
});
