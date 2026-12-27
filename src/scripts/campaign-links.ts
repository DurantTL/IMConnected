// Campaign links (issue #280). Everything here is an extra: the forms, the SVG download and the address to select work
// without it. It suggests the tag from the name, copies an address and draws a code's PNG in the browser.
import { slugTag } from '../lib/campaign-link-rules';
import { QUIET } from '../lib/qr';

const name = document.querySelector<HTMLInputElement>('#cl-name');
const tag = document.querySelector<HTMLInputElement>('#cl-tag');
if (name && tag) {
  // Once someone writes a tag of their own it is left alone.
  let own = tag.value !== '' && tag.value !== slugTag(name.value);
  tag.addEventListener('input', () => { own = tag.value !== ''; });
  name.addEventListener('input', () => { if (!own) tag.value = slugTag(name.value); });
}

const said = document.querySelector<HTMLElement>('#cl-said');
let saying: ReturnType<typeof setTimeout> | undefined;
/** Emptied first and filled a moment later, or a second "Link copied." would be no change and not be read out. */
const say = (words: string) => {
  if (!said) return;
  clearTimeout(saying);
  said.textContent = '';
  saying = setTimeout(() => { said.textContent = words; }, 100);
};

let shown: HTMLButtonElement | undefined;
let showing: ReturnType<typeof setTimeout> | undefined;
/** The result on the button that was pressed, for a few seconds. */
const show = (button: HTMLButtonElement, state: 'done' | 'refused') => {
  clearTimeout(showing);
  delete shown?.dataset.state;
  shown = button;
  button.dataset.state = state;
  showing = setTimeout(() => { delete button.dataset.state; }, 5000);
};

for (const button of document.querySelectorAll<HTMLButtonElement>('button[data-copy]')) {
  button.hidden = false;
  button.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(button.dataset.copy!);
      show(button, 'done');
      say('Link copied.');
    } catch {
      const address = document.getElementById(button.dataset.address!);
      if (address) getSelection()?.selectAllChildren(address);
      show(button, 'refused');
      say('The link could not be copied. Its address is selected now, so you can copy it yourself.');
    }
  });
}

/** The smallest whole number of pixels for a module that makes the picture at least this wide, so edges stay sharp. */
const PNG_MIN = 1000;
for (const button of document.querySelectorAll<HTMLButtonElement>('button[data-png]')) {
  button.hidden = false;
  button.addEventListener('click', () => {
    const rows = button.dataset.png!.split(',');
    const all = rows.length + QUIET * 2, k = Math.ceil(PNG_MIN / all);
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = all * k;
    const g = canvas.getContext('2d')!;
    g.fillStyle = 'white';
    g.fillRect(0, 0, canvas.width, canvas.height);
    g.fillStyle = 'black';
    rows.forEach((row, r) => { for (let c = 0; c < row.length; c++) if (row[c] === '1') g.fillRect((c + QUIET) * k, (r + QUIET) * k, k, k); });
    canvas.toBlob((blob) => {
      const trouble = document.querySelector('#cl-png-said');
      if (trouble) trouble.textContent = blob ? '' : 'The picture could not be made. Download the SVG instead.';
      if (!blob) return;
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = button.dataset.file!;
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
    }, 'image/png');
  });
}
