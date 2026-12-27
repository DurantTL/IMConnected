// Social posts (issue #277): the networks and their limits, the sets, the color sets and the starting words. Pure and
// import-free, so the server, the browser and the tests share it. The site posts nothing: these only help a person.

export const NETWORKS = [
  { key: 'fb', label: 'Facebook', limit: 63206, hint: 'Paste the words, then add the pictures.' },
  { key: 'ig', label: 'Instagram', limit: 2200, hint: 'Easiest on a phone. Add the pictures in order, then paste the words.' },
  { key: 'th', label: 'Threads', limit: 500, hint: 'The words are filled in. Add the pictures.' },
  { key: 'x', label: 'X', limit: 280, hint: 'The words are filled in. Add up to four pictures.' },
  { key: 'li', label: 'LinkedIn', limit: 3000, hint: 'Paste the words, then add the pictures.' },
] as const;
export type NetKey = (typeof NETWORKS)[number]['key'];
export const NET_KEYS = NETWORKS.map((n) => n.key) as NetKey[];
export const isNet = (v: unknown): v is NetKey => typeof v === 'string' && (NET_KEYS as string[]).includes(v);
export const network = (key: NetKey) => NETWORKS.find((n) => n.key === key)!;

/** The most one box of words is kept at; a network's own limit is only a warning. */
export const WORDS_MAX = 63206;

/** Code points that X counts once; everything else counts twice (X's own counting rules; docs/SOCIAL.md). */
const single = (c: number) => c <= 4351 || (c >= 8192 && c <= 8205) || (c >= 8208 && c <= 8223) || (c >= 8242 && c <= 8247);
const PICTO = /\p{Emoji_Presentation}|\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3/u;
type Grapheme = { segment: string };
const graphemes = (text: string): Iterable<Grapheme> => {
  const S = (Intl as unknown as { Segmenter?: new (l?: string, o?: object) => { segment(t: string): Iterable<Grapheme> } }).Segmenter;
  return S ? new S(undefined, { granularity: 'grapheme' }).segment(text) : [...text].map((segment) => ({ segment }));
};
/** At most `max` UTF-16 units, never ending inside an emoji or an accented letter. */
export function cutWhole(text: string, max: number): string {
  if (text.length <= max) return text;
  let out = '';
  for (const { segment } of graphemes(text.slice(0, max + 40))) { if (out.length + segment.length > max) break; out += segment; }
  return out;
}

