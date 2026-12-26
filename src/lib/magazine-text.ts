// The words of the items in a month (issue #269): what the Magazine screen counts and shows, and the plain text a person
// copies into their layout program. Only items monthItems() listed for them are read. A live story gives its live words;
// anything else its draft's. The result is plain text: it is downloaded as text/plain or copied, never shown as HTML.
import { getDraft, listPhotos } from './drafts';
import { getStoryBySlug } from './story-store';
import { adminPhotoSrc } from './admin-photo';
import { decodeEntities } from './excerpt';
import { putBackEscapes, setAsideEscapes } from './markdown-escapes';
import { stripMediaMarkers } from './story-media';
import { cleanField } from './search';
import { groupNames, groupsOn } from './groups';
import { fullDay } from './calendar-dates';
import { monthNotices } from './family-notices';
import { KIND_INFO } from './family-rules';
import { getMonth, listSections, monthName, type Item } from './magazine';

/** A story's Markdown as the words a layout program wants: paragraphs, lists and line breaks kept, markup gone. */
export function readableText(markdown: string): string {
  const text = stripMediaMarkers(setAsideEscapes(markdown.replace(/\r\n?/g, '\n')))
    .replace(/^\s{0,3}(```|~~~).*$/gm, '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^[ \t]{0,3}([-*_][ \t]*){3,}$/gm, '* * *')
    .replace(/^[ \t]{0,3}#{1,6}[ \t]+/gm, '')
    .replace(/^[ \t]{0,3}(>[ \t]?)+/gm, '')
    .replace(/^([ \t]*)[*+][ \t]+/gm, '$1- ')
    .replace(/(\*\*|__|~~|`)/g, '')
    .replace(/(^|[^\p{L}\p{N}*])[*_](?=\S)([^*_\n]*[^\s*_])[*_](?![\p{L}\p{N}])/gmu, '$1$2');
  return putBackEscapes(decodeEntities(text))
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\ue000-\uf8ff\u202a-\u202e\u2066-\u2069]/g, ' ')
    .replace(/[ \t]+$/gm, '')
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
    event: [when, a?.location ? `Where: ${cleanField(a.location)}` : ''].filter(Boolean).join('\n'),
    keyPoints: (from.keyPoints ?? []).map(cleanField).filter(Boolean),
    body, words: body ? body.split(/\s+/).length : 0, credit: cleanField(from.photoCredit),
    photos: rows.filter((p) => p.address).map((p) => ({ file: fileName(p.address), caption: cleanField(p.caption) })),
    thumb: rows[0]?.thumb ?? '',
  };
}

/** Everything in the month, grouped by section in order, for pasting into a layout program. */
export function layoutText(month: string, items: Item[]): string {
  const { theme } = getMonth(month);
  const sections = listSections();
  const groups = groupsOn() ? groupNames() : new Map<string, string>();
  const out = [`${monthName(month)} magazine${theme ? `: ${theme}` : ''}`];
  // monthItems() gives section order, with "no section" last.
  let heading: string | null = null;
  for (const item of items) {
    const section = sections.find((s) => s.key === item.section)?.name ?? 'Not in a section yet';
    if (section !== heading) out.push(`==== ${section.toUpperCase()} ====`);
    heading = section;
    const w = wordsOfItem(item);
    if (!w) continue;
    const by = [w.author && `By ${w.author}`, w.authorTitle, w.church].filter(Boolean).join(', ');
    out.push([
      cleanField(item.title),
      item.state === 'Text is final' ? '' : `[NOT FINAL: ${item.state.toLowerCase()}]`,
      w.dek,
      by,
      groups.get(item.group) ?? '',
      w.event,
    ].filter(Boolean).join('\n'));
    if (w.keyPoints.length) out.push(w.keyPoints.map((p) => `- ${p}`).join('\n'));
    if (w.body) out.push(w.body);
    if (w.credit || w.photos.length) {
      out.push([w.credit && `Photo credit: ${w.credit}`, ...w.photos.map((p) => `Photo: ${p.file}${p.caption ? ` | Caption: ${p.caption}` : ''}`)].filter(Boolean).join('\n'));
    }
    out.push('* * *');
  }
  // Family notices placed in this issue (issue #270): after the stories, grouped by kind, names and text only.
  let kind = '';
  for (const n of monthNotices(month)) {
    if (!kind) out.push('==== FAMILY NOTICES ====');
    if (n.kind !== kind) out.push(KIND_INFO[n.kind].many.toUpperCase());
    kind = n.kind;
    out.push([n.names, n.text].filter(Boolean).join('\n'));
  }
  return `${out.join('\n\n')}\n`;
}
