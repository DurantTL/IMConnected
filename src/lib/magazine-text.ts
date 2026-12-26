// The words of the items in a month (issue #269): what the Magazine screen counts and shows, and the plain text a person
// copies into their layout program. Only items monthItems() listed for them are read. A live story gives its live words;
// anything else its draft's. The result is plain text: it is downloaded as text/plain or copied, never shown as HTML.
import { getDraft, listPhotos } from './drafts';
import { getStoryBySlug } from './story-store';
import { adminPhotoSrc } from './admin-photo';
import { decodeEntities } from './excerpt';
import { putBackEscapes, setAsideEscapes } from './markdown-escapes';
import { stripMediaMarkers } from './story-media';
import { cleanField as clean } from './search';
import { groupNames, groupsOn } from './groups';
import { fullDay } from './calendar-dates';
import { monthNotices } from './family-notices';
import { KIND_INFO, factLines } from './family-rules';
import { formatDate } from './site';
import { getMonth, listSections, monthName, type Item } from './magazine';

// Marks that turn the direction of a line round or can't be seen; nothing a layout program should be handed.
const UNSEEN = /[\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
// These have no width at all, so they go without leaving a space inside a word.
const NO_WIDTH = /[\u061c\u200b\u2060\ufeff]/g;
const cleanField = (s: string | undefined | null): string => clean((s ?? '').replace(NO_WIDTH, '').replace(UNSEEN, ' '));

// A web address is printed exactly as it is, so it is set aside while the marks around it are taken away.
const HELD = /\uf8fe(\d+)\uf8ff/g;

/** A story's Markdown as the words a layout program wants: paragraphs, lists and line breaks kept, markup gone. */
export function readableText(markdown: string): string {
  const held: string[] = [];
  const hold = (address: string) => `\uf8fe${held.push(address) - 1}\uf8ff`;
  const text = stripMediaMarkers(setAsideEscapes(markdown.replace(/\r\n?/g, '\n')))
    .replace(/^\s{0,3}(```|~~~).*$/gm, '')
    .replace(/!\[[^[\]]*\]\((?:[^()\n]|\([^()\n]*\))*\)/g, '')
    // Nobody can press a link on paper: its address follows its words, unless they are the address.
    .replace(/\[((?:[^[\]]|\[[^[\]]*\])*)\]\(<?((?:[^()\s<>]|\([^()\s<>]*\))*)>?(?:[ \t][^()\n]*)?\)/g, (_, words: string, to: string) => {
      const address = to.replace(/^mailto:/i, '');
      return !/^(https?:|mailto:)/i.test(to) || words.trim() === address ? words : `${words} (${hold(address)})`;
    })
    .replace(/\b(?:https?:\/\/|www\.)[^\s<>\uf8fe\uf8ff]+/gi, (address) => {
      // Marks at its very end, with or without the sentence's own punctuation around them, are not part of it.
      const end = /[).,;:!?"'”’]*[*_~`]+[).,;:!?"'”’*_~`]*$/.exec(address.slice(-20))?.[0] ?? '';
      return hold(address.slice(0, address.length - end.length)) + end;
    })
    .replace(/^[ \t]{0,3}([-*_][ \t]*){3,}$/gm, '* * *')
    .replace(/^[ \t]{0,3}#{1,6}[ \t]+/gm, '')
    .replace(/^[ \t]{0,3}(>[ \t]?)+/gm, '')
    .replace(/^([ \t]*)[*+][ \t]+/gm, '$1- ')
    .replace(/(\*\*|__|~~|`)/g, '')
    .replace(/(^|[^\p{L}\p{N}*])[*_](?=\S)([^*_\n]*[^\s*_])[*_](?![\p{L}\p{N}])/gmu, '$1$2');
  return putBackEscapes(decodeEntities(text.replace(HELD, (_, n: string) => held[Number(n)] ?? '')))
    .replace(NO_WIDTH, '')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\ue000-\uf8ff\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .split('\n').map((line) => line.trimEnd()).join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export interface Words {
  dek: string;
  author: string;
  authorTitle: string;
  church: string;
  event: string;
  keyPoints: string[];
  body: string;
  words: number;
  credit: string;
  photos: { file: string; caption: string }[];
  /** The first photo's address for the dashboard, or ''. */
  thumb: string;
}

const fileName = (address: string): string => cleanField(address.split(/[?#]/)[0].split('/').pop() ?? '') || 'photo';

export function wordsOfItem(item: Item): Words | null {
  const story = item.sid === null ? undefined : getStoryBySlug(item.work.slice(2));
  const draft = story || item.draftId === null ? null : getDraft(item.draftId);
  const from = story ?? draft;
  if (!from) return null;
  const rows = story ? story.photoRows.map((p) => ({ address: p.path ? `/media/${p.path}` : p.url ?? '', thumb: p.path ? `/media/${p.path}` : p.url ?? '', caption: p.caption ?? '' }))
    : listPhotos(draft!.id).map((p) => ({ address: p.path || p.url || '', thumb: adminPhotoSrc(p), caption: p.caption }));
  const body = readableText(from.body);
  const a = from.announcement;
  const when = a?.eventDate ? `When: ${fullDay(a.eventDate)}` : '';
  return {
    dek: cleanField(from.dek), author: cleanField(from.author), authorTitle: cleanField(from.authorTitle), church: cleanField(from.church),
    event: [when, a?.location ? `Where: ${cleanField(a.location)}` : '', ...(a?.links ?? []).map((l) => `${cleanField(l.label)}: ${cleanField(l.url)}`)].filter(Boolean).join('\n'),
    keyPoints: (from.keyPoints ?? []).map(cleanField).filter(Boolean),
    body, words: body ? body.split(/\s+/).length : 0, credit: cleanField(from.photoCredit),
    photos: rows.filter((p) => p.address).map((p) => ({ file: fileName(p.address), caption: cleanField(p.caption) })),
    thumb: rows[0]?.thumb ?? '',
  };
}

/**
 * The words of an item with no line that could pass for one of this text's own dividers ("==== NEWS ====", "* * *"): the
 * equals signs go, and a line of stars (a divider in the story itself, too) becomes "- - -".
 */
function noDividers(text: string): string {
  return text.split(/[\n\u2028\u2029]/).map((line) => {
    const seen = line.replace(/\p{Cf}/gu, '').trim();
    if (/^[=＝]{3}/.test(seen)) return seen.replace(/[=＝]{3,}/g, ' ').trim();
    return /^(?:[*＊∗]\s*){3,}$/.test(seen) ? '- - -' : line;
  }).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** Everything in the month, grouped by section in order, for pasting into a layout program. */
export function layoutText(month: string, items: Item[]): string {
  const { theme } = getMonth(month);
  const sections = listSections();
  const groups = groupsOn() ? groupNames() : new Map<string, string>();
  const out = [`${monthName(month)} magazine${theme ? `: ${theme}` : ''}`];
  const put = (text: string) => { const safe = noDividers(text); if (safe) out.push(safe); };
  // monthItems() gives section order, with "no section" last.
  let heading: string | null = null;
  for (const item of items) {
    const section = sections.find((s) => s.key === item.section)?.name ?? 'Not in a section yet';
    if (section !== heading) out.push(`==== ${section.toUpperCase()} ====`);
    heading = section;
    const w = wordsOfItem(item);
    if (!w) continue;
    const by = [w.author && `By ${w.author}`, w.authorTitle, w.church].filter(Boolean).join(', ');
    put([
      cleanField(item.title),
      item.state === 'Text is final' ? '' : `[NOT FINAL: ${item.state.toLowerCase()}]`,
      w.dek,
      by,
      groups.get(item.group) ?? '',
      w.event,
    ].filter(Boolean).join('\n'));
    if (w.keyPoints.length) put(w.keyPoints.map((p) => `- ${p}`).join('\n'));
    if (w.body) put(w.body);
    if (w.credit || w.photos.length) {
      put([w.credit && `Photo credit: ${w.credit}`, ...w.photos.map((p) => `Photo: ${p.file}${p.caption ? ` | Caption: ${p.caption}` : ''}`)].filter(Boolean).join('\n'));
    }
    out.push('* * *');
  }
  // Family notices placed in this issue (issue #270): after the stories, grouped by kind, with everything
  // the public page shows. Who sent it is not read here.
  let kind = '';
  for (const n of monthNotices(month)) {
    if (!kind) out.push('==== FAMILY NOTICES ====');
    if (n.kind !== kind) out.push(KIND_INFO[n.kind].many.toUpperCase());
    kind = n.kind;
    put([
      cleanField(n.names),
      ...factLines(n, (d) => formatDate(new Date(`${d}T00:00:00Z`))).map(cleanField),
      n.text.split('\n').map(cleanField).join('\n'),
      [n.church, groups.get(n.group)].map(cleanField).filter(Boolean).join(', '),
      n.photoFile && `Photo: ${fileName(n.photoFile)}${n.photoAlt ? ` | Description: ${cleanField(n.photoAlt)}` : ''}`,
    ].filter(Boolean).join('\n'));
    out.push('* * *');
  }
  return `${out.join('\n\n')}\n`;
}
