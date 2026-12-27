// The builder's block cards as HTML (issue #275): one drawing for the server (no JavaScript) and the browser (after an
// add, move or undo). Pure; every value is escaped here. The field names are the ones dataFromForm() reads.
import { esc, type StoryInfo } from './newsletter-email.ts';
import {
  ALIGNS, BACKGROUNDS, BACKGROUND_NAMES, LIMITS, PLACES, TYPE_NAMES, textLimit, wordColor,
  type Block, type EditionData,
} from './newsletter-data.ts';

/** `alt` is the description that belongs to this very photo. */
export interface PictureChoice { from: string; src: string; label: string; alt: string }
export interface FieldContext {
  /** Where the dashboard shows a stored copy. */
  pictures: string;
  stories: Record<string, (StoryInfo & { photos: PictureChoice[] }) | null>;
  /** Photos that can be copied: from the offered stories and the photo library. */
  choices: PictureChoice[];
  /** Studio designs that have a picture. */
  designs: PictureChoice[];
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

/** A block's picture as it is now. The browser replaces just this when a copy is ready, so nothing being typed is touched. */
export const shotHtml = (b: Block, pictures: string, about: string): string => (b.pic.file
  ? `<img class="nl-thumb" src="${esc(pictures + b.pic.file)}" alt="" width="160" height="${Math.round((160 * b.pic.h) / (b.pic.w || 1))}" loading="lazy">${b.type === 'story' ? '' : op(`nopic:${b.id}`, 'Remove the picture', about)}`
  : '<p class="nl-hint">No picture yet.</p>');

const altField = (b: Block, label: string): string => field(`b${b.id}_alt`, label, input(`b${b.id}_alt`, b.alt, LIMITS.alt, `placeholder="${esc(b.pic.alt)}"`), 'If this is empty, the description that came with the photo is used.');

function pictureFields(b: Block, ctx: FieldContext, choices: PictureChoice[], about: string): string {
  const p = `b${b.id}_`;
  const options: [string, string][] = [['', 'Choose a photo'], ...choices.map((c) => [c.from, c.label] as [string, string])];
  return `<div class="nl-picture"><div data-shot="${b.id}">${shotHtml(b, ctx.pictures, about)}</div>`
    + field(`${p}source`, 'Use a photo already on the site', select(`${p}source`, options, '').replace('<select ', '<select data-source '))
    + field(`${p}file`, 'Or upload a picture', `<input id="${p}file" name="${p}file" type="file" accept="image/jpeg,image/png,image/webp,image/avif" data-upload>`, 'A copy is made for email. Your own file is not changed.')
    + '</div>';
}

function fields(b: Block, data: EditionData, ctx: FieldContext, about: string): string {
  const p = `b${b.id}_`;
  if (b.type === 'story') {
    const story = ctx.stories[b.slug];
    if (!story) return `<p class="nl-warn" role="note">This story is no longer on the site, so it is left out of the email.</p><p class="nl-hint">${esc(b.title || `/stories/${b.slug}/`)}</p>`
      + `<input type="hidden" name="${p}title" value="${esc(b.title)}"><input type="hidden" name="${p}summary" value="${esc(b.summary)}"><input type="hidden" name="${p}label" value="${esc(b.label)}"><input type="hidden" name="${p}place" value="${b.place}"><input type="hidden" name="${p}alt" value="${esc(b.alt)}">`;
    return `<p class="nl-story-name"><a href="/stories/${esc(b.slug)}/" target="_blank" rel="noopener"><span${story.lang ? ` lang="${esc(story.lang)}"` : ''}>${esc(story.title)}</span><span class="nl-sr"> (opens in a new tab)</span></a></p>`
      + field(`${p}title`, 'Title in this newsletter', input(`${p}title`, b.title, LIMITS.title, `placeholder="${esc(story.title)}"`), 'Empty uses the story’s own words. The story is not changed.')
      + field(`${p}summary`, 'Summary', area(`${p}summary`, b.summary, LIMITS.summary, 3, `placeholder="${esc(story.summary)}"`))
      + field(`${p}label`, 'Button words', input(`${p}label`, b.label, LIMITS.label, `placeholder="${esc(data.settings.button)}"`))
      + `<div data-words="${b.id}"${b.title || b.summary || b.label ? '' : ' hidden'}>${op(`words:${b.id}`, 'Use the story’s words again', about)}</div>`
      + field(`${p}place`, 'Photo place', select(`${p}place`, Object.entries(PLACES), b.place))
      + altField(b, 'Describe the photo')
      + pictureFields(b, ctx, story.photos, about);
  }
  if (b.type === 'text') return field(`${p}text`, 'Words', area(`${p}text`, b.text, textLimit(b.type), 6), '**bold**, *italic* and [words](https://address). Leave an empty line between paragraphs.');
  if (b.type === 'heading') return field(`${p}text`, 'Heading', input(`${p}text`, b.text, textLimit(b.type)));
  if (b.type === 'quote') return field(`${p}text`, 'Quote', area(`${p}text`, b.text, textLimit(b.type), 3)) + field(`${p}who`, 'Who said it', input(`${p}who`, b.who, LIMITS.who));
  if (b.type === 'button') return field(`${p}label`, 'Button words', input(`${p}label`, b.label, LIMITS.label)) + field(`${p}url`, 'Link', input(`${p}url`, b.url, LIMITS.url, 'inputmode="url" placeholder="https://"'));
  if (b.type === 'video') return field(`${p}url`, 'Video link', input(`${p}url`, b.url, LIMITS.url, 'inputmode="url" placeholder="https://"'), 'YouTube, Vimeo or a story on this site. Email can’t play video, so readers tap the picture to watch.')
    + field(`${p}label`, 'Words under the picture', input(`${p}label`, b.label, LIMITS.label, 'placeholder="Watch the video"'))
    + altField(b, 'Describe the picture') + pictureFields(b, ctx, ctx.choices, about);
  if (b.type === 'sponsor') return field(`${p}label`, 'Sponsor’s name', input(`${p}label`, b.label, LIMITS.label))
    + field(`${p}url`, 'Sponsor’s link', input(`${p}url`, b.url, LIMITS.url, 'inputmode="url" placeholder="https://"'))
    + altField(b, 'Describe the picture') + pictureFields(b, ctx, ctx.choices, about);
  if (b.type === 'picture') return pictureFields(b, ctx, ctx.choices, about)
    + altField(b, 'Describe the picture for people who can’t see it')
    + field(`${p}url`, 'Link (optional)', input(`${p}url`, b.url, LIMITS.url, 'inputmode="url" placeholder="https://"'));
  if (b.type === 'social') return `<p class="nl-hint">Up to ${LIMITS.links} links.</p>` + Array.from({ length: LIMITS.links }, (_, i) => {
    const link = b.links[i] ?? { label: '', url: '' };
    return `<div class="nl-link">${field(`${p}ln${i}`, `Name ${i + 1}`, input(`${p}ln${i}`, link.label, LIMITS.label))}${field(`${p}lu${i}`, `Link ${i + 1}`, input(`${p}lu${i}`, link.url, LIMITS.url, 'inputmode="url" placeholder="https://"'))}</div>`;
  }).join('');
  if (b.type === 'design') return `<div class="nl-picture"><div data-shot="${b.id}">${shotHtml(b, ctx.pictures, about)}</div>`
    + field(`${p}source`, 'Use a design from Studio', select(`${p}source`, [['', ctx.designs.length ? 'Choose a design' : 'No design to choose'], ...ctx.designs.map((c) => [c.from, c.label] as const)], '').replace('<select ', '<select data-source '), ctx.designs.length ? 'The design as it is now, in its wide shape. A later change in Studio doesn’t change this email: choose it again.' : 'Open a design in Studio and save it. Then it is here.')
    + '</div>' + altField(b, 'Describe the design, with the words in it') + field(`${p}url`, 'Link (optional)', input(`${p}url`, b.url, LIMITS.url, 'inputmode="url" placeholder="https://"'));
  return '<p class="nl-hint">A line between parts.</p>';
}

function styleFields(b: Block, data: EditionData): string {
  const p = `b${b.id}_`;
  const backgrounds = [...new Set([...BACKGROUNDS, data.settings.color, b.bg])];
  const words = b.type !== 'divider' && b.type !== 'picture' && b.type !== 'design';
  return `<details class="nl-style" data-keep="${b.id}"><summary>Style</summary>`
    + field(`${p}bg`, 'Background', select(`${p}bg`, backgrounds.map((c) => [c, c === data.settings.color && c ? 'Main color' : BACKGROUND_NAMES[c] ?? c] as const), b.bg))
    + (words ? `<div class="nl-field"><label class="nl-check"><input type="checkbox" name="${p}colorOn"${b.color ? ' checked' : ''}> Own ${b.type === 'button' ? 'button' : 'word'} color</label><label for="${p}color" class="nl-sr">${b.type === 'button' ? 'Button' : 'Word'} color</label><input id="${p}color" name="${p}color" type="color" value="${b.color || (b.type === 'button' ? data.settings.color : wordColor(b, data.settings))}" data-turns="${p}colorOn"></div>`
      + field(`${p}align`, 'Line up', select(`${p}align`, Object.entries(ALIGNS), b.align))
      + (['text', 'heading', 'quote', 'story'].includes(b.type) ? field(`${p}size`, `Size (13 to ${LIMITS.size}, empty for the usual)`, `<input id="${p}size" name="${p}size" type="number" min="13" max="${LIMITS.size}" value="${b.size || ''}">`) : '')
      : `<input type="hidden" name="${p}align" value="${b.align}">`)
    + field(`${p}space`, 'Space around it (0 to 50)', `<input id="${p}space" name="${p}space" type="number" min="0" max="50" value="${b.space}">`)
    + '</details>';
}

export function blocksHtml(data: EditionData, ctx: FieldContext): string {
  const n = data.blocks.length;
  return data.blocks.map((b, i) => {
    const name = TYPE_NAMES[b.type];
    const about = `block ${i + 1}, ${name}`;
    return `<li class="nl-block" id="b${b.id}" data-block="${b.id}"><input type="hidden" name="b" value="${b.id}"><input type="hidden" name="b${b.id}_type" value="${b.type}">${b.type === 'story' ? `<input type="hidden" name="b${b.id}_slug" value="${esc(b.slug)}">` : ''}`
      + `<fieldset${ctx.readOnly ? ' disabled' : ''}><legend>Block ${i + 1} of ${n}: ${name}</legend>`
      + `<div class="nl-tools"><button type="button" class="cms-btn secondary nl-drag" data-drag hidden aria-label="Drag ${esc(about)}. Arrow keys move it.">&#8942;&#8942;</button>`
      + op(`up:${b.id}`, 'Up', about, i === 0 ? 'disabled' : '') + op(`down:${b.id}`, 'Down', about, i === n - 1 ? 'disabled' : '')
      + op(`copy:${b.id}`, 'Copy', about) + op(`remove:${b.id}`, 'Remove', about) + '</div>'
      + fields(b, data, ctx, about) + styleFields(b, data) + '</fieldset></li>';
  }).join('');
}

export interface TrayStory { slug: string; title: string; groupName: string; date: string; lang?: string; language: string; photos: PictureChoice[] }
/** The list of stories to add. */
export const trayHtml = (items: readonly TrayStory[], used: ReadonlySet<string>, readOnly = false): string => items.map((o) => `<li data-story="${esc(o.slug)}">`
  + (o.photos[0] ? `<img src="${esc(o.photos[0].src)}" alt="" width="56" height="42" loading="lazy">` : '<span class="nl-nophoto"></span>')
  + `<span><strong${o.lang ? ` lang="${esc(o.lang)}"` : ''}>${esc(o.title)}</strong><small>${esc([o.language, o.groupName, o.date].filter(Boolean).join(' · '))}</small></span>`
  + `<button type="submit" name="do" value="add-story:${esc(o.slug)}" class="cms-btn secondary"${readOnly || used.has(o.slug) ? ' disabled' : ''}>${used.has(o.slug) ? 'Added' : 'Add'}<span class="nl-sr"> ${esc(o.title)}</span></button></li>`).join('');
/** How many of the stories are listed, said plainly. */
export const trayCount = (from: number, to: number, total: number, searched: boolean): string => (total === 0
  ? (searched ? 'No story on the site matches.' : 'No story is on the site yet.')
  : `Showing ${from === 1 ? '' : `${from} to `}${to} of ${total} ${total === 1 ? 'story' : 'stories'}${searched ? ' that match' : ' on the site'}.`);

/** Send: photos the edition no longer shows but keeps for emails already sent, each with a way to take it down. */
export function keptHtml(id: number, pictures: string, kept: readonly { key: string; name: string; files: string[] }[]): string {
  if (!kept.length) return '';
  return `<h3>Photos kept for sent emails</h3><p class="nl-hint">These are not in the edition any more, but an email already sent may show them.</p><ul class="nl-kept-photos">${kept.map((k) => `<li><img class="nl-kept" src="${esc(`${pictures}${k.files[0]}`)}" alt="" loading="lazy"><span>From ${esc(k.name)}</span> <a class="nl-link" href="/admin/newsletters/${id}?confirm=${esc(encodeURIComponent(`photo:${k.key}`))}">Take down<span class="nl-sr"> the photo from ${esc(k.name)}</span>…</a></li>`).join('')}</ul>`;
}
