// The page editor (issue #189) is the story editor's scripts on the same element ids; this adds only what a page shows after a
// save: its address as stored, whether the page on the site is now older, and what still stops it from being published.
import './draft-editor';

const form = document.getElementById('draft-form');
form?.addEventListener('editor:saved', (event) => {
  const data = (event as CustomEvent<{ address?: string; older?: boolean; problems?: string[] }>).detail;
  const address = document.getElementById('f-address') as HTMLInputElement | null;
  // The stored form of what was typed, but never while it is being typed.
  if (address && data.address && document.activeElement !== address) address.value = data.address;
  if (typeof data.older === 'boolean') for (const el of document.querySelectorAll<HTMLElement>('[data-live-older]')) el.hidden = !data.older;
  if (data.problems) {
    const list = document.querySelector<HTMLElement>('[data-page-problems]'), ok = document.querySelector<HTMLElement>('[data-page-ready]');
    list?.replaceChildren(...data.problems.map((text) => { const li = document.createElement('li'); li.textContent = text; return li; }));
    if (list) list.hidden = !data.problems.length;
    if (ok) ok.hidden = !!data.problems.length;
  }
});
