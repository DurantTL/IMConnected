// The one generator (issue #275): an edition becomes email HTML and a plain text version. Pure, for the server and the
// browser. Tables and inline styles only, 600px wide, web-safe lettering, no script; every word is escaped here and every
// link goes through safeLink(). #276's adapters replace the two markers with their service's own fields.
import { parseRich, type Cell } from './canvas-markdown.ts';
import { textOn } from './design-color.ts';
import {
  DESIGN_LATER, FONTS, INK, PAPER, SIZE_WARNING, TYPE_NAMES, hardToRead, safeLink, videoLink, wordColor,
  type Block, type EditionData, type Pic,
} from './newsletter-data.ts';

export const UNSUBSCRIBE_MARKER = '{{unsubscribe_url}}';
export const POSTAL_MARKER = '{{postal_address}}';

export interface StoryInfo { slug: string; title: string; summary: string; url: string; group: string; groupName: string; eventDate: string; alt: string }
export interface EmailContext {
  /** The public site's address, with no slash at the end. */
  site: string;
  /** Where the pictures are: the public address when exported, the dashboard's own while editing. */
  pictures: string;
  orgName: string; publisher: string; email: string;
  /** The edition's group, by name; '' for none. */
  group: string;
  /** "December 2026" */
  month: string;
  /** null or absent: no longer on the site. */
  stories: Record<string, StoryInfo | null>;
}
export interface EmailDoc { subject: string; preview: string; data: EditionData }

