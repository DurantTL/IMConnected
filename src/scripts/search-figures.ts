// The Google search screen while newer figures are being read (issue #281): asks every few seconds whether they are there,
// then puts them in place without a reload. Without this script the first waiting page opens itself again, and newer
// figures are there the next time someone opens the screen.
const EVERY = 3_000;
const MOST = 100; // about five minutes
const box = document.querySelector<HTMLElement>('[data-gs-figures]');
const said = document.querySelector<HTMLElement>('[data-gs-said]');

if (box && said && 'waiting' in box.dataset) {
  const user = box.dataset.user!, period = box.dataset.period!;
  const here = `/admin/audience/search?${new URLSearchParams({ period, ...(new URLSearchParams(location.search).get('all') === '1' ? { all: '1' } : {}) })}`;
  let asked = 0;

  /** True when there is nothing more to wait for. */
  async function show(): Promise<boolean> {
    // Someone is using a button or link in there, or selecting words: they choose when it changes.
    // The first waiting card has nothing to lose: it is filled at once, and whoever was on its link starts at the figures.
    const inside = box!.contains(document.activeElement), line = box!.querySelector('.gs-newer');
    if (line && (inside || !(getSelection()?.isCollapsed ?? true))) {
      const link = document.createElement('a');
      link.href = here;
      link.className = 'gs-page';
      link.textContent = 'Google answered. Show the result';
      line.replaceChildren(link);
      said!.textContent = 'Google answered.';
      return true;
    }
    const res = await fetch(here, { headers: { Accept: 'text/html' } });
    if (!res.ok) return false;
    const fresh = new DOMParser().parseFromString(await res.text(), 'text/html').querySelector<HTMLElement>('[data-gs-figures]');
    // Signed out, or someone else signed in here meanwhile: what is on the page stays.
    if (!fresh || fresh.dataset.user !== user) return true;
    if ('waiting' in fresh.dataset) return false;
    box!.replaceChildren(...fresh.childNodes);
    delete box!.dataset.waiting;
    const first = inside && box!.querySelector<HTMLElement>('h2');
    if (first) { first.tabIndex = -1; first.focus({ preventScroll: true }); }
    said!.textContent = box!.querySelector('[role=alert]') ? '' : 'The newest figures are shown.';
    return true;
  }

  async function look(): Promise<void> {
    if (asked++ >= MOST) return;
    let done = false;
    // A hidden page asks nothing; it looks again when it is back.
    if (!document.hidden) {
      try {
        const res = await fetch(`/api/admin/audience/search?period=${period}`, { headers: { 'X-Page-User': user } });
        if (res.status === 401 || res.status === 403 || res.status === 404 || res.status === 409) return;
        if (res.ok && !(await res.json()).waiting) done = await show();
      } catch { /* the connection dropped for a moment: asked again */ }
    } else asked--;
    if (!done) setTimeout(look, EVERY);
  }
  setTimeout(look, EVERY);
}
