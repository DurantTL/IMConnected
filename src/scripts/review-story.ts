// Typing on the story on Review (issue #346). Paragraphs and headings the canvas's own text rules can read without loss
// are made editable where they are drawn; each writes back into the Story text box, which is what Review saves, so saving,
// publishing and conflicts are what they were. Without this script the box is there as before.
import { parseRich, writeRich } from '../lib/canvas-markdown';
import { reviewParts } from '../lib/review-parts';
import { fill, read } from './canvas/view';

const HEADING = /^(#{1,6}) (?=\S)/;
/** A `#` at the end of a heading after a space is read as its closing mark and not shown. */
const CLOSING = /(^|\s)(#+)\s*$/;
// True while a line writes into the text box, so that it is not taken for typing there. Kept across redraws.
let writing = false;

export function typeOnStory(form: HTMLFormElement, say: (words: string) => void): void {
  const box = form.querySelector<HTMLTextAreaElement>('#rv-words textarea[name="body"]');
  const story = form.querySelector<HTMLElement>('.rv-text');
  if (!box || !story) return;
  const chunks = reviewParts(box.value);
  const slots = Array.from(story.querySelectorAll<HTMLElement>(':scope > [data-part]'));
  if (!chunks || slots.length !== chunks.length) {
    // Nothing here can be typed on (the words changed in the text box): the hint no longer says it can.
    const old = form.querySelector<HTMLElement>('[data-type-hint]');
    if (old) old.hidden = true;
    return;
  }
  let typable = 0;
  chunks.forEach((chunk, i) => {
    if (chunk.includes('{{')) return; // a photo's line
    const heading = HEADING.exec(chunk);
    const prefix = heading && !chunk.includes('\n') ? heading[0] : '';
    if (prefix && CLOSING.test(chunk.slice(prefix.length))) return; // its closing marks would show
    const paras = parseRich(chunk.slice(prefix.length));
    if (paras?.length !== 1 || !paras[0].cells.length) return;
    const { lead, trail } = paras[0];
    const line = document.createElement(prefix ? `h${Math.min(6, Math.max(2, heading![1].length))}` : 'p');
    fill(document, line, paras[0].cells);
    line.setAttribute('contenteditable', 'true');
    // A heading stays a heading to a screen reader; the description says what can be done with it.
    if (prefix) line.setAttribute('aria-description', 'Heading, type to change it');
    else {
      line.setAttribute('role', 'textbox');
      line.setAttribute('aria-multiline', 'false');
      line.setAttribute('aria-label', `Paragraph ${i + 1} of the story`);
    }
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
    // Held with Ctrl or Command it opens in a new tab, to check where it leads.
    line.addEventListener('click', (event) => {
      const link = (event.target as Element).closest('a');
      if (!link) return;
      event.preventDefault();
      if ((event.ctrlKey || event.metaKey) && link.getAttribute('href')) window.open(link.getAttribute('href')!, '_blank', 'noopener,noreferrer');
    });
    line.addEventListener('input', () => {
      const cells = read(line);
      const made = writeRich([{ cells, lead, trail }]);
      if (made.simplified) say('Some bold, italic or link could not be kept here. Check it in the full editor.');
      const words = prefix ? made.text.replace(CLOSING, (_, space: string, marks: string) => space + '\\#'.repeat(marks.length)) : made.text;
      // Nothing to see (an emptied line) leaves no empty heading behind.
      chunks[i] = cells.length && words.trim() ? prefix + words : '';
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
      const hint = form.querySelector<HTMLElement>('[data-type-hint]');
      if (hint) hint.textContent = 'You changed the text box, so the story above shows the earlier words. Press “Save words” to see them and type here again.';
    });
  }
  const hint = form.querySelector<HTMLElement>('[data-type-hint]');
  if (hint) {
    hint.hidden = !typable;
    hint.textContent = 'Tap the headline, summary or text to change it. Press “Save words” when you are done.';
  }
}
