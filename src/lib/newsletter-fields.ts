// The builder's block cards as HTML (issue #275): one drawing for the server (no JavaScript) and the browser (after an
// add, move or undo). Pure; every value is escaped here. The field names are the ones dataFromForm() reads.
import { esc, type StoryInfo } from './newsletter-email.ts';
import {
  ALIGNS, BACKGROUNDS, BACKGROUND_NAMES, DESIGN_LATER, LIMITS, PLACES, TYPE_NAMES, textLimit, wordColor,
  type Block, type EditionData,
} from './newsletter-data.ts';

export interface PictureChoice { from: string; src: string; label: string }
export interface FieldContext {
  /** Where the dashboard shows a stored copy. */
  pictures: string;
  stories: Record<string, (StoryInfo & { photos: PictureChoice[] }) | null>;
  /** Photos that can be copied: from the offered stories and the photo library. */
  choices: PictureChoice[];
  readOnly?: boolean;
}

const field = (id: string, label: string, control: string, hint = '') =>
  `<div class="nl-field"><label for="${id}">${esc(label)}</label>${control}${hint ? `<p class="nl-hint">${esc(hint)}</p>` : ''}</div>`;
const input = (name: string, value: string, max: number, extra = '') => `<input id="${name}" name="${name}" value="${esc(value)}" maxlength="${max}" autocomplete="off" ${extra}>`;
const area = (name: string, value: string, max: number, rows: number, extra = '') => `<textarea id="${name}" name="${name}" maxlength="${max}" rows="${rows}" ${extra}>\n${esc(value)}</textarea>`;
const select = (name: string, options: readonly (readonly [string, string])[], value: string) =>
  `<select id="${name}" name="${name}">${options.map(([v, l]) => `<option value="${esc(v)}"${v === value ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
const op = (value: string, label: string, about: string, extra = '') =>
  `<button type="submit" name="do" value="${value}" class="cms-btn secondary" ${extra}>${label}<span class="nl-sr"> ${esc(about)}</span></button>`;

function pictureFields(b: Block, ctx: FieldContext, choices: PictureChoice[], about: string): string {
  const p = `b${b.id}_`;
  const current = b.pic.file
    ? `<img class="nl-thumb" src="${esc(ctx.pictures + b.pic.file)}" alt="" width="160" loading="lazy">`
    : '<p class="nl-hint">No picture yet.</p>';
  const options: [string, string][] = [['', b.pic.file ? 'Keep this picture' : 'Choose a photo'], ...choices.map((c) => [c.from, c.label] as [string, string])];
  return `<div class="nl-picture">${current}`
    + field(`${p}source`, 'Use a photo already on the site', select(`${p}source`, options, '').replace('<select ', '<select data-source '))
    + field(`${p}file`, 'Or upload a picture', `<input id="${p}file" name="${p}file" type="file" accept="image/jpeg,image/png,image/webp,image/avif" data-upload>`, 'A copy is made for email. Your own file is not changed.')
    + (b.pic.file && b.type !== 'story' ? op(`nopic:${b.id}`, 'Remove the picture', about) : '')
    + '</div>';
}

function fields(b: Block, data: EditionData, ctx: FieldContext, about: string): string {
  const p = `b${b.id}_`;
  if (b.type === 'story') {
    const story = ctx.stories[b.slug];
    if (!story) return `<p class="nl-warn" role="note">This story is no longer on the site, so it is left out of the email.</p><p class="nl-hint">${esc(b.title || `/stories/${b.slug}/`)}</p>`
      + `<input type="hidden" name="${p}title" value="${esc(b.title)}"><input type="hidden" name="${p}summary" value="${esc(b.summary)}"><input type="hidden" name="${p}label" value="${esc(b.label)}"><input type="hidden" name="${p}place" value="${b.place}"><input type="hidden" name="${p}alt" value="${esc(b.alt)}">`;
    return `<p class="nl-story-name"><a href="/stories/${esc(b.slug)}/" target="_blank" rel="noopener">${esc(story.title)}<span class="nl-sr"> (opens in a new tab)</span></a></p>`
      + field(`${p}title`, 'Title in this newsletter', input(`${p}title`, b.title, LIMITS.title, `placeholder="${esc(story.title)}"`), 'Empty uses the story’s own words. The story is not changed.')
      + field(`${p}summary`, 'Summary', area(`${p}summary`, b.summary, LIMITS.summary, 3, `placeholder="${esc(story.summary)}"`))
      + field(`${p}label`, 'Button words', input(`${p}label`, b.label, LIMITS.label, `placeholder="${esc(data.settings.button)}"`))
      + ((b.title || b.summary || b.label) ? op(`words:${b.id}`, 'Use the story’s words again', about) : '')
      + field(`${p}place`, 'Photo place', select(`${p}place`, Object.entries(PLACES), b.place))
      + field(`${p}alt`, 'Describe the photo', input(`${p}alt`, b.alt, LIMITS.alt, `placeholder="${esc(story.alt || story.title)}"`))
      + pictureFields(b, ctx, story.photos, about);
  }
  if (b.type === 'text') return field(`${p}text`, 'Words', area(`${p}text`, b.text, textLimit(b.type), 6), '**bold**, *italic* and [words](https://address). Leave an empty line between paragraphs.');
  if (b.type === 'heading') return field(`${p}text`, 'Heading', input(`${p}text`, b.text, textLimit(b.type)));
  if (b.type === 'quote') return field(`${p}text`, 'Quote', area(`${p}text`, b.text, textLimit(b.type), 3)) + field(`${p}who`, 'Who said it', input(`${p}who`, b.who, LIMITS.who));
  if (b.type === 'button') return field(`${p}label`, 'Button words', input(`${p}label`, b.label, LIMITS.label)) + field(`${p}url`, 'Link', input(`${p}url`, b.url, LIMITS.url, 'inputmode="url" placeholder="https://"'));
  if (b.type === 'video') return field(`${p}url`, 'Video link', input(`${p}url`, b.url, LIMITS.url, 'inputmode="url" placeholder="https://"'), 'YouTube, Vimeo or a story on this site. Email can’t play video, so readers tap the picture to watch.')
    + field(`${p}label`, 'Words under the picture', input(`${p}label`, b.label, LIMITS.label, 'placeholder="Watch the video"'))
    + field(`${p}alt`, 'Describe the picture', input(`${p}alt`, b.alt, LIMITS.alt)) + pictureFields(b, ctx, ctx.choices, about);
  if (b.type === 'sponsor') return field(`${p}label`, 'Sponsor’s name', input(`${p}label`, b.label, LIMITS.label))
    + field(`${p}url`, 'Sponsor’s link', input(`${p}url`, b.url, LIMITS.url, 'inputmode="url" placeholder="https://"'))
    + field(`${p}alt`, 'Describe the picture', input(`${p}alt`, b.alt, LIMITS.alt)) + pictureFields(b, ctx, ctx.choices, about);
  if (b.type === 'picture') return pictureFields(b, ctx, ctx.choices, about)
    + field(`${p}alt`, 'Describe the picture for people who can’t see it', input(`${p}alt`, b.alt, LIMITS.alt))
    + field(`${p}url`, 'Link (optional)', input(`${p}url`, b.url, LIMITS.url, 'inputmode="url" placeholder="https://"'));
  if (b.type === 'social') return `<p class="nl-hint">Up to ${LIMITS.links} links.</p>` + Array.from({ length: LIMITS.links }, (_, i) => {
    const link = b.links[i] ?? { label: '', url: '' };
    return `<div class="nl-link">${field(`${p}ln${i}`, `Name ${i + 1}`, input(`${p}ln${i}`, link.label, LIMITS.label))}${field(`${p}lu${i}`, `Link ${i + 1}`, input(`${p}lu${i}`, link.url, LIMITS.url, 'inputmode="url" placeholder="https://"'))}</div>`;
  }).join('');
  if (b.type === 'design') return `<p class="nl-hint">${esc(DESIGN_LATER)}</p>`;
  return '<p class="nl-hint">A line between parts.</p>';
}

function styleFields(b: Block, data: EditionData): string {
  const p = `b${b.id}_`;
  const backgrounds = [...new Set([...BACKGROUNDS, data.settings.color, b.bg])];
  const words = b.type !== 'divider' && b.type !== 'picture';
  return `<details class="nl-style" data-keep="${b.id}"><summary>Style</summary>`
    + field(`${p}bg`, 'Background', select(`${p}bg`, backgrounds.map((c) => [c, c === data.settings.color && c ? 'Main color' : BACKGROUND_NAMES[c] ?? c] as const), b.bg))
    + (words ? `<div class="nl-field"><label class="nl-check"><input type="checkbox" name="${p}colorOn"${b.color ? ' checked' : ''}> Own ${b.type === 'button' ? 'button' : 'word'} color</label><label for="${p}color" class="nl-sr">${b.type === 'button' ? 'Button' : 'Word'} color</label><input id="${p}color" name="${p}color" type="color" value="${b.color || (b.type === 'button' ? data.settings.color : wordColor(b))}" data-turns="${p}colorOn"></div>`
      + field(`${p}align`, 'Line up', select(`${p}align`, Object.entries(ALIGNS), b.align))
      + (['text', 'heading', 'quote', 'story'].includes(b.type) ? field(`${p}size`, 'Size (13 to 44, empty for the usual)', `<input id="${p}size" name="${p}size" type="number" min="13" max="44" value="${b.size || ''}">`) : '')
      : `<input type="hidden" name="${p}align" value="${b.align}">`)
    + field(`${p}space`, 'Space around it (0 to 50)', `<input id="${p}space" name="${p}space" type="number" min="0" max="50" value="${b.space}">`)
    + '</details>';
}

export function blocksHtml(data: EditionData, ctx: FieldContext): string {
  const n = data.blocks.length;
  return data.blocks.map((b, i) => {
    const name = TYPE_NAMES[b.type];
    const about = `block ${i + 1}, ${name}`;
    return `<li class="nl-block" id="b${b.id}" data-block="${b.id}"><input type="hidden" name="b" value="${b.id}"><input type="hidden" name="b${b.id}_type" value="${b.type}">`
      + `<fieldset${ctx.readOnly ? ' disabled' : ''}><legend>Block ${i + 1} of ${n}: ${name}</legend>`
      + `<div class="nl-tools"><button type="button" class="cms-btn secondary nl-drag" data-drag hidden aria-label="Drag ${esc(about)}. Arrow keys move it.">&#8942;&#8942;</button>`
      + op(`up:${b.id}`, 'Up', about, i === 0 ? 'disabled' : '') + op(`down:${b.id}`, 'Down', about, i === n - 1 ? 'disabled' : '')
      + op(`copy:${b.id}`, 'Copy', about) + op(`remove:${b.id}`, 'Remove', about) + '</div>'
      + fields(b, data, ctx, about) + styleFields(b, data) + '</fieldset></li>';
  }).join('');
}
