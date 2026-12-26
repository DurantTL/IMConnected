// Family notices (issue #270): the kinds, what each asks for, and the checks on what is typed. Pure: no database, so the
// public form, the dashboard and the tests share one set of rules. Everything is plain text, escaped where it is shown.

export const KINDS = ['obituary', 'wedding', 'anniversary', 'birthday', 'member', 'birth'] as const;
export type Kind = (typeof KINDS)[number];
export const isKind = (v: unknown): v is Kind => typeof v === 'string' && (KINDS as readonly string[]).includes(v);

export interface KindInfo {
  one: string;
  many: string;
  /** The address under /family-notices/. */
  slug: string;
  names: { label: string; hint: string };
  years?: { label: string; minimum: 'minAnniversary' | 'minBirthday' };
  born?: string;
  date?: { label: string; required: boolean; ahead: boolean };
  place?: string;
  text: { label: string; required: boolean; hint: string };
}

export const KIND_INFO: Readonly<Record<Kind, KindInfo>> = {
  obituary: {
    one: 'Obituary', many: 'Obituaries', slug: 'obituaries',
    names: { label: 'Name of the person who has died', hint: '' },
    born: 'Born (optional)', date: { label: 'Died', required: true, ahead: false }, place: 'Where they lived (optional)',
    text: { label: 'About their life', required: true, hint: 'Family, faith, service and any memorial details.' },
  },
  wedding: {
    one: 'Wedding', many: 'Weddings', slug: 'weddings',
    names: { label: 'Names of the couple', hint: '' },
    date: { label: 'Wedding date', required: true, ahead: true }, place: 'Where (optional)',
    text: { label: 'A few words (optional)', required: false, hint: '' },
  },
  anniversary: {
    one: 'Anniversary', many: 'Anniversaries', slug: 'anniversaries',
    names: { label: 'Names of the couple', hint: '' },
    years: { label: 'Years married', minimum: 'minAnniversary' },
    text: { label: 'A few words (optional)', required: false, hint: '' },
  },
  birthday: {
    one: 'Birthday', many: 'Birthdays', slug: 'birthdays',
    names: { label: 'Name', hint: '' },
    years: { label: 'Age they are turning', minimum: 'minBirthday' },
    text: { label: 'A few words (optional)', required: false, hint: 'Please don’t write their date of birth.' },
  },
  member: {
    one: 'New member', many: 'New members', slug: 'new-members',
    names: { label: 'Name or names', hint: '' },
    date: { label: 'Date they joined or were baptized', required: true, ahead: false }, place: 'Where (optional)',
    text: { label: 'A few words (optional)', required: false, hint: '' },
  },
  birth: {
    one: 'Birth', many: 'Births', slug: 'births',
    names: { label: 'The baby’s name and the parents’ names', hint: '' },
    text: { label: 'The news', required: true, hint: 'For example who the parents are and where they worship. Please don’t write the date of birth.' },
  },
};
export const kindBySlug = (slug: string): Kind | undefined => KINDS.find((k) => KIND_INFO[k].slug === slug);

export const LIMITS = { names: 120, text: 2000, place: 120, church: 160, photoAlt: 300, sender: 120, email: 200, phone: 40, relation: 80, years: 150 } as const;
/**
 * How long things are kept, in days: said on the settings screen, and used by the daily removal. Contacts from the first
 * decision, a declined or taken-down notice from that decision, an undecided one from its last change.
 */
export const KEEP = { contacts: 180, declined: 30, undecided: 180 } as const;
export const PER_PAGE = 20;

export const CONSENT = 'I have the family’s permission to share this.';
export const CONSENT_GUARDIAN = 'I am a parent or guardian, or have their permission.';

export interface Settings {
  /** Kinds families are not offered. Notices already approved stay. */
  off: Kind[];
  /** 0 = no minimum. */
  minAnniversary: number;
  minBirthday: number;
  /** Let search engines list the public pages. */
  index: boolean;
}
export const DEFAULT_SETTINGS: Settings = { off: [], minAnniversary: 50, minBirthday: 90, index: false };

