// Typing on the story on Review (issue #346). Paragraphs and headings the canvas's own text rules can read without loss
// are made editable where they are drawn; each writes back into the Story text box, which is what Review saves, so saving,
// publishing and conflicts are what they were. Without this script the box is there as before.
import { parseRich, writeRich } from '../lib/canvas-markdown';
import { reviewParts } from '../lib/review-parts';
import { fill, read } from './canvas/view';

const HEADING = /^(#{1,6}) (?=\S)/;

export function typeOnStory(form: HTMLFormElement, say: (words: string) => void): void {
  const box = form.querySelector<HTMLTextAreaElement>('#rv-words textarea[name="body"]');
  const story = form.querySelector<HTMLElement>('.rv-text');
  if (!box || !story) return;
  const chunks = reviewParts(box.value);
  const slots = Array.from(story.querySelectorAll<HTMLElement>(':scope > [data-part]'));
  if (!chunks || slots.length !== chunks.length) return;
  let writing = false;
  let typable = 0;
  chunks.forEach((chunk, i) => {
    if (chunk.includes('{{')) return; // a photo's line
    const heading = HEADING.exec(chunk);
    const prefix = heading && !chunk.includes('\n') ? heading[0] : '';
    const paras = parseRich(chunk.slice(prefix.length));
    if (paras?.length !== 1 || !paras[0].cells.length) return;
    const { lead, trail } = paras[0];
    const line = document.createElement(prefix ? `h${Math.min(6, Math.max(2, heading![1].length))}` : 'p');
    fill(document, line, paras[0].cells);
    line.setAttribute('contenteditable', 'true');
    line.setAttribute('role', 'textbox');
    line.setAttribute('aria-multiline', 'false');
    line.setAttribute('aria-label', `${prefix ? 'Heading' : 'Paragraph'} ${i + 1} of the story`);
    line.spellcheck = true;
    line.className = 'rv-type';
    line.addEventListener('beforeinput', (event) => {
      const type = event.inputType;
      if (type === 'insertParagraph' || type === 'insertLineBreak') { event.preventDefault(); say('To start a new line or paragraph, use “Change the words as text”.'); return; }
      if (type.startsWith('format') || type === 'insertFromDrop' || type === 'deleteByDrag') event.preventDefault();
      // Pasted as plain words on one line.
      if (type === 'insertFromPaste') {
        event.preventDefault();
        const words = (event.dataTransfer?.getData('text/plain') ?? '').replace(/\s+/g, ' ');
        if (words) document.execCommand('insertText', false, words);
      }
    });
    // A link is a place to type here, not a way off the page.
    line.addEventListener('click', (event) => { if ((event.target as Element).closest('a')) event.preventDefault(); });
    line.addEventListener('input', () => {
      const cells = read(line);
      const written = cells.length ? prefix + writeRich([{ cells, lead, trail }]).text : '';
      chunks[i] = written;
      writing = true;
      box.value = chunks.join('\n\n');
      box.dispatchEvent(new Event('input', { bubbles: true }));
      writing = false;
    });
    slots[i].replaceChildren(line);
    typable++;
  });
  // The text box was typed into: the lines on the story would write the older words back, so they stop until a save.
  if (typable && !box.dataset.watched) {
    box.dataset.watched = '1';
    box.addEventListener('input', () => {
      if (writing) return;
      for (const line of form.querySelectorAll<HTMLElement>('.rv-text .rv-type')) line.removeAttribute('contenteditable');
    });
  }
  const hint = form.querySelector<HTMLElement>('[data-type-hint]');
  if (hint) hint.hidden = !typable;
}
