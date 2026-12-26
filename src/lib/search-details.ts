// A story's search and sharing details (issue #264): the limits, what an empty field means and the advice list. Used by
// the server and, so the editor's preview updates as someone types, by the browser. Advice never blocks anything.
import { moduleWords } from './module-words';

export const SEARCH_DETAIL_LIMITS = { title: 120, description: 320, focus: 200 };
export interface SearchDetails { searchTitle: string; searchDescription: string; focusWords: string }

export interface CheckInput extends SearchDetails {
  title: string;
  dek: string;
  /** The description used when there is neither a search summary nor a summary (the organization's). */
  fallback: string;
  body: string;
  /** The stored module list, or anything else for a story without modules. */
  blocks: unknown;
  /** The first photo's description; null when there is no photo. */
  photoAlt: string | null;
  /** An announcement or event has a link button of its own. */
  linkButton?: boolean;
}
export interface Check { key: string; ok: boolean; text: string }

export const searchTitleOf = (d: { searchTitle: string; title: string }) => d.searchTitle.trim() || d.title.trim();
export const searchDescriptionOf = (d: { searchDescription: string; dek: string; fallback: string }) => d.searchDescription.trim() || d.dek.trim() || d.fallback;
/** What a results page is likely to show of a long line. An estimate: the search service decides. */
export const clipText = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 5).trimEnd()} …` : text);

const wordList = (text: string): string[] => text.toLocaleLowerCase('en').match(/[\p{L}\p{N}’']+/gu) ?? [];
/** Every focus word appears, whole, or as the start of a longer word when it has more than three letters. */
function has(text: string, focus: string[]): boolean {
  const words = wordList(text);
  return focus.length > 0 && focus.every((q) => words.some((v) => v === q || (q.length > 3 && v.startsWith(q))));
}

const plain = (text: string) => text.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\{\{[^}]*\}\}/g, ' ').replace(/&lt;/g, '<');

const firstParagraph = (text: string) => text.split(/\n\s*\n/).map((p) => p.trim()).find((p) => p && !/^(#|>|[-*+] |\d+\. |\{\{)/.test(p)) ?? '';

function storyText(body: string, blocks: unknown): { all: string; first: string; links: boolean } {
  const list = Array.isArray(blocks) ? (blocks as Record<string, unknown>[]) : [];
  const linked = (text: string) => /\]\(\s*(https?:|\/|mailto:)|\bhttps?:\/\//i.test(text);
  if (!list.length) {
    return { all: plain(body), first: plain(firstParagraph(body)), links: linked(body) };
  }
  const walk = (items: Record<string, unknown>[]): Record<string, unknown>[] =>
    items.flatMap((b) => [b, ...(b.type === 'section' && Array.isArray(b.content) ? (b.content as Record<string, unknown>[][]).flatMap((c) => walk(c)) : [])]);
  const flat = walk(list);
  const first = flat.filter((b) => b.type === 'text').map((b) => firstParagraph(String(b.text ?? ''))).find(Boolean) ?? '';
  return {
    all: plain(moduleWords(list).join('\n\n')),
    first: plain(first),
    links: flat.some((b) => (b.type === 'button' && !!b.url) || linked(String(b.text ?? '')) || (Array.isArray(b.items) && linked(JSON.stringify(b.items)))),
  };
}

export function searchChecks(d: CheckInput): Check[] {
  const focus = wordList(d.focusWords);
  const title = searchTitleOf(d);
  const description = d.searchDescription.trim() || d.dek.trim();
  const text = storyText(d.body, d.blocks);
  const count = wordList(text.all).length;
  const inTitle = has(d.title, focus) || has(title, focus);
  const inStart = has(`${d.dek} ${description}`, focus) || has(text.first, focus);
  const check = (key: string, ok: boolean, good: string, bad: string): Check => ({ key, ok, text: ok ? good : bad });
  return [
    check('focus', focus.length > 0, `Focus words chosen: “${d.focusWords.trim()}”`, 'Choose the words people would search for'),
    check('headline', inTitle, has(d.title, focus) ? 'Those words are in the headline' : 'Those words are in the search title', 'Put those words in the headline, if they fit'),
    check('start', inStart, 'Those words are in the summary or first paragraph', 'Use those words in the summary or first paragraph'),
    check('title', !!title && title.length <= 65, 'The search title is short enough', title ? `The search title is ${title.length} characters. Google often cuts titles after about 60` : 'Add a headline'),
    check('description', description.length >= 50 && description.length <= 165, 'The search summary is a good length',
      !description ? 'Add a summary. Aim for one or two sentences' : description.length < 50 ? 'The search summary is very short. Aim for one or two sentences' : 'The search summary is long and may be cut'),
    check('photo', !!d.photoAlt?.trim(), 'The main photo is described', d.photoAlt === null ? 'Add a main photo, if you have one' : 'Describe the main photo'),
    check('links', text.links || !!d.linkButton, 'There is a link in the story', 'Add a link to a related page or story, if there is one'),
    check('length', count >= 60, 'There is enough to read', `Only ${count} ${count === 1 ? 'word' : 'words'}. Add more detail if you have it`),
  ];
}
export const checksDone = (checks: Check[]) => `${checks.filter((c) => c.ok).length} of ${checks.length} done`;