// ---------- links, as X finds them ----------
/** The endings X links without "https://" in front. X knows them all; these are the ones people here write. */
const ENDINGS = 'com|org|net|edu|gov|mil|int|info|biz|name|pro|io|co|us|ca|mx|uk|au|nz|de|fr|es|it|nl|be|ch|at|ie|br|ar|cl|pe|in|ph|jp|kr|cn|za|ke|ng|rw|eu|tv|me|ly|gl|fm|am|to|cc|ai|app|dev|page|site|online|website|blog|news|media|press|live|video|photo|photos|events|community|church|faith|bible|school|academy|college|university|education|foundation|charity|ngo|ong|camp|life|family|world|today|link|store|shop|studio|design|email|group|team|center|global|health|care';
const LETTER = 'a-z0-9\u00c0-\u00d6\u00d8-\u00f6\u00f8-\u024f';
// A part of a host name has at most 63 letters: with that limit a long run of words is read once, not once for each word.
const FOUND = new RegExp(`(^|[^A-Za-z0-9@\uff20$#\uff03])((https?://)?((?:[${LETTER}](?:[${LETTER}_-]{0,61}[${LETTER}])?\\.)*[${LETTER}-]+)(?::[0-9]+)?(/[${LETTER}\u0400-\u04ff!*';:=+,.$/%#\\[\\]\u2013_~@|&()-]*)?(\\?[a-z0-9!?*'();:&=+$/%#\\[\\]_.,~|@-]*[a-z0-9_&=#/-])?)`, 'gi');
/** A path without the punctuation after it: "/a." is "/a", and a closing bracket stays only when it was opened inside. */
function pathEnd(path: string): string {
  // Counted once and kept up to date while letters are taken off, so a path of brackets costs no more than any other.
  let end = path.length, open = 0;
  for (const ch of path) open += ch === '(' ? 1 : ch === ')' ? -1 : 0;
  while (end > 1) {
    const last = path[end - 1];
    if (last === ')' ? open === 0 : /[^!*';:,.$%[\]\u2013~@|&(]/.test(last)) break;
    open -= last === '(' ? 1 : last === ')' ? -1 : 0;
    end--;
  }
  return path.slice(0, end);
}
/** The text without its links, and how many there were. `own` is this site's host, which is a link whatever its ending. */
function takeLinks(text: string, own: string): { rest: string; links: number } {
  let links = 0;
  const ending = new RegExp(`\\.(?:${ENDINGS})$`, 'i');
  const rest = text.replace(FOUND, (all: string, before: string, found: string, protocol: string | undefined, host: string, path = '', query = '') => {
    const mine = !!own && host.toLowerCase() === own.replace(/:\d+$/, '').toLowerCase();
    if (!mine && !(protocol ? /\.[a-z][a-z-]+$/i.test(host) : ending.test(host) && !/[-_./]$/.test(before))) return all;
    links++;
    if (query) return before;
    return before + path.slice(path ? pathEnd(path).length : 0);
  });
  return { rest, links };
}

/** How many letters a network counts. X: any link is 23, emoji 2. Threads: emoji as their UTF-8 bytes. Others: code points. */
export function countLetters(net: NetKey, text: string, own = ''): number {
  let n = 0, rest = text.replace(/\r\n?/g, '\n').normalize('NFC');
  if (net === 'x') { const taken = takeLinks(rest, own); n = taken.links * 23; rest = taken.rest; }
  if (net !== 'x' && net !== 'th') return n + [...rest].length;
  for (const { segment } of graphemes(rest)) {
    // A sign on its own that is only sometimes a picture (©, ™) counts as the letter it is on X.
    if (PICTO.test(segment) && (net === 'th' || [...segment].length > 1 || /\p{Emoji_Presentation}/u.test(segment))) n += net === 'x' ? 2 : new TextEncoder().encode(segment).length;
    else for (const ch of segment) n += net === 'x' && !single(ch.codePointAt(0)!) ? 2 : 1;
  }
  return n;
}

/** What else a network would refuse, in words; '' when nothing. Instagram takes 30 hashtags and 20 @ names in a caption. */
export function otherLimits(net: NetKey, text: string): string {
  if (net !== 'ig') return '';
  const tags = (text.match(/(?:^|[^\p{L}\p{N}_&])#(?=[\p{L}\p{N}_]*[\p{L}_])/gu) ?? []).length, names = (text.match(/(?:^|[^\p{L}\p{N}_.])@(?=[a-z0-9_])/giu) ?? []).length;
  return [tags > 30 ? `Instagram allows 30 hashtags; there are ${tags}.` : '', names > 20 ? `Instagram allows 20 @ names; there are ${names}.` : ''].filter(Boolean).join(' ');
}

/** The network's public page that opens with the words or link filled in, or its front page where there is none. */
export function openUrl(net: NetKey, words: string, link: string): string {
  // A half emoji (from an old cut, or pasted) would make encodeURIComponent throw, and nothing would open.
  const e = (v: string) => encodeURIComponent(v.replace(/[\ud800-\udbff][\udc00-\udfff]|[\ud800-\udfff]/g, (found) => (found.length === 2 ? found : '')));
  if (net === 'fb') return link ? `https://www.facebook.com/sharer/sharer.php?u=${e(link)}` : 'https://www.facebook.com/';
  if (net === 'ig') return 'https://www.instagram.com/';
  if (net === 'th') return `https://www.threads.com/intent/post?text=${e(cutWhole(words, 2000))}`;
  if (net === 'x') return `https://x.com/intent/tweet?text=${e(cutWhole(words, 2000))}`;
  return link ? `https://www.linkedin.com/sharing/share-offsite/?url=${e(link)}` : 'https://www.linkedin.com/feed/';
}

/** A file name from a title: "Año nuevo" is "ano-nuevo". */
export const fileSlug = (title: string): string => title.normalize('NFKD').replace(/\p{M}+/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 50).replace(/^-|-$/g, '') || 'post';

/** A link a person pastes under "I posted it": https only, no user name or password. '' = none; null = refused. */
export function postLink(value: unknown): string | null {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) return '';
  if (text.length > 500 || /[\s<>"\u0000-\u001f\u007f]/.test(text)) return null;
  try {
    const url = new URL(text);
    return url.protocol === 'https:' && !url.username && !url.password && url.hostname.includes('.') ? url.href : null;
  } catch {
    return null;
  }
}

// ---------- starting words ----------
export const TONES = [{ key: 'short', label: 'Headline first' }, { key: 'invite', label: 'Invitation' }, { key: 'ask', label: 'Question' }] as const;
export type ToneKey = (typeof TONES)[number]['key'];

export interface WordsFrom { title: string; summary: string; link: string; day: string; place: string; tags: string[]; /** The story's language code. */ lang?: string }

const tag = (v: string): string => v.normalize('NFC').split(/[^\p{L}\p{N}]+/u).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join('');

/** The few fixed phrases, in the story's language where the site has them; any other language gets English. */
const PHRASES = {
  en: { full: 'Read the full story at', all: 'Read it all at', story: 'In this story', issue: 'Inside this issue', site: 'Read it on our site', inbox: 'Get it in your inbox', save: 'Save the date', untitled: 'Untitled story', bio: 'Read it at the link in our bio.', invite: 'You’re invited: ', minute: 'Take a minute with this one: ', ask: 'What stands out to you?' },
  es: { full: 'Lee la historia completa en', all: 'Léelo todo en', story: 'En esta historia', issue: 'En esta edición', site: 'Léelo en nuestro sitio', inbox: 'Recíbelo en tu correo', save: 'Reserva la fecha', untitled: 'Historia sin título', bio: 'Léelo en el enlace de nuestro perfil.', invite: 'Te invitamos: ', minute: 'Dedica un minuto a esta historia: ', ask: '¿Qué es lo que más te llama la atención?' },
  fr: { full: 'Lire l’article complet sur', all: 'Tout lire sur', story: 'Dans cet article', issue: 'Dans ce numéro', site: 'À lire sur notre site', inbox: 'Recevez-le par e-mail', save: 'Réservez la date', untitled: 'Article sans titre', bio: 'À lire en suivant le lien dans notre bio.', invite: 'Vous êtes invités : ', minute: 'Prenez une minute pour lire ceci : ', ask: 'Qu’est-ce qui vous touche le plus ?' },
} as const;
export type Phrase = keyof (typeof PHRASES)['en'];
export const phrase = (lang: string, key: Phrase): string => (Object.hasOwn(PHRASES, lang) ? PHRASES[lang as 'en'] : PHRASES.en)[key];
/** "Saturday, May 2", in the same language as the phrases; '' when it is not a day. */
export function eventDay(date: string, lang: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T12:00:00Z`))) return '';
  const words = new Intl.DateTimeFormat(Object.hasOwn(PHRASES, lang) && lang !== 'en' ? lang : 'en-US', { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric' }).format(new Date(`${date}T12:00:00Z`));
  return words[0].toUpperCase() + words.slice(1);
}

/** Only the story's own title, summary, date, place and link: nothing is made up. */
export function startWords(net: NetKey, tone: ToneKey, from: WordsFrom, own = ''): string {
  const say = (key: Phrase) => phrase(from.lang ?? '', key);
  const when = [from.day, from.place].filter(Boolean).join(' · ');
  const link = net === 'ig' ? (from.link ? say('bio') : '') : from.link;
  const lines = tone === 'invite' ? [`${say(from.day ? 'invite' : 'minute')}${from.title}`, from.summary, when, link]
    : tone === 'ask' ? [from.summary || from.title, say('ask'), link]
      : [from.title, from.summary, when, link];
  const tags = net === 'fb' || net === 'ig' ? [...new Set(from.tags.map(tag).filter(Boolean))].map((t) => `#${t}`).join(' ') : '';
  const text = [...lines, tags].filter(Boolean).join('\n\n');
  // The short networks keep the link: the words before it are cut at a word instead.
  if (countLetters(net, text, own) <= network(net).limit) return text;
  const tail = link ? `\n\n${link}` : '';
  let head = cutWhole([from.title, from.summary].filter(Boolean).join('\n\n'), network(net).limit + 200).trim();
  while (head && countLetters(net, `${head}…${tail}`, own) > network(net).limit) head = head.replace(/\s*\S+$/, '') || cutWhole(head, head.length - 10);
  return head ? `${head}…${tail}` : link;
}

// ---------- sets, sizes and colors ----------
export const SOCIAL_SETS = [
  { key: 'news', label: 'News carousel', hint: 'Cover, summary, photos and a closing picture, with a matching Story' },
  { key: 'phone', label: 'Newsletter on a phone', hint: 'On a phone screen, and it scrolls in the video' },
  { key: 'event', label: 'Event invitation', hint: 'Date and place, big enough to read on a phone' },
  { key: 'quote', label: 'Quote and photo', hint: 'One strong sentence, then the story itself' },
] as const;
export type SetKey = (typeof SOCIAL_SETS)[number]['key'];
export const isSet = (v: unknown): v is SetKey => SOCIAL_SETS.some((s) => s.key === v);

export const SOCIAL_SIZES = [{ key: 'phone', label: 'Post' }, { key: 'tall', label: 'Story' }, { key: 'square', label: 'Square' }] as const;
export type SocialSize = (typeof SOCIAL_SIZES)[number]['key'];
export const isSize = (v: unknown): v is SocialSize => SOCIAL_SIZES.some((s) => s.key === v);

/** Each: a dark main, a light tint, a bright accent (dark words on it), a dark ink and an off-white paper. Design data. */
export const COLOR_SETS = {
  navy: { label: 'Navy and coral', colors: ['#0b3954', '#f2c9b8', '#ff6b4a', '#22303a', '#f7f3ea'] },
  forest: { label: 'Forest and gold', colors: ['#1f4d3a', '#d9e7c8', '#e8a30c', '#1d2b22', '#fbf8ef'] },
  plum: { label: 'Plum and orange', colors: ['#46214f', '#e9d3ee', '#f5914f', '#241a29', '#faf6fb'] },
  brick: { label: 'Brick and sand', colors: ['#7a2d1c', '#f6d9c4', '#e9b44c', '#2b1c18', '#fbf5ee'] },
  teal: { label: 'Teal and sun', colors: ['#0e5a63', '#cfe8e6', '#f2b84b', '#14292c', '#f4faf9'] },
  slate: { label: 'Slate and rose', colors: ['#26323b', '#dbe2e7', '#f08a7a', '#161d22', '#f6f7f8'] },
} as const;
export type ColorKey = keyof typeof COLOR_SETS;
export const isColors = (v: unknown): v is ColorKey => typeof v === 'string' && Object.hasOwn(COLOR_SETS, v);
