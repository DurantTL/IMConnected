// The Magazine menus on the editor and Review (issue #269) are their own small form. A month chosen there and not saved is
// saved before any other button posts the page away, and leaving warns about it.
const form = () => document.getElementById('magazine-form') as HTMLFormElement | null;
const chosen = () => Array.from(form()?.querySelectorAll('select') ?? []).map((s) => s.value).join('|');
let saved = chosen(), sent = false;
window.addEventListener('submit', (e) => { if (e.target === form() && !e.defaultPrevented) sent = true; });
window.addEventListener('pageshow', () => { sent = false; });

export const magazineUnsaved = (): boolean => !sent && chosen() !== saved;

/** Saves a changed choice. '' when there is nothing left to save, else what went wrong. */
export async function saveMagazine(): Promise<string> {
  const f = form();
  if (!f || !magazineUnsaved()) return '';
  const sending = chosen();
  try {
    const res = await fetch(f.action, { method: 'POST', body: new FormData(f), credentials: 'same-origin', headers: { Accept: 'application/json' } });
    const data = await res.json().catch(() => null);
    if (typeof data?.was === 'string') (f.elements.namedItem('was') as HTMLInputElement).value = data.was;
    if (res.ok && data?.ok === true) {
      saved = sending;
      return chosen() === saved ? '' : 'You changed the magazine choice while it was being saved. Press the button again.';
    }
    return `The magazine choice was not saved. ${data?.error || 'Try again.'} Nothing else was done.`;
  } catch {
    return 'The magazine choice could not be saved. Try again. Nothing else was done.';
  }
}
