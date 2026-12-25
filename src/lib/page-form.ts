// Reads the page editor's form (issue #189), refusing oversized values instead of cutting them. The same text cleaning, module
// parsing and photo crop rules as the story editor.
import { clean } from './storyfile';
import { checkStoryBlockLength, parseStoryBlocks, photoFit, photoFitFill, photoZoom, focalPoint } from './story-blocks';
import { PAGE_LIMITS, type PageFields } from './pages';
import { pageWords } from './page-words';

function text(form: FormData, name: string, max: number, label: string): string {
  const v = form.get(name);
  if (v === null) return '';
  if (typeof v !== 'string') throw new Error(`${label} could not be read.`);
  const out = clean(v).replace(/\r\n?/g, '\n');
  if (out.length > max) throw new Error(`${label} is longer than ${max.toLocaleString('en-US')} characters.`);
  return out;
}
const line = (form: FormData, name: string, max: number, label: string) => text(form, name, max, label).replace(/\s+/g, ' ').trim();

/** Throws an Error with an editor-readable message, worded for a page. */
export function readPageFields(form: FormData): PageFields {
  try { return read(form); } catch (e) { throw new Error(pageWords((e as Error).message)); }
}
function read(form: FormData): PageFields {
  const fields: PageFields = {
    title: line(form, 'title', PAGE_LIMITS.title, 'The title'),
    description: line(form, 'description', PAGE_LIMITS.description, 'The description'),
    photos: new Map(),
  };
  if (form.has('address')) fields.address = line(form, 'address', 200, 'The address');
  if (form.has('body')) fields.body = text(form, 'body', PAGE_LIMITS.body, 'The page text');
  const raw = form.get('storyBlocks');
  if (raw !== null) {
    if (typeof raw !== 'string') throw new Error('Page modules could not be read.');
    fields.blocks = parseStoryBlocks(raw);
    checkStoryBlockLength(fields.blocks);
  }
  const photo = (id: string) => {
    const key = Number(id);
    const entry = fields.photos.get(key) ?? {};
    fields.photos.set(key, entry);
    return entry;
  };
  for (const key of new Set(form.keys())) {
    const m = /^photo_(\d{1,12})_(alt|caption|credit|focalX|focalY|zoom|fit|fitFill)$/.exec(key);
    if (!m) continue;
    const [, id, name] = m;
    // A hidden "cover" comes before the "fit whole photo" checkbox, so the last value wins.
    const value = form.getAll(key).at(-1);
    if (name === 'alt' || name === 'caption' || name === 'credit') photo(id)[name] = line(form, key, PAGE_LIMITS[name], name === 'alt' ? 'A photo description' : name === 'caption' ? 'A photo caption' : 'A photo credit');
    else if (name === 'focalX' || name === 'focalY') photo(id)[name] = focalPoint(value);
    else if (name === 'zoom') photo(id).zoom = photoZoom(value);
    else if (name === 'fit') photo(id).fit = photoFit(value);
    else photo(id).fitFill = photoFitFill(value);
  }
  return fields;
}

