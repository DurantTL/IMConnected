// The Roles screen's two lists follow the switches (issue #245). The server makes them, from the same function as the real
// menu, so this only sends the form and writes the answer as text. Without it, "Preview" or saving does the same.
const form = document.getElementById('rl-form') as HTMLFormElement | null;
const menu = document.querySelector('[data-preview-menu]');
const list = document.querySelector('[data-preview-can]');
const said = document.querySelector('[data-preview-said]');
let timer: number | undefined;
let asked = 0;

async function refresh() {
  const body = new FormData(form!);
  body.set('preview', '1');
  body.delete('code');
  body.delete('assertion');
  const mine = ++asked;
  try {
    const res = await fetch(form!.getAttribute('action')!, { method: 'POST', body, headers: { Accept: 'application/json' }, credentials: 'same-origin' });
    const data = await res.json();
    if (mine !== asked || !res.ok || !data.ok) return;
    menu!.textContent = (data.menu as string[]).join(', ');
    list!.replaceChildren(...(data.can as string[]).map((text) => Object.assign(document.createElement('li'), { textContent: text })));
    if (said) said.textContent = `Updated. Their menu shows ${data.menu.length} ${data.menu.length === 1 ? 'item' : 'items'}.`;
  } catch { /* the Preview button still works */ }
}

if (form && menu && list) {
  form.addEventListener('change', (e) => {
    if (!(e.target as HTMLElement).getAttribute('name')?.startsWith('perm_')) return;
    window.clearTimeout(timer);
    timer = window.setTimeout(refresh, 150);
  });
}

export {};