const whole = (v: unknown, max: number): number | null => (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= max ? v : null);
export function readSettings(raw: string | null | undefined): Settings {
  let v: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(raw || '{}') as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) v = parsed as Record<string, unknown>;
  } catch { /* the defaults */ }
  return {
    off: Array.isArray(v.off) ? KINDS.filter((k) => (v.off as unknown[]).includes(k)) : [],
    minAnniversary: whole(v.minAnniversary, LIMITS.years) ?? DEFAULT_SETTINGS.minAnniversary,
    minBirthday: whole(v.minBirthday, LIMITS.years) ?? DEFAULT_SETTINGS.minBirthday,
    index: v.index === true,
  };
}
export const offeredKinds = (s: Settings): Kind[] => KINDS.filter((k) => !s.off.includes(k));

/** What a person typed about the notice. Strings as typed (the form shows them again), checked by checkNotice(). */
export interface Fields { kind: Kind; names: string; years: string; born: string; date: string; place: string; text: string; group: string; church: string; photoAlt: string }
export interface Sender { name: string; email: string; phone: string; relation: string }
export interface Clean { kind: Kind; names: string; years: number | null; born: string; date: string; place: string; text: string; group: string; church: string; photoAlt: string }

const CONTROLS = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;
// Zero-width and direction marks nobody can see. U+200C and U+200D stay: real names and emoji need them.
const UNSEEN = /[\u061c\u180e\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;
/** At least one letter that shows: the Hangul fillers are letters by name only. */
const hasLetter = (v: string): boolean => /[^\P{L}\u115f\u1160\u3164\uffa0]/u.test(v);
export const oneLine = (v: unknown): string => String(v ?? '').replace(UNSEEN, '').replace(CONTROLS, ' ').replace(/[\s\u2028\u2029]+/g, ' ').trim();
export const manyLines = (v: unknown): string => String(v ?? '').replace(/\r\n?|\u2028|\u2029/g, '\n').replace(UNSEEN, '').replace(CONTROLS, ' ').replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim();

/** A real day written YYYY-MM-DD. */
export function realDay(v: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const t = Date.parse(`${v}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === v;
}

export const EMPTY_FIELDS: Omit<Fields, 'kind'> = { names: '', years: '', born: '', date: '', place: '', text: '', group: '', church: '', photoAlt: '' };
export function readFields(form: FormData, kind: Kind): Fields {
  const s = (k: string) => { const v = form.get(k); return typeof v === 'string' ? v.slice(0, 5000) : ''; };
  return { kind, names: s('names'), years: s('years'), born: s('born'), date: s('date'), place: s('place'), text: s('text'), group: s('group'), church: s('church'), photoAlt: s('photoAlt') };
}
export function readSender(form: FormData): Sender {
  const s = (k: string) => { const v = form.get(k); return typeof v === 'string' ? oneLine(v.slice(0, 1000)) : ''; };
  return { name: s('senderName'), email: s('senderEmail'), phone: s('senderPhone'), relation: s('senderRelation') };
}

/** A problem and the form field it is about ('' = the whole form). `note`: something to do there, but nothing is wrong. */
export interface FieldError { field: string; text: string; note?: true }
/** A form shown again can't keep a chosen file. */
export const PHOTO_AGAIN: FieldError = { field: 'photo', text: 'Please choose the photo again. A browser can’t keep it.', note: true };
export type Checked<T> = { ok: true; value: T } | { ok: false; errors: FieldError[] };

const long = (what: string, max: number) => `${what} is too long. Please keep it to ${max.toLocaleString('en-US')} characters or fewer.`;
const EARLIEST = '1850-01-01';

/** `today` is the organization's day. Fields a kind does not use are dropped. */
export function checkNotice(f: Fields, today: string): Checked<Clean> {
  const info = KIND_INFO[f.kind], errors: FieldError[] = [];
  const say = (field: string, text: string) => { errors.push({ field, text }); };
  const names = oneLine(f.names), text = manyLines(f.text), place = info.place ? oneLine(f.place) : '', church = oneLine(f.church), photoAlt = oneLine(f.photoAlt);
  if (!names) say('names', `Please fill in “${info.names.label}”.`);
  else if (!hasLetter(names)) say('names', `“${info.names.label}” needs at least one letter.`);
  if (info.text.required && !text) say('text', `Please fill in “${info.text.label}”.`);
  if (names.length > LIMITS.names) say('names', long('The names', LIMITS.names));
  if (text.length > LIMITS.text) say('text', long('The text', LIMITS.text));
  if (place.length > LIMITS.place) say('place', long('The place', LIMITS.place));
  if (church.length > LIMITS.church) say('church', long('The church name', LIMITS.church));
  if (photoAlt.length > LIMITS.photoAlt) say('photoAlt', long('The photo description', LIMITS.photoAlt));

  let years: number | null = null;
  if (info.years) {
    const raw = f.years.trim();
    if (!/^\d{1,3}$/.test(raw) || Number(raw) < 1 || Number(raw) > LIMITS.years) say('years', `Please give “${info.years.label}” as a number from 1 to ${LIMITS.years}.`);
    else years = Number(raw);
  }
  const day = (field: string, value: string, label: string, required: boolean, ahead: boolean): string => {
    const v = value.trim();
    if (!v) { if (required) say(field, `Please give the date: ${label}.`); return ''; }
    const latest = ahead ? `${Number(today.slice(0, 4)) + 1}${today.slice(4)}` : today;
    if (!realDay(v)) say(field, `“${label}” needs a real date.`);
    else if (v < EARLIEST) say(field, `Please check the year of “${label}”.`);
    else if (v > latest) say(field, ahead ? `“${label}” can be at most a year from now.` : `“${label}” can’t be in the future.`);
    return v;
  };
  const born = info.born ? day('born', f.born, 'Born', false, false) : '';
  const date = info.date ? day('date', f.date, info.date.label, info.date.required, info.date.ahead) : '';
  if (born && date && realDay(born) && realDay(date) && born > date) say('born', 'The date of birth is after the date of death. Please check both.');
  return errors.length ? { ok: false, errors } : { ok: true, value: { kind: f.kind, names, years, born, date, place, text, group: f.group, church, photoAlt } };
}

export function checkSender(s: Sender): Checked<Sender> {
  const errors: FieldError[] = [];
  const say = (field: string, text: string) => { errors.push({ field, text }); };
  if (!s.name) say('senderName', 'Please fill in “Your name”.');
  else if (!hasLetter(s.name)) say('senderName', '“Your name” needs at least one letter.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s.email)) say('senderEmail', 'Please enter a valid email address.');
  if (s.name.length > LIMITS.sender) say('senderName', long('Your name', LIMITS.sender));
  if (s.email.length > LIMITS.email) say('senderEmail', long('The email address', LIMITS.email));
  if (s.phone.length > LIMITS.phone) say('senderPhone', long('The phone number', LIMITS.phone));
  if (s.relation.length > LIMITS.relation) say('senderRelation', long('How you know them', LIMITS.relation));
  return errors.length ? { ok: false, errors } : { ok: true, value: s };
}

/** A birth, a child's birthday, or anything the sender says is about someone under 18. */
export const needsGuardian = (kind: Kind, years: number | null, minor: boolean): boolean => minor || kind === 'birth' || (kind === 'birthday' && years !== null && years < 18);

/** The message when the years are below the minimum set for this kind, else ''. */
export function belowMinimum(kind: Kind, years: number | null, s: Settings): string {
  const info = KIND_INFO[kind];
  const min = info.years ? s[info.years.minimum] : 0;
  if (!info.years || !min || years === null || years >= min) return '';
  return kind === 'anniversary'
    ? `How lovely. We share anniversaries from ${min} years of marriage, so this one can’t be sent yet.`
    : `Happy birthday to them. We share birthdays from age ${min}, so this one can’t be sent yet.`;
}

/** "Born 3 May 1940 · Died …" and the like: the facts under the names, in words. `day` writes a date. */
export function factLines(n: { kind: Kind; years: number | null; born: string; date: string; place: string }, day: (d: string) => string): string[] {
  const out: string[] = [];
  if (n.kind === 'obituary') out.push([n.born && `Born ${day(n.born)}`, n.date && `Died ${day(n.date)}`].filter(Boolean).join(' · '));
  else if (n.kind === 'wedding' && n.date) out.push(`Married ${day(n.date)}`);
  else if (n.kind === 'member' && n.date) out.push(`Joined ${day(n.date)}`);
  else if (n.kind === 'anniversary' && n.years) out.push(`${n.years} ${n.years === 1 ? 'year' : 'years'} married`);
  else if (n.kind === 'birthday' && n.years) out.push(`Turning ${n.years}`);
  if (n.place) out.push(n.place);
  return out.filter(Boolean);
}
