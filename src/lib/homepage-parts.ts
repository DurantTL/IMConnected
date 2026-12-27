// Page parts a person can add to the home page (issue #282, part two). Pure rules only: the stored shape, the limits, the
// strict check for saving and the lenient one for reading. Parts live in the homepage_layout row's blocks as
// {key:'part-<id>', visible, part:{type,...}}: an earlier release ignores them on the page and keeps them when it saves.
import { navigationHref } from './site-navigation.ts';

export const PART_TYPES = ['quote', 'links', 'phototext', 'gallery', 'faq', 'countdown', 'button', 'people', 'slider', 'flipbook', 'map', 'compare', 'timeline', 'poll', 'quiz'] as const;
/** The parts a reader can use (issue #283), offered under their own heading. The timeline needs no script. */
export const INTERACTIVE_TYPES: readonly string[] = ['slider', 'flipbook', 'map', 'compare', 'timeline', 'poll', 'quiz'];
export type PartType = typeof PART_TYPES[number];
export const PART_LIMIT = 12;
export const PART_KEY = /^part-[a-z0-9]{1,16}$/;
export const isPartKey = (key: string) => PART_KEY.test(key);
export const PART_INFO: Record<PartType, { label: string; note: string }> = {
  quote: { label: 'Quote or verse', note: 'A short line in large lettering, with who said it or where it is from.' },
  links: { label: 'Quick links', note: 'Up to eight big links, such as “Find a church” or “Send a prayer request”.' },
  phototext: { label: 'Photo and text', note: 'One photo from the library beside a heading and a few words.' },
  gallery: { label: 'Photo gallery', note: 'Up to eight photos from the library.' },
  faq: { label: 'Questions and answers', note: 'Readers open a question to read its answer.' },
  countdown: { label: 'Countdown to the next event', note: 'How many days until the next event you have published.' },
  button: { label: 'Button', note: 'A colored band with one button, for example for giving.' },
  people: { label: 'People', note: 'Author profiles that are already public, with their photos and titles.' },
  slider: { label: 'Story slider', note: 'Recent stories in a row readers swipe or page through.' },
  flipbook: { label: 'Page-turn magazine', note: 'Turn the pages of the latest issue, or of photos from the library.' },
  map: { label: 'Story map', note: 'A simple map of tiles: where the stories come from, by state or by group.' },
  compare: { label: 'Before and after photo', note: 'Two photos readers slide between.' },
  timeline: { label: 'Timeline', note: 'Dates and what happened, in order.' },
  poll: { label: 'Reader poll', note: 'One question. Only the number of votes is kept.' },
  quiz: { label: 'Bible quiz', note: 'Questions with answers. Nothing a reader does is sent anywhere.' },
};
export interface PartPhoto { sha: string; alt: string }
export interface PartLink { label: string; href: string }
export interface PartQuestion { q: string; a: string }
export interface PartEntry { when: string; title: string; text: string }
export interface PartQuiz { q: string; answers: string[]; right: number; note?: string }
export const MAP_BY = ['state', 'group'] as const;
export interface HomePart {
  type: PartType;
  heading?: string; text?: string; by?: string; label?: string; href?: string;
  links?: PartLink[]; photos?: PartPhoto[]; questions?: PartQuestion[]; people?: number[];
  /** Poll: the question, its choices and the optional last day. Map: how places are grouped. */
  question?: string; choices?: string[]; closes?: string; mapBy?: typeof MAP_BY[number];
  entries?: PartEntry[]; quiz?: PartQuiz[];
}
/** Which fields each type has, and how many rows its list holds. */
export const PART_FIELDS: Record<PartType, { heading?: true; text?: number; by?: true; button?: true; links?: number; photos?: number; questions?: number; people?: number; poll?: number; mapBy?: true; entries?: number; quiz?: number }> = {
  quote: { text: 300, by: true },
  links: { heading: true, links: 8 },
  phototext: { heading: true, text: 1000, photos: 1 },
  gallery: { heading: true, photos: 8 },
  faq: { heading: true, questions: 8 },
  countdown: { heading: true },
  button: { heading: true, text: 300, button: true },
  people: { heading: true, people: 12 },
  slider: { heading: true },
  flipbook: { heading: true, photos: 8 },
  map: { heading: true, mapBy: true },
  compare: { heading: true, photos: 2 },
  timeline: { heading: true, entries: 12 },
  poll: { heading: true, poll: 8 },
  quiz: { heading: true, quiz: 8 },
};
export const PART_TEXT = { heading: 80, by: 100, label: 60, href: 500, link: 60, q: 200, a: 1000, alt: 300, when: 30, title: 100, entry: 400, question: 200, choice: 100, answer: 100, note: 120 } as const;
/** The answers typed one on each line: trimmed, empty lines left out. */
export const answerLines = (v: unknown): string[] => (typeof v === 'string' ? v.split('\n') : Array.isArray(v) ? v : []).map((x) => line(x)).filter(Boolean);
export const isDay = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().startsWith(v);
export const isPartType = (v: unknown): v is PartType => typeof v === 'string' && (PART_TYPES as readonly string[]).includes(v);
export const newPartKey = (taken: Set<string>): string => {
  let key: string;
  do { key = `part-${Math.random().toString(36).slice(2, 10).padEnd(8, '0')}`; } while (taken.has(key));
  return key;
};