const ENT: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '{': '&#123;', '}': '&#125;' };
export const esc = (s: string): string => s.replace(/[&<>"'{}]/g, (c) => ENT[c]);

const BODY = "Arial, Helvetica, sans-serif";
const MUTED = '#4f5965';
const TABLE = '<table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="border-collapse:collapse;">';
const p = (html: string, style: string) => `<p style="margin:0 0 10px;${style}">${html}</p>`;

export const storyWords = (b: Block, story: StoryInfo, button: string) => ({ title: b.title || story.title, summary: b.summary || story.summary, button: b.label || button });
export const eventLine = (day: string): string => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric' }) : '';
};

// ---------- text ----------
function cellsHtml(cells: readonly Cell[], linkColor: string): string {
  let out = '';
  for (let i = 0; i < cells.length;) {
    const at = cells[i];
    let j = i, run = '';
    while (j < cells.length && cells[j].a === at.a && !!cells[j].b === !!at.b && !!cells[j].i === !!at.i) { run += cells[j].c === '\n' ? '\n' : cells[j].c; j++; }
    let html = esc(run).replace(/\n/g, '<br>');
    if (at.i) html = `<em>${html}</em>`;
    if (at.b) html = `<strong>${html}</strong>`;
    const href = at.a ? safeLink(at.a.href) : '';
    out += href ? `<a href="${esc(href)}" style="color:${linkColor};text-decoration:underline;">${html}</a>` : html;
    i = j;
  }
  return out;
}

/** A text block's paragraphs. Marks the canvas subset reads are drawn; anything else is shown exactly as typed. */
function paragraphs(text: string, style: string, linkColor: string): string {
  const rich = parseRich(text);
  if (rich) return rich.filter((para) => para.cells.length).map((para) => p(cellsHtml(para.cells, linkColor), style)).join('');
  return text.split(/\n{2,}/).filter((s) => s.trim()).map((s) => p(esc(s).replace(/\n/g, '<br>'), style)).join('');
}
function plainParagraphs(text: string): string {
  const rich = parseRich(text);
  if (!rich) return text;
  return rich.filter((para) => para.cells.length).map((para) => {
    let out = '', href = '';
    for (let i = 0; i < para.cells.length; i++) {
      const c = para.cells[i];
      out += c.c;
      if (c.a && para.cells[i + 1]?.a !== c.a && (href = safeLink(c.a.href))) out += ` (${href.replace(/^mailto:/, '')})`;
    }
    return out;
  }).join('\n\n');
}

// ---------- parts ----------
function image(ctx: EmailContext, pic: Pic, alt: string, width: number, link = ''): string {
  if (!pic.file) return '';
  const w = Math.min(width, pic.w || width);
  const h = Math.max(1, Math.round((pic.h / (pic.w || 1)) * w));
  const img = `<img src="${esc(ctx.pictures + pic.file)}" width="${w}" height="${h}" alt="${esc(alt)}" border="0" style="display:block;width:100%;max-width:${w}px;height:auto;border:0;">`;
  return link ? `<a href="${esc(link)}">${img}</a>` : img;
}

function buttonHtml(label: string, href: string, bg: string, align: string): string {
  const color = textOn(bg);
  const words = `font-family:${BODY};font-size:16px;line-height:20px;font-weight:bold;color:${color};text-decoration:none;`;
  const inner = href ? `<a href="${esc(href)}" style="display:inline-block;${words}">${esc(label)}</a>` : `<span style="${words}">${esc(label)}</span>`;
  // The space is padding on the cell, which Outlook for Windows keeps; padding on a link it drops.
  return `<table role="presentation" border="0" cellpadding="0" cellspacing="0" align="${align}" style="border-collapse:separate;"><tr><td align="center" bgcolor="${bg}" style="background-color:${bg};border-radius:6px;padding:12px 22px;">${inner}</td></tr></table>`;
}

interface Row { html: string; bg: string; space: number }

function storyHtml(b: Block, doc: EmailDoc, ctx: EmailContext, first: boolean): string {
  const s = doc.data.settings;
  const story = ctx.stories[b.slug];
  if (!story) return '';
  const words = storyWords(b, story, s.button);
  const color = wordColor(b);
  const main = b.color || (b.bg ? textOn(b.bg) : s.color);
  const lead = s.lead && first;
  const size = b.size || (lead ? 28 : 21);
  const url = safeLink(story.url);
  const plain = s.style === 'plain';
  const font = FONTS[s.font].stack;
  const photo = s.photos && b.place !== 'none' && b.pic.file ? b.pic : null;
  const place = b.place === 'left' || b.place === 'right' || b.place === 'top' ? b.place : lead || plain || s.style === 'cards' ? 'top' : 'left';
  const alt = b.alt || story.alt || words.title;
  const link = plain
    ? p(`<a href="${esc(url)}" style="color:${main};font-weight:bold;text-decoration:underline;">${esc(words.button)}</a>`, `font-family:${BODY};font-size:16px;line-height:24px;text-align:${b.align};`)
    : buttonHtml(words.button, url, s.color, b.align);
  const when = story.eventDate ? eventLine(story.eventDate) : '';
  const copy = (story.groupName ? p(esc(story.groupName.toUpperCase()), `font-family:${BODY};font-size:12px;line-height:16px;letter-spacing:1px;color:${b.bg ? color : MUTED};text-align:${b.align};`) : '')
    + `<h2 style="margin:0 0 8px;font-family:${font};font-size:${size}px;line-height:${Math.round(size * 1.22)}px;font-weight:bold;text-align:${b.align};"><a href="${esc(url)}" style="color:${color};text-decoration:none;">${esc(words.title)}</a></h2>`
    + (when ? p(esc(when), `font-family:${BODY};font-size:15px;line-height:22px;font-weight:bold;color:${color};text-align:${b.align};`) : '')
    + (words.summary ? p(esc(words.summary), `font-family:${BODY};font-size:16px;line-height:24px;color:${color};text-align:${b.align};`) : '')
    + link;
  let inner: string;
  if (!photo) inner = copy;
  else if (place === 'top') inner = `${TABLE}<tr><td style="padding:0 0 12px;">${image(ctx, photo, alt, 560, url)}</td></tr><tr><td>${copy}</td></tr></table>`;
  else {
    const pictureCell = `<td class="stack side" valign="top" width="170" style="width:170px;padding:0 0 10px;">${image(ctx, photo, alt, 170, url)}</td>`;
    const gap = '<td class="gap" width="16" style="width:16px;font-size:0;line-height:0;">&nbsp;</td>';
    const textCell = `<td class="stack" valign="top">${copy}</td>`;
    inner = `${TABLE}<tr>${place === 'right' ? textCell + gap + pictureCell : pictureCell + gap + textCell}</tr></table>`;
  }
  return s.style === 'cards' && !b.bg
    ? `${TABLE}<tr><td style="border:1px solid #d6d6d0;border-radius:8px;padding:14px;">${inner}</td></tr></table>`
    : inner;
}

function blockRow(b: Block, doc: EmailDoc, ctx: EmailContext, firstStory: boolean): Row | null {
  const s = doc.data.settings;
  const font = FONTS[s.font].stack;
  const color = wordColor(b);
  const linkColor = b.color || (b.bg ? textOn(b.bg) : s.color);
  let html = '', bg = b.bg;
  if (b.type === 'story') html = storyHtml(b, doc, ctx, firstStory);
  else if (b.type === 'text') html = paragraphs(b.text, `font-family:${BODY};font-size:${b.size || 17}px;line-height:${Math.round((b.size || 17) * 1.5)}px;color:${color};text-align:${b.align};`, linkColor);
  else if (b.type === 'heading') {
    if (!b.text) return null;
    const size = b.size || 24;
    const band = s.style === 'cards' && !bg;
    if (band) bg = s.color;
    const words = band ? b.color || textOn(s.color) : color;
    const h = `<h2 style="margin:0;font-family:${font};font-size:${size}px;line-height:${Math.round(size * 1.25)}px;font-weight:bold;color:${words};text-align:${b.align};">${esc(b.text)}</h2>`;
    html = s.style === 'classic' && !bg ? `${TABLE}<tr><td style="border-top:2px solid ${s.color};padding:10px 0 0;">${h}</td></tr></table>` : h;
  } else if (b.type === 'button') {
    if (!b.label) return null;
    html = buttonHtml(b.label, safeLink(b.url), b.color || s.color, b.align);
  } else if (b.type === 'quote') {
    if (!b.text) return null;
    const size = b.size || 22;
    html = `${TABLE}<tr><td style="border-left:4px solid ${s.color};padding:2px 0 2px 16px;">`
      + p(esc(b.text).replace(/\n/g, '<br>'), `font-family:${font};font-size:${size}px;line-height:${Math.round(size * 1.4)}px;font-style:italic;color:${color};text-align:${b.align};`)
      + (b.who ? p(`&#8212; ${esc(b.who)}`, `font-family:${BODY};font-size:14px;line-height:20px;color:${b.bg || b.color ? color : MUTED};text-align:${b.align};`) : '')
      + '</td></tr></table>';
  } else if (b.type === 'video') {
    const url = videoLink(b.url, ctx.site);
    const label = b.label || 'Watch the video';
    const poster = image(ctx, b.pic, b.alt || label, 560, url);
    const words = url ? `<a href="${esc(url)}" style="color:${linkColor};font-weight:bold;text-decoration:underline;">&#9654; ${esc(label)}</a>` : `&#9654; ${esc(label)}`;
    html = (poster ? `${TABLE}<tr><td style="padding:0 0 8px;">${poster}</td></tr></table>` : '') + p(words, `font-family:${BODY};font-size:16px;line-height:24px;color:${color};text-align:${b.align};`);
  } else if (b.type === 'sponsor') {
    const url = safeLink(b.url);
    if (!b.label && !b.pic.file) return null;
    const name = b.label ? (url ? `<a href="${esc(url)}" style="color:${linkColor};font-weight:bold;text-decoration:underline;">${esc(b.label)}</a>` : `<strong>${esc(b.label)}</strong>`) : '';
    const picture = image(ctx, b.pic, b.alt || b.label, 320, url);
    html = `${TABLE}<tr><td align="center" style="border:1px solid #d6d6d0;padding:12px;">`
      + p('SPONSOR', `font-family:${BODY};font-size:11px;line-height:16px;letter-spacing:2px;color:${b.bg ? color : MUTED};text-align:center;`)
      + (picture ? `<table role="presentation" border="0" cellpadding="0" cellspacing="0" align="center"><tr><td style="padding:0 0 8px;">${picture}</td></tr></table>` : '')
      + (name ? p(name, `font-family:${BODY};font-size:16px;line-height:24px;color:${color};text-align:center;`) : '')
      + '</td></tr></table>';
  } else if (b.type === 'social') {
    const links = b.links.map((l) => ({ label: l.label, url: safeLink(l.url) })).filter((l) => l.url && l.label);
    if (!links.length) return null;
    html = p(links.map((l) => `<a href="${esc(l.url)}" style="display:inline-block;padding:10px 8px;color:${linkColor};font-weight:bold;text-decoration:underline;">${esc(l.label)}</a>`).join(' '),
      `font-family:${BODY};font-size:15px;line-height:24px;color:${color};text-align:${b.align};`);
  } else if (b.type === 'divider') {
    html = `${TABLE}<tr><td style="border-top:1px solid #b9bfc7;font-size:0;line-height:0;">&nbsp;</td></tr></table>`;
  } else if (b.type === 'picture') {
    html = image(ctx, b.pic, b.alt, 560, safeLink(b.url));
  }
  return html ? { html, bg, space: b.space } : null;
}

export function emailHtml(doc: EmailDoc, ctx: EmailContext): string {
  const s = doc.data.settings;
  const font = FONTS[s.font].stack;
  const plain = s.style === 'plain';
  const band = plain ? PAPER : s.color;
  const bandWords = plain ? s.color : textOn(s.color);
  const align = s.style === 'classic' ? 'center' : 'left';
  const edition = [ctx.group ? `${ctx.group} edition` : '', ctx.month].filter(Boolean).join(' · ');
  let stories = 0;
  const rows = doc.data.blocks.map((b) => {
    const first = b.type === 'story' && !!ctx.stories[b.slug] && stories++ === 0;
    return blockRow(b, doc, ctx, first);
  }).map((r) => {
    if (!r) return '';
    const around = Math.round(r.space / 2);
    return r.bg
      ? `<tr><td class="px" style="padding:${around}px 20px;">${TABLE}<tr><td bgcolor="${r.bg}" style="background-color:${r.bg};padding:14px;">${r.html}</td></tr></table></td></tr>\n`
      : `<tr><td class="px" style="padding:${around}px 20px;">${r.html}</td></tr>\n`;
  }).join('');
  const header = `<tr><td class="px" align="${align}" bgcolor="${band}" style="background-color:${band};padding:22px 20px;text-align:${align};">`
    + `<p style="margin:0;font-family:${font};font-size:26px;line-height:32px;font-weight:bold;color:${bandWords};">${esc(ctx.orgName)}</p>`
    + (edition ? `<p style="margin:4px 0 0;font-family:${BODY};font-size:13px;line-height:18px;color:${plain ? MUTED : bandWords};">${esc(edition)}</p>` : '')
    + '</td></tr>\n';
  const footer = `<tr><td class="px" align="center" style="padding:20px;border-top:1px solid #d6d6d0;text-align:center;">`
    + p(esc([ctx.publisher, ctx.email].filter(Boolean).join(' · ')), `font-family:${BODY};font-size:13px;line-height:20px;color:${MUTED};`)
    + p(`<a href="${UNSUBSCRIBE_MARKER}" style="display:inline-block;padding:12px 8px;color:${MUTED};text-decoration:underline;">Unsubscribe</a>`, `font-family:${BODY};font-size:13px;line-height:20px;`)
    + p(POSTAL_MARKER, `font-family:${BODY};font-size:13px;line-height:20px;color:${MUTED};`)
    + '</td></tr>\n';
  // The preheader: the preview line, then blank characters so a mail list doesn't go on into the first block.
  const pre = doc.preview ? `<div style="display:none;max-height:0;max-width:0;overflow:hidden;opacity:0;mso-hide:all;font-size:1px;line-height:1px;color:#f2f2ee;">${esc(doc.preview)}${'&#8199;&#847; '.repeat(40)}</div>\n` : '';
  return `<!DOCTYPE html>
<html lang="en" xmlns="http://www.w3.org/1999/xhtml">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<title>${esc(doc.subject || ctx.orgName)}</title>
<!--[if mso]><style>table{border-collapse:collapse}h2,p,a,td{mso-line-height-rule:exactly}</style><![endif]-->
<style>@media only screen and (max-width:620px){.wrap{width:100%!important}.stack{display:block!important;width:100%!important}.gap{display:none!important}.side img{width:100%!important;height:auto!important}.px{padding-left:14px!important;padding-right:14px!important}}</style>
</head>
<body style="margin:0;padding:0;background-color:#f2f2ee;">
${pre}${TABLE}<tr><td align="center" bgcolor="#f2f2ee" style="background-color:#f2f2ee;padding:12px 0;">
<!--[if mso]><table role="presentation" border="0" cellpadding="0" cellspacing="0" width="600" align="center"><tr><td><![endif]-->
<table role="presentation" class="wrap" border="0" cellpadding="0" cellspacing="0" width="100%" bgcolor="${PAPER}" style="border-collapse:collapse;max-width:600px;margin:0 auto;background-color:${PAPER};color:${INK};">
${header}${rows}${footer}</table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr></table>
</body>
</html>
`;
}

/** The plain text version: what each block says, with its links written out. */
export function emailText(doc: EmailDoc, ctx: EmailContext): string {
  const s = doc.data.settings;
  // A service marker belongs only where this file puts one, never where a person typed it.
  const calm = (words: string) => words.replace(/\{(?=\{)|\}(?=\})/g, '$& ');
  const out: string[] = [calm([ctx.orgName, ctx.group ? `${ctx.group} edition` : '', ctx.month].filter(Boolean).join(' · '))];
  for (const b of doc.data.blocks) {
    const url = safeLink(b.url);
    let part: (string | false)[] = [];
    if (b.type === 'story') {
      const story = ctx.stories[b.slug];
      if (story) { const w = storyWords(b, story, s.button); part = [w.title.toUpperCase(), !!story.eventDate && eventLine(story.eventDate), w.summary, `${w.button}: ${safeLink(story.url)}`]; }
    } else if (b.type === 'text') part = [plainParagraphs(b.text)];
    else if (b.type === 'heading') part = [!!b.text && `== ${b.text} ==`];
    else if (b.type === 'button') part = [!!b.label && !!url && `${b.label}: ${url}`];
    else if (b.type === 'quote') part = [!!b.text && `"${b.text}"`, !!b.who && `- ${b.who}`];
    else if (b.type === 'video') { const v = videoLink(b.url, ctx.site); part = [!!v && `${b.label || 'Watch the video'}: ${v}`]; }
    else if (b.type === 'sponsor') part = [!!b.label && `Sponsor: ${b.label}`, !!b.label && url];
    else if (b.type === 'social') part = b.links.map((l) => !!safeLink(l.url) && !!l.label && `${l.label}: ${safeLink(l.url)}`);
    else if (b.type === 'divider') part = ['----------'];
    else if (b.type === 'picture') part = [!!b.pic.file && !!b.alt && `[Picture: ${b.alt}]`, url];
    const words = part.filter(Boolean).join('\n');
    if (words) out.push(calm(words));
  }
  out.push([calm([ctx.publisher, ctx.email].filter(Boolean).join(' · ')), `Unsubscribe: ${UNSUBSCRIBE_MARKER}`, POSTAL_MARKER].filter(Boolean).join('\n'));
  return out.join('\n\n') + '\n';
}

export interface Check { text: string; block: number; kind: 'subject' | 'alt' | 'story' | 'link' | 'picture' | 'size' | 'color' | 'later' | 'empty' }
export const byteSize = (html: string): number => new TextEncoder().encode(html).length;

/** What to put right before using an edition. Nothing here stops a save. */
export function checklist(doc: EmailDoc, ctx: EmailContext, bytes = byteSize(emailHtml(doc, ctx))): Check[] {
  const out: Check[] = [];
  const { blocks, settings } = doc.data;
  if (!doc.subject) out.push({ kind: 'subject', block: 0, text: 'Add a subject line.' });
  if (!blocks.length) out.push({ kind: 'empty', block: 0, text: 'Add a story or a block.' });
  blocks.forEach((b, i) => {
    const at = `Block ${i + 1} (${TYPE_NAMES[b.type]})`;
    const add = (kind: Check['kind'], text: string) => out.push({ kind, block: b.id, text: `${at}: ${text}` });
    const badLink = (url: string, ok: boolean) => { if (url && !ok) add('link', 'the link must be a full address starting with https://, http:// or mailto:.'); };
    if (b.type === 'story') {
      const story = ctx.stories[b.slug];
      if (!story) add('story', 'this story is no longer on the site, so it is left out. Remove it.');
      else if (settings.photos && b.place !== 'none' && !b.pic.file && b.pic.from) add('picture', 'its photo isn’t ready for email, so it shows without one.');
    }
    if (b.type === 'picture' && !b.pic.file) add('picture', 'choose a picture.');
    if (b.type === 'picture' && b.pic.file && !b.alt) add('alt', 'describe the picture for people who can’t see it.');
    if ((b.type === 'sponsor' || b.type === 'video') && b.pic.file && !b.alt && !b.label) add('alt', 'describe the picture for people who can’t see it.');
    if (b.type === 'button') { badLink(b.url, !!safeLink(b.url)); if (!b.label || !b.url) add('empty', 'give the button words and a link.'); }
    if (b.type === 'picture' || b.type === 'sponsor') badLink(b.url, !!safeLink(b.url));
    if (b.type === 'video') {
      if (!b.url) add('link', 'add the video link.');
      else if (!videoLink(b.url, ctx.site)) add('link', 'use a YouTube or Vimeo address, or a page of this site, starting with https://.');
    }
    if (b.type === 'social') b.links.forEach((l) => { badLink(l.url, !!safeLink(l.url)); if (l.url && !l.label) add('empty', 'give every link a name.'); });
    if (b.type === 'text') for (const m of b.text.matchAll(/\]\(([^)\s]*)\)/g)) if (!safeLink(m[1])) add('link', 'a link in the words is not a full address.');
    if ((b.type === 'text' || b.type === 'heading' || b.type === 'quote') && !b.text) add('empty', 'has no words yet.');
    if (b.type === 'design') add('later', DESIGN_LATER);
  });
  for (const h of hardToRead(doc.data)) out.push({ kind: 'color', block: h.block, text: `${h.where}: these colors are hard to read (${h.ratio} to 1; aim for 4.5).` });
  if (bytes > SIZE_WARNING) out.push({ kind: 'size', block: 0, text: `The email is ${Math.round(bytes / 1024)} KB. Gmail cuts off messages above 102 KB, so remove some blocks.` });
  return out;
}
