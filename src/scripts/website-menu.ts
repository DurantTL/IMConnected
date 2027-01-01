// The Website screen's Menu tab (#351): a list of the links, one link's fields at a time, and the menu drawn in the
// header as it is typed. Moving swaps the "Position" numbers the server sorts by, so the saved order is what is listed.
import { websiteFrame } from './website-frame';

const form = document.querySelector<HTMLFormElement>('form.ws-menu');
if (form) {
  const panels = [...form.querySelectorAll<HTMLElement>('[data-row]')];
  const nav = form.querySelector<HTMLElement>('[data-menu-list]')!;
  const list = nav.querySelector('ol')!;
  const add = nav.querySelector<HTMLButtonElement>('[data-add]')!;
  const field = (panel: HTMLElement, name: string) => panel.querySelector<HTMLInputElement>(`[name^="${name}."]`)!;
  const filled = (p: HTMLElement) => !!(field(p, 'label').value || field(p, 'href').value);
  const order = (p: HTMLElement) => Number(field(p, 'order').value);
  /** Rows just added, which are listed while still blank. */
  const added = new Set<HTMLElement>();
  const listed = () => panels.filter((p) => filled(p) || added.has(p)).sort((a, b) => order(a) - order(b));
  let current: HTMLElement | undefined = listed()[0];
  form.classList.add('ws-js');
  nav.hidden = false;
  panels.forEach((p) => {
    p.querySelector<HTMLElement>('[data-moves]')!.hidden = false;
    p.querySelector<HTMLElement>('.ws-position')!.hidden = true;
  });

  const nameOf = (p: HTMLElement) => field(p, 'label').value || 'New link';
  const render = () => {
    const rows = listed();
    list.replaceChildren(...rows.map((p) => {
      const button = document.createElement('button');
      button.type = 'button';
      if (p === current) button.setAttribute('aria-current', 'true');
      const name = document.createElement('span'), off = document.createElement('span');
      name.textContent = nameOf(p);
      off.className = 'ws-off';
      off.textContent = field(p, 'visible').checked ? '' : 'Hidden';
      button.append(name, off);
      button.addEventListener('click', () => select(p, true));
      const li = document.createElement('li');
      li.append(button);
      return li;
    }));
    panels.forEach((p) => {
      p.toggleAttribute('data-current', p === current);
      p.querySelector('h2')!.textContent = nameOf(p);
      const at = rows.indexOf(p);
      p.querySelector<HTMLButtonElement>('[data-move="-1"]')!.disabled = at <= 0;
      p.querySelector<HTMLButtonElement>('[data-move="1"]')!.disabled = at < 0 || at === rows.length - 1;
    });
    add.disabled = rows.length >= panels.length;
  };
  /** "Position" stays 1 to the number of rows: an out-of-range hidden number would stop Save without a word. */
  const renumber = () => {
    const rows = listed();
    [...rows, ...panels.filter((p) => !rows.includes(p))].forEach((p, i) => { field(p, 'order').value = String(i + 1); });
  };
  const select = (panel: HTMLElement, focus: boolean) => {
    current = panel;
    render();
    if (focus) panel.querySelector<HTMLElement>('h2')!.focus();
  };

  const picture = websiteFrame(form, {
    url: '/admin/website/menu-preview',
    prepare: (page, width) => {
      // Each menu link in the picture remembers which row it is, before its address is taken out.
      const rows = listed().filter((p) => field(p, 'visible').checked);
      for (const holder of page.querySelectorAll('.site-header [data-navigation-items]')) {
        const left = [...rows];
        for (const a of holder.querySelectorAll('a')) {
          const at = left.findIndex((p) => field(p, 'label').value.trim() === a.textContent!.trim());
          if (at >= 0) a.setAttribute('data-ws-row', String(panels.indexOf(left.splice(at, 1)[0])));
        }
      }
      // A phone keeps the menu closed until it is pressed; here it is shown open.
      if (width === 'phone') page.querySelectorAll('.mobile-nav').forEach((m) => { m.setAttribute('data-open', 'true'); m.removeAttribute('inert'); });
    },
    ready: (doc) => doc.addEventListener('click', (e) => {
      const row = (e.target as Element).closest<HTMLElement>('[data-ws-row]');
      if (row) select(panels[Number(row.dataset.wsRow)], true);
    }, true),
  });

  const changed = (e: Event) => {
    const input = e.target as HTMLInputElement;
    if (!input.name) return;
    render();
    picture.later(input.type === 'checkbox' ? 50 : 700);
  };
  form.addEventListener('input', changed);
  form.addEventListener('change', changed);

  /** A change made by a button: the unsaved warning and the picture hear of it like typing. */
  const touched = (input: HTMLInputElement) => input.dispatchEvent(new Event('input', { bubbles: true }));
  form.addEventListener('click', (e) => {
    const button = (e.target as Element).closest<HTMLButtonElement>('button');
    const panel = button?.closest<HTMLElement>('[data-row]');
    if (button === add) {
      const blank = panels.find((p) => !filled(p) && !added.has(p));
      if (!blank) return;
      // Last in the list, shown, and not the link that was removed from this row.
      field(blank, 'order').value = String(panels.length + 1);
      field(blank, 'visible').checked = true;
      blank.querySelector<HTMLInputElement>('[name^="id."]')!.value = `custom-${crypto.randomUUID()}`;
      added.add(blank);
      renumber();
      select(blank, false);
      field(blank, 'label').focus();
    } else if (panel && button?.dataset.move) {
      const rows = listed(), other = rows[rows.indexOf(panel) + Number(button.dataset.move)];
      if (!other) return;
      const mine = field(panel, 'order'), theirs = field(other, 'order');
      [mine.value, theirs.value] = [theirs.value, mine.value];
      touched(mine);
      (button.disabled ? panel.querySelector<HTMLElement>('h2')! : button).focus();
    } else if (panel && button?.matches('[data-remove]')) {
      const rows = listed(), at = rows.indexOf(panel);
      added.delete(panel);
      field(panel, 'label').value = '';
      field(panel, 'href').value = '';
      renumber();
      current = rows[at + 1] ?? rows[at - 1];
      touched(field(panel, 'label'));
      (current?.querySelector<HTMLElement>('h2') ?? add).focus();
    }
  });
  renumber();
  render();
}