const SHA = /^[0-9a-f]{64}$/;
const line = (v: unknown) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').normalize('NFC').trim() : '');
const lines = (v: unknown) => (typeof v === 'string' ? v.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '').replace(/\t/g, ' ').normalize('NFC').trim() : '');
const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object') : []);
const safeHref = (v: unknown) => { try { return navigationHref(line(v)); } catch { return ''; } };

/**
 * The part as stored: only its type's fields, empty ones and empty rows left out. `strict` (saving) refuses anything over a
 * limit, half-filled rows, bad addresses and undescribed photos with words naming the field; nothing is ever cut. Lenient
 * (reading) drops what it cannot use and keeps the rest.
 */
function clean(raw: Record<string, unknown>, type: PartType, strict: boolean): HomePart {
  const f = PART_FIELDS[type], out: HomePart = { type };
  const fail = (words: string) => { throw new Error(`${PART_INFO[type].label}: ${words}`); };
  const fit = (value: string, max: number, name: string) => { if (strict && value.length > max) fail(`${name} can be at most ${max} characters (now ${value.length}).`); return value; };
  const address = (value: unknown, name: string) => {
    const typed = line(value);
    if (!typed) return '';
    fit(typed, PART_TEXT.href, name);
    const href = safeHref(typed);
    if (!href && strict) fail(`${name} must be a page on this site, such as /news/, or a full address beginning https://.`);
    return href;
  };
  if (f.heading) { const v = fit(line(raw.heading), PART_TEXT.heading, 'The heading'); if (v) out.heading = v; }
  if (f.text) { const v = fit(type === 'quote' ? line(raw.text) : lines(raw.text), f.text, type === 'quote' ? 'The quote' : 'The text'); if (v) out.text = v; }
  if (f.by) { const v = fit(line(raw.by), PART_TEXT.by, 'Who said it'); if (v) out.by = v; }
  if (f.button) {
    const label = fit(line(raw.label), PART_TEXT.label, 'The button words'), href = address(raw.href, 'The button address');
    if (strict && !!label !== !!href) fail('give the button both its words and its address, or neither.');
    if (label) out.label = label;
    if (href) out.href = href;
  }
  if (f.links) {
    const rows: PartLink[] = [];
    list(raw.links).forEach((r, i) => {
      const label = fit(line(r.label), PART_TEXT.link, `The words of link ${i + 1}`), href = address(r.href, `The address of link ${i + 1}`);
      if (label && href) rows.push({ label, href });
      else if (strict && (label || href)) fail(`link ${i + 1} needs both its words and its address.`);
    });
    if (strict && rows.length > f.links) fail(`use at most ${f.links} links.`);
    if (rows.length) out.links = rows.slice(0, f.links);
  }
  if (f.questions) {
    const rows: PartQuestion[] = [];
    list(raw.questions).forEach((r, i) => {
      const q = fit(line(r.q), PART_TEXT.q, `Question ${i + 1}`), a = fit(lines(r.a), PART_TEXT.a, `Answer ${i + 1}`);
      if (q && a) rows.push({ q, a });
      else if (strict && (q || a)) fail(`question ${i + 1} needs both a question and an answer.`);
    });
    if (strict && rows.length > f.questions) fail(`use at most ${f.questions} questions.`);
    if (rows.length) out.questions = rows.slice(0, f.questions);
  }
  if (f.photos) {
    const rows: PartPhoto[] = [];
    list(raw.photos).forEach((r, i) => {
      const which = type === 'compare' ? (i ? 'the “After” photo' : 'the “Before” photo') : `photo ${i + 1}`;
      const sha = typeof r.sha === 'string' && SHA.test(r.sha) ? r.sha : '', alt = fit(line(r.alt), PART_TEXT.alt, `The description of ${which}`);
      if (!sha) {
        if (strict && alt) fail(`choose a photo for the description of ${which}, or clear it.`);
        if (type === 'compare') rows.push({ sha: '', alt: '' }); // an empty “Before” keeps its place, so “After” stays “After”
        return;
      }
      if (strict && !alt) fail(`describe ${which} for people who can’t see it.`);
      rows.push({ sha, alt });
    });
    while (rows.length && !rows.at(-1)!.sha) rows.pop();
    if (strict && rows.length > f.photos) fail(`use at most ${f.photos} photos.`);
    if (rows.length) out.photos = rows.slice(0, f.photos);
  }
  if (f.mapBy) { const v = line(raw.mapBy); if (v === 'group') out.mapBy = 'group'; else if (strict && v && v !== 'state') fail('choose how to group the stories.'); }
  if (f.poll) {
    const question = fit(line(raw.question), PART_TEXT.question, 'The question'), choices = answerLines(raw.choices), closes = line(raw.closes);
    choices.forEach((c, i) => fit(c, PART_TEXT.choice, `Answer ${i + 1}`));
    if (strict && choices.length > f.poll) fail(`use at most ${f.poll} answers.`);
    if (strict && (question || choices.length) && (!question || choices.length < 2)) fail('write the question and at least two answers, one on each line.');
    if (strict && new Set(choices).size !== choices.length) fail('every answer must be different.');
    if (strict && closes && !isDay(closes)) fail('the last day must be a real date.');
    if (question) out.question = question;
    if (choices.length) out.choices = choices.slice(0, f.poll);
    if (closes && isDay(closes)) out.closes = closes;
  }
  if (f.entries) {
    const rows: PartEntry[] = [];
    list(raw.entries).forEach((r, i) => {
      const when = fit(line(r.when), PART_TEXT.when, `The date of entry ${i + 1}`), title = fit(line(r.title), PART_TEXT.title, `The title of entry ${i + 1}`), text = fit(lines(r.text), PART_TEXT.entry, `The words of entry ${i + 1}`);
      if (when && title) rows.push({ when, title, text });
      else if (strict && (when || title || text)) fail(`entry ${i + 1} needs both a date and a title.`);
    });
    if (strict && rows.length > f.entries) fail(`use at most ${f.entries} entries.`);
    if (rows.length) out.entries = rows.slice(0, f.entries);
  }
  if (f.quiz) {
    const rows: PartQuiz[] = [];
    list(raw.quiz).forEach((r, i) => {
      const q = fit(line(r.q), PART_TEXT.q, `Question ${i + 1}`), answers = answerLines(r.answers), right = Number(r.right) || 0, note = fit(line(r.note), PART_TEXT.note, `The note of question ${i + 1}`);
      answers.forEach((a, n) => fit(a, PART_TEXT.answer, `Answer ${n + 1} of question ${i + 1}`));
      if (!q && !answers.length && !note) return;
      const good = !!q && answers.length >= 2 && answers.length <= 4 && Number.isInteger(right) && right >= 1 && right <= answers.length;
      if (good) rows.push({ q, answers, right, ...(note ? { note } : {}) });
      else if (strict) fail(`question ${i + 1} needs a question, two to four answers (one on each line) and the number of the right one.`);
    });
    if (strict && rows.length > f.quiz) fail(`use at most ${f.quiz} questions.`);
    if (rows.length) out.quiz = rows.slice(0, f.quiz);
  }
  if (f.people) {
    const ids = [...new Set((Array.isArray(raw.people) ? raw.people : []).map(Number).filter((n) => Number.isSafeInteger(n) && n > 0))];
    if (strict && ids.length > f.people) fail(`choose at most ${f.people} people (now ${ids.length}).`);
    if (ids.length) out.people = ids.slice(0, f.people);
  }
  return out;
}

