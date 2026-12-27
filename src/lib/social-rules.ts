// Social posts (issue #277): the networks and their limits, the sets, the colour sets and the starting words. Pure and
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

const LINK = /https?:\/\/[^\s<>"]+/g;
/** Code points that X counts once; everything else counts twice (X's own counting rules; docs/SOCIAL.md). */
const single = (c: number) => c <= 4351 || (c >= 8192 && c <= 8205) || (c >= 8208 && c <= 8223) || (c >= 8242 && c <= 8247);
const PICTO = /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3/u;
type Grapheme = { segment: string };
const graphemes = (text: string): Iterable<Grapheme> => {
  const S = (Intl as unknown as { Segmenter?: new (l?: string, o?: object) => { segment(t: string): Iterable<Grapheme> } }).Segmenter;
  return S ? new S(undefined, { granularity: 'grapheme' }).segment(text) : [...text].map((segment) => ({ segment }));
};

/** How many letters a network counts. X: any link is 23, emoji 2. Threads: emoji as their UTF-8 bytes. Others: code points. */
export function countLetters(net: NetKey, text: string): number {
  let n = 0, rest = text.replace(/\r\n?/g, '\n').normalize('NFC');
  if (net === 'x') rest = rest.replace(LINK, () => { n += 23; return ''; });
  if (net !== 'x' && net !== 'th') return n + [...rest].length;
  for (const { segment } of graphemes(rest)) {
    if (PICTO.test(segment)) n += net === 'x' ? 2 : new TextEncoder().encode(segment).length;
    else for (const ch of segment) n += net === 'x' && !single(ch.codePointAt(0)!) ? 2 : 1;
  }
  return n;
}

/** The network's public page that opens with the words or link filled in, or its front page where there is none. */
export function openUrl(net: NetKey, words: string, link: string): string {
  const e = encodeURIComponent;
  if (net === 'fb') return link ? `https://www.facebook.com/sharer/sharer.php?u=${e(link)}` : 'https://www.facebook.com/';
  if (net === 'ig') return 'https://www.instagram.com/';
  if (net === 'th') return `https://www.threads.net/intent/post?text=${e(words.slice(0, 2000))}`;
  if (net === 'x') return `https://x.com/intent/post?text=${e(words.slice(0, 2000))}`;
  return link ? `https://www.linkedin.com/sharing/share-offsite/?url=${e(link)}` : 'https://www.linkedin.com/feed/';
}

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

export interface WordsFrom { title: string; summary: string; link: string; day: string; place: string; tags: string[] }

const tag = (v: string): string => v.normalize('NFC').split(/[^\p{L}\p{N}]+/u).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join('');

/** Only the story's own title, summary, date, place and link: nothing is made up. */
export function startWords(net: NetKey, tone: ToneKey, from: WordsFrom): string {
  const when = [from.day, from.place].filter(Boolean).join(' · ');
  const link = net === 'ig' ? (from.link ? 'Read it at the link in our bio.' : '') : from.link;
  const lines = tone === 'invite' ? [`${from.day ? 'You’re invited: ' : 'Take a minute with this one: '}${from.title}`, from.summary, when, link]
    : tone === 'ask' ? [from.summary || from.title, 'What stands out to you?', link]
      : [from.title, from.summary, when, link];
  const tags = net === 'fb' || net === 'ig' ? [...new Set(from.tags.map(tag).filter(Boolean))].map((t) => `#${t}`).join(' ') : '';
  const text = [...lines, tags].filter(Boolean).join('\n\n');
  // The short networks keep the link: the words before it are cut at a word instead.
  if (countLetters(net, text) <= network(net).limit) return text;
  const tail = link ? `\n\n${link}` : '';
  let head = [from.title, from.summary].filter(Boolean).join('\n\n');
  while (head && countLetters(net, `${head}…${tail}`) > network(net).limit) head = head.replace(/\s*\S+$/, '') || head.slice(0, -10);
  return head ? `${head}…${tail}` : link;
}

// ---------- sets, sizes and colours ----------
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
