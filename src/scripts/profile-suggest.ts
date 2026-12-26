// Suggestions under a typed box in the story editor: the Author box (issue #184) and the Church box (issue #185). Matching
// entries are ordinary buttons (Tab or the arrow keys reach them, Escape closes), announced politely. A suggestion button
// fills the box and selects the entry; the menu fills only an empty box, so text naming two people or places is never
// replaced. Typing never selects or removes an entry by itself. Without this script the menu does the same job.
import { DEFAULT_ORGANIZATION, placeWords } from '../lib/organization-rules';
import { sameByline } from '../lib/byline';

/** What is said for each box; {name} is the chosen entry's name. Kept here, so a page never carries a sentence it is not showing. */
const WORDS = {
  author: {
    hidden: 'This profile is hidden, so readers see no link until it is shown.',
    mismatch: 'The name typed does not match “{name}”, so the byline will not link. Type it that way, or choose No profile.',
    unsure: 'The byline links to “{name}” only if the name typed is one that profile signs as. Saving checks it.',
    suggestions: 'Matching author profiles', use: 'Use profile: ', one: 'matching profile below the Author box.', many: 'matching profiles below the Author box.', linked: 'Linked to the profile {name}.',
  },
  church: {
    hidden: 'This entry is hidden, so readers see no link until it is shown.',
    mismatch: 'The church typed does not match “{name}”, so the story will not link to its page. Type it that way, or choose No church page.',
    unsure: 'The story links to “{name}” only if the church typed is one of its names. Saving checks it.',
    suggestions: 'Matching churches and schools', use: 'Use church page: ', one: 'matching church or school below the Church box.', many: 'matching churches and schools below the Church box.', linked: 'Linked to the church page {name}.',
  },
};

function setUp(box: HTMLElement): void {
  const kind = box.dataset.profileField!;
  const input = document.getElementById(box.dataset.input!) as HTMLInputElement | null;
  const select = document.getElementById(`f-${kind}-profile`) as HTMLSelectElement | null;
  if (!input || !select || input.disabled) return;
  // The church box's words say a place the organization's way (issue #255); names are put in afterwards.
  const { placeOne = DEFAULT_ORGANIZATION.placeOne, placeMany = DEFAULT_ORGANIZATION.placeMany } = document.body.dataset;
  const said = WORDS[kind as keyof typeof WORDS];
  const words = kind === 'church'
    ? Object.fromEntries(Object.entries(said).map(([k, v]) => [k, placeWords(v, { ...DEFAULT_ORGANIZATION, placeOne, placeMany })])) as typeof said
    : said;
  const named = (text: string, name: string) => text.split('{name}').join(name);
  const title = kind === 'author' ? document.querySelector<HTMLInputElement>('input[name="authorTitle"]') : null;
  const note = box.querySelector<HTMLElement>(`[data-${kind}-note]`)!;
  const fold = (s: string) => s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().trim();
  const options = () => Array.from(select.options).filter((o) => o.value);
  // Other names are on the page only for people who manage these entries; the others match on the name, and the server has
  // the last word on the note after each save.
  const names = (o: HTMLOptionElement): string[] => (o.dataset.names ? JSON.parse(o.dataset.names) : [o.dataset.name!]);
  const was = box.querySelector<HTMLInputElement>('input[type="hidden"]')!;
  let timer: number | undefined;
  let kept = ''; // the "not saved" message still standing
  /** Change the note only when the words change, so it is announced once. */
  const say = (text: string) => { window.clearTimeout(timer); if (note.textContent !== text) note.textContent = text; };

  const wrap = document.createElement('div');
  wrap.className = `ed-${kind}-wrap`;
  const label = input.closest('label')!;
  label.after(wrap);
  wrap.innerHTML = `<ul class="ed-suggest ed-${kind}-suggest" id="${kind}-suggestions" hidden></ul><p class="sr-only" role="status" aria-live="polite"></p>`;
  const list = wrap.querySelector('ul')!;
  list.setAttribute('aria-label', words.suggestions);
  const status = wrap.querySelector('p')!;
  const close = () => { list.hidden = true; list.textContent = ''; };
  const buttons = () => Array.from(list.querySelectorAll('button'));

  function refreshNote(): void {
    const o = select!.selectedOptions[0];
    if (!o?.value) return say('');
    if (sameByline(input!.value, names(o))) return say(o.dataset.hidden ? words.hidden : '');
    say(named(o.dataset.names ? words.mismatch : words.unsure, o.dataset.name!));
  }
  /** While typing, wait for a pause before saying anything. */
  const noteSoon = () => { window.clearTimeout(timer); timer = window.setTimeout(refreshNote, 800); };
  let choosing = false; // fill() fires input events of its own: they must not reopen the list
  /** Fill the box for a chosen entry (`replace` = the person pressed its button) and tell the editor script. */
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
      hint.textContent = words.use;
      name.textContent = o.dataset.name!;
      b.append(hint, name);
      if (o.dataset.detail) { const detail = document.createElement('span'); detail.textContent = ` ${o.dataset.detail}`; b.append(detail); }
      b.addEventListener('click', () => {
        select!.value = o.value;
        fill(o, true);
        status.textContent = named(words.linked, o.textContent ?? '');
        input!.focus();
        close();
      });
      li.append(b);
      list.append(li);
    }
    list.hidden = !found.length;
    status.textContent = found.length ? `${found.length} ${found.length === 1 ? words.one : words.many}` : '';
  }

  input.addEventListener('input', () => { if (choosing) return; suggest(); noteSoon(); });
  select.addEventListener('change', () => { const o = select.selectedOptions[0]; close(); if (o?.value) fill(o, false); else refreshNote(); });
  // After each save: the server's note, and the choice that save stored, so the next change is measured from it. When the
  // server holds something this save did not post (a profile shown to readers since this page was opened), the menu here
  // never offered it: taking it over would turn the next save into "No profile". A choice the server kept out (`refused`) is
  // different: the person asked for something, so the menu goes back to what is stored (unless they have chosen again while
  // the save was on its way) and the message stays until they touch the box or the menu.
  document.getElementById('draft-form')!.addEventListener(`editor:${kind}`, (e) => {
    const state = (e as CustomEvent<{ offered: string; note: string; posted: FormDataEntryValue | null; refused?: boolean }>).detail;
    if (state.refused) {
      if (select.value === state.posted) {
        select.value = options().some((o) => o.value === state.offered) ? state.offered : '';
        was.value = select.value;
      }
      kept = state.note;
      return say(state.note);
    }
    if (state.offered === state.posted) was.value = state.offered;
    if (kept && select.value === was.value) return; // a later autosave neither repeats the message nor replaces it
    say(state.note);
  });
  for (const el of [input, select]) el.addEventListener('input', () => { kept = ''; });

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

for (const box of document.querySelectorAll<HTMLElement>('[data-profile-field]')) setUp(box);