export function normalizePart(value: unknown): HomePart {
  const raw = value as Record<string, unknown> | null;
  if (!raw || typeof raw !== 'object' || !isPartType(raw.type)) throw new Error('A page part could not be read.');
  return clean(raw, raw.type, true);
}
/** A stored part this version knows, or null (kept as it is in storage and never shown). */
export function readablePart(value: unknown): HomePart | null {
  const raw = value as Record<string, unknown> | null;
  return raw && typeof raw === 'object' && isPartType(raw.type) ? clean(raw, raw.type, false) : null;
}

const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
/** What tells the rows of each list apart, so a later release's extra field stays with the row it belongs to. */
const ROWS = { links: ['href', 'label'], photos: ['sha', 'alt'], questions: ['q', 'a'], entries: ['title', 'when', 'text'], quiz: ['q', 'answers', 'right', 'note'] } as const;
/**
 * `next` (checked by normalizePart) with whatever a later release stored in the same part that this one has no field for,
 * on the part and on its rows. No form here shows it, so no save may remove it.
 */
export function keepPartFields(stored: unknown, next: HomePart): HomePart {
  if (!record(stored) || stored.type !== next.type) return next;
  const f = PART_FIELDS[next.type];
  const mine = new Set(['type', ...(f.button ? ['label', 'href'] : []), ...(f.poll ? ['question', 'choices', 'closes'] : []), ...Object.keys(f)]);
  const extra = (from: Record<string, unknown>, known: (key: string) => boolean) => Object.fromEntries(Object.entries(from).filter(([k]) => !known(k)));
  const out: Record<string, unknown> = { ...next, ...extra(stored, (k) => mine.has(k)) };
  // A way of grouping this release does not know reads as “state” in the form; it stays until another is chosen.
  if (f.mapBy && !next.mapBy && typeof stored.mapBy === 'string' && !(MAP_BY as readonly string[]).includes(stored.mapBy)) out.mapBy = stored.mapBy;
  for (const [name, fields] of Object.entries(ROWS)) {
    const id = fields[0];
    const rows = out[name], before = stored[name];
    if (!mine.has(name) || !Array.isArray(rows) || !Array.isArray(before)) continue;
    const left = before.filter(record);
    out[name] = rows.map((row: Record<string, unknown>) => {
      const at = left.findIndex((r) => r[id] === row[id]);
      if (at < 0) return row;
      const [was] = left.splice(at, 1);
      return { ...row, ...extra(was, (k) => (fields as readonly string[]).includes(k)) };
    });
  }
  return out as unknown as HomePart;
}

