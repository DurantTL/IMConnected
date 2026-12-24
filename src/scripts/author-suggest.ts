// Suggestions under the story editor's Author box (issue #184): matching profiles as ordinary buttons (Tab or the arrow
// keys reach them, Escape closes), announced politely. A suggestion button fills the name and selects the profile; the menu
// fills only an empty box, so a byline naming two people is never replaced. Typing never selects or removes a profile by
// itself. Without this script the "Author profile" menu does the same job.
import { sameByline } from '../lib/byline';

const box = document.querySelector<HTMLElement>('[data-author-field]');
const input = document.getElementById('f-author') as HTMLInputElement | null;
const select = document.getElementById('f-author-profile') as HTMLSelectElement | null;

if (box && input && select && !input.disabled) {
  const title = document.querySelector<HTMLInputElement>('input[name="authorTitle"]');
  const note = box.querySelector<HTMLElement>('[data-author-note]')!;
  const fold = (s: string) => s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().trim();
  const options = () => Array.from(select.options).filter((o) => o.value);
  // Other names are on the page only for people who manage profiles; the others match on the name, and the server has the
  // last word on the note after each save.
  const names = (o: HTMLOptionElement): string[] => (o.dataset.names ? JSON.parse(o.dataset.names) : [o.dataset.name!]);
  const was = box.querySelector<HTMLInputElement>('input[name="authorProfileWas"]')!;
  let timer: number | undefined;
  /** Change the note only when the words change, so it is announced once. */
  const say = (text: string) => { window.clearTimeout(timer); if (note.textContent !== text) note.textContent = text; };

  const wrap = document.createElement('div');
  wrap.className = 'ed-author-wrap';
  const label = input.closest('label')!;
  label.after(wrap);
  wrap.innerHTML = '<ul class="ed-author-suggest" id="author-suggestions" aria-label="Matching author profiles" hidden></ul><p class="sr-only" role="status" aria-live="polite"></p>';
  const list = wrap.querySelector('ul')!;
  const status = wrap.querySelector('p')!;
  const close = () => { list.hidden = true; list.textContent = ''; };
  const buttons = () => Array.from(list.querySelectorAll('button'));

  function refreshNote(): void {
    const o = select!.selectedOptions[0];
    if (!o?.value) return say('');
    if (sameByline(input!.value, names(o))) return say(o.dataset.hidden ? 'This profile is hidden, so readers see no link until it is shown.' : '');
    say(o.dataset.names
      ? `The name typed does not match “${o.dataset.name}”, so the byline will not link. Type it that way, or choose No profile.`
      : `The byline links to “${o.dataset.name}” only if the name typed is one that profile signs as. Saving checks it.`);
  }
  /** While typing, wait for a pause before saying anything. */
  const noteSoon = () => { window.clearTimeout(timer); timer = window.setTimeout(refreshNote, 800); };
  let choosing = false; // fill() fires input events of its own: they must not reopen the list
  /** Fill the byline for a chosen profile (`replace` = the person pressed its button) and tell the editor script. */
  function fill(o: HTMLOptionElement, replace: boolean): void {
    if (!input!.value.trim() || (replace && !sameByline(input!.value, names(o)))) input!.value = o.dataset.name!;
    if (title && !title.value.trim() && o.dataset.title && sameByline(input!.value, names(o))) title.value = o.dataset.title;
    choosing = true;
    input!.dispatchEvent(new Event('input', { bubbles: true }));
    choosing = false;
    refreshNote();
  }
  function suggest(): void {
    const q = fold(input!.value);
    const found = q ? options().filter((o) => names(o).some((n) => fold(n).includes(q)) && !(o.selected && sameByline(input!.value, names(o)))).slice(0, 5) : [];
    list.textContent = '';
    for (const o of found) {
      const li = document.createElement('li');
      const b = document.createElement('button');
      b.type = 'button';
      const hint = document.createElement('span'), name = document.createElement('strong');
      hint.className = 'sr-only';
      hint.textContent = 'Use profile: ';
      name.textContent = o.dataset.name!;
      b.append(hint, name);
      if (o.dataset.detail) { const detail = document.createElement('span'); detail.textContent = ` ${o.dataset.detail}`; b.append(detail); }
      b.addEventListener('click', () => {
        select!.value = o.value;
        fill(o, true);
        status.textContent = `Linked to the profile ${o.textContent}.`;
        input!.focus();
        close();
      });
      li.append(b);
      list.append(li);
    }
    list.hidden = !found.length;
    status.textContent = found.length ? `${found.length} matching ${found.length === 1 ? 'profile' : 'profiles'} below the Author box.` : '';
  }

  input.addEventListener('input', () => { if (choosing) return; suggest(); noteSoon(); });
  select.addEventListener('change', () => { const o = select.selectedOptions[0]; close(); if (o?.value) fill(o, false); else refreshNote(); });
  // After each save: the server's note, and the choice that save stored, so the next change is measured from it. When the
  // server holds something this save did not post (a profile shown to readers since this page was opened), the menu here
  // never offered it: taking it over would turn the next save into "No profile".
  document.getElementById('draft-form')!.addEventListener('editor:author', (e) => {
    const state = (e as CustomEvent<{ offered: string; note: string; posted: FormDataEntryValue | null }>).detail;
    if (state.offered === state.posted) was.value = state.offered;
    say(state.note);
  });

  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' && !list.hidden) { e.preventDefault(); buttons()[0]?.focus(); }
    if (e.key === 'Escape' && !list.hidden) { e.preventDefault(); e.stopPropagation(); close(); }
    if (e.key === 'Enter' && !list.hidden) e.preventDefault();
  });
  list.addEventListener('keydown', (e) => {
    const all = buttons(), at = all.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); if (e.key === 'ArrowUp' && at === 0) input.focus(); else all[Math.max(0, Math.min(all.length - 1, at + (e.key === 'ArrowDown' ? 1 : -1)))]?.focus(); }
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); input.focus(); close(); }
  });
  for (const el of [label, wrap]) el.addEventListener('focusout', (e) => {
    const to = (e as FocusEvent).relatedTarget as Node | null;
    if (to && (wrap.contains(to) || label.contains(to))) return;
    // A press on a suggestion moves focus only after mousedown in some browsers, so wait a moment.
    setTimeout(() => { if (!wrap.contains(document.activeElement) && document.activeElement !== input) close(); }, 200);
  });
}