/** The fields of the part in row `i` of the layout form, exactly as typed (empty rows included). */
export function readPartForm(form: FormData, i: number): HomePart {
  const get = (name: string) => { const v = form.get(`p.${i}.${name}`); return typeof v === 'string' ? v.replace(/\r\n?/g, '\n') : ''; };
  const type = get('type');
  if (!isPartType(type)) return { type: type as PartType };
  const f = PART_FIELDS[type], out: HomePart = { type };
  if (f.heading) out.heading = get('heading');
  if (f.text) out.text = get('text');
  if (f.by) out.by = get('by');
  if (f.button) { out.label = get('label'); out.href = get('href'); }
  const rows = <T>(first: string, make: (j: number) => T): T[] => { const all: T[] = []; for (let j = 0; j < 20 && form.has(`p.${i}.${first}.${j}`); j++) all.push(make(j)); return all; };
  if (f.links) out.links = rows('link', (j) => ({ label: get(`link.${j}`), href: get(`url.${j}`) }));
  if (f.questions) out.questions = rows('q', (j) => ({ q: get(`q.${j}`), a: get(`a.${j}`) }));
  if (f.photos) out.photos = rows('sha', (j) => ({ sha: get(`sha.${j}`), alt: get(`alt.${j}`) }));
  if (f.mapBy) out.mapBy = get('mapBy') as HomePart['mapBy'];
  if (f.poll) { out.question = get('question'); out.choices = get('choices').split('\n'); out.closes = get('closes'); }
  if (f.entries) out.entries = rows('when', (j) => ({ when: get(`when.${j}`), title: get(`title.${j}`), text: get(`words.${j}`) }));
  if (f.quiz) out.quiz = rows('qq', (j) => ({ q: get(`qq.${j}`), answers: get(`qa.${j}`).split('\n'), right: Number(get(`qr.${j}`)), note: get(`qn.${j}`) }));
  if (f.people) out.people = form.getAll(`p.${i}.people`).map(Number).filter((n) => Number.isSafeInteger(n) && n > 0);
  return out;
}

/** A short name for a part's row, so two of a kind can be told apart. */
export function partName(part: HomePart): string {
  const words = (part.heading || part.question || part.text || '').replace(/\s+/g, ' ').trim();
  const label = PART_INFO[part.type]?.label ?? 'Page part';
  return words ? `${label}: ${words.length > 30 ? `${words.slice(0, 30).trimEnd()}…` : words}` : label;
}
