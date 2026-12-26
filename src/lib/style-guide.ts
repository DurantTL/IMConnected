// The style guide (issue #260): the rules, the colors and lettering it reads from the site's own tokens, and the one
// renderer for its words. Pure and import-free, so the tests read it straight from source. Every written value is plain
// text, stored raw and escaped here or by Astro where it is shown; never HTML or Markdown.

export const GUIDE_PARTS = [
  { key: 'logo', label: 'Logo use', suggestion: 'Use the logo as it is. Do not stretch it, change its colors or add effects.\n\nLeave clear space around it, and use a version that stands out from the background.' },
  { key: 'voice', label: 'Voice', suggestion: 'Warm and clear, faith-oriented without being overly formal.\n\n- Put the most important news first.\n- Use short sentences and everyday words.\n- Say what happened, who took part and why it matters.' },
  { key: 'names', label: 'Names and titles', suggestion: 'Give a person’s full name the first time, then refer to them the same way throughout.\n\nSpell the name of each church and group as they write it themselves.' },
  { key: 'dates', label: 'Dates and numbers', suggestion: 'Write the month in words, such as March 4.\n\nWrite times as 9 a.m. and 6:30 p.m.\n\nSpell out one to nine and use figures from 10 up.' },
  { key: 'photos', label: 'Photos', suggestion: 'Ask before you share a photo of someone, and ask a parent or guardian for a child.\n\nCredit the photographer.\n\nDescribe each photo for people who can’t see it.' },
  { key: 'social', label: 'Social media', suggestion: 'Lead with one clear thing and one link.\n\nDescribe every picture.\n\nAnswer kindly, and move private matters to a private message.' },
] as const;
export type PartKey = (typeof GUIDE_PARTS)[number]['key'];
export const GUIDE_LIMITS = { part: 3000, pairs: 100, word: 60, why: 160 } as const;

export interface Pair { write: string; instead: string; why: string }
export interface Guide { on: boolean; publicLink: boolean; parts: Record<PartKey, string>; words: Pair[] }

/** `say` words the suggestions the organization's way (inPlaceWords); what a person saved is never changed. */
export function defaultGuide(say: (text: string) => string = (t) => t): Guide {
  return { on: false, publicLink: false, parts: Object.fromEntries(GUIDE_PARTS.map((p) => [p.key, say(p.suggestion)])) as Record<PartKey, string>, words: [] };
}

const CONTROL = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u2028\u2029\u202A-\u202E\u2066-\u2069]/;
const tidy = (v: unknown) => (typeof v === 'string' ? v.replace(/\r\n?/g, '\n').trim() : '');
/** A wording term starts and ends with a letter or a number, so whole words can be found. */
const EDGES = /^[\p{L}\p{N}](?:.*[\p{L}\p{M}\p{N}])?$/u;

function pairProblem(p: Pair): string {
  if (!p.write || !p.instead) return 'Each wording line needs both “Write this” and “Instead of”.';
  if (p.write.length > GUIDE_LIMITS.word || p.instead.length > GUIDE_LIMITS.word) return `“Write this” and “Instead of” are at most ${GUIDE_LIMITS.word} characters.`;
  if (p.why.length > GUIDE_LIMITS.why) return `A reason is at most ${GUIDE_LIMITS.why} characters.`;
  if ([p.write, p.instead, p.why].some((v) => CONTROL.test(v) || /[\n\t]/.test(v) || !v.isWellFormed())) return 'Wording lines must be one line of plain text.';
  if (!EDGES.test(p.instead)) return '“Instead of” must start and end with a letter or a number.';
  if (p.write === p.instead) return '“Write this” and “Instead of” are the same.';
  return '';
}

export interface GuideInput { on: boolean; publicLink: boolean; parts: Partial<Record<PartKey, string>>; words: { write?: string; instead?: string; why?: string }[] }
/** Strict, for a save: trimmed, refused and never cut. Wholly empty wording lines are left out. */
export function normalizeGuide(input: GuideInput, now: Guide): { ok: true; value: Guide } | { ok: false; error: string; field: string } {
  const parts = { ...now.parts };
  for (const p of GUIDE_PARTS) {
    if (input.parts[p.key] === undefined) continue;
    const v = tidy(input.parts[p.key]);
    if (CONTROL.test(v) || !v.isWellFormed()) return { ok: false, error: `${p.label} must be plain text.`, field: p.key };
    if (v.length > GUIDE_LIMITS.part) return { ok: false, error: `${p.label} must be at most ${GUIDE_LIMITS.part} characters.`, field: p.key };
    parts[p.key] = v;
  }
  const words: Pair[] = [], seen = new Set<string>();
  for (const [i, raw] of input.words.entries()) {
    const pair = { write: tidy(raw.write), instead: tidy(raw.instead), why: tidy(raw.why) };
    if (!pair.write && !pair.instead && !pair.why) continue;
    const problem = pairProblem(pair) || (seen.has(pair.instead) ? `“${pair.instead.slice(0, 60)}” is listed twice under “Instead of”.` : '');
    if (problem) return { ok: false, error: `Wording line ${i + 1}: ${problem}`, field: `word-${i}` };
    seen.add(pair.instead);
    words.push(pair);
  }
  if (words.length > GUIDE_LIMITS.pairs) return { ok: false, error: `The wording list holds at most ${GUIDE_LIMITS.pairs} lines.`, field: 'words' };
  return { ok: true, value: { on: input.on, publicLink: input.publicLink, parts, words } };
}

/** Lenient, for reading: a part that is missing or no good is the suggestion; an unreadable row is the guide turned off. */
export function readGuideRow(config: string | null | undefined, say?: (text: string) => string): Guide {
  const out = defaultGuide(say);
  let raw: { on?: unknown; publicLink?: unknown; parts?: Record<string, unknown>; words?: unknown };
  try { raw = JSON.parse(config ?? '{}'); } catch { return out; }
  if (!raw || typeof raw !== 'object') return out;
  out.on = raw.on === true;
  out.publicLink = raw.publicLink === true;
  for (const p of GUIDE_PARTS) {
    const v = raw.parts?.[p.key];
    if (typeof v === 'string' && v.length <= GUIDE_LIMITS.part) out.parts[p.key] = v;
  }
  if (Array.isArray(raw.words)) {
    out.words = (raw.words as Partial<Pair>[]).slice(0, GUIDE_LIMITS.pairs)
      .map((w) => ({ write: tidy(w?.write), instead: tidy(w?.instead), why: tidy(w?.why) })).filter((w) => !pairProblem(w));
  }
  return out;
}

// ---------- words to HTML ----------
export const escapeHtml = (v: string): string => v.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const BULLET = /^[-•*]\s+/, NUMBER = /^\d{1,3}[.)]\s+/;
/** Paragraphs (blank line between) and simple lists (every line starting "- " or "1. "), all escaped. */
export function textHtml(text: string): string {
  return text.split(/\n[ \t]*(?:\n[ \t]*)*\n/).map((block) => block.trim()).filter(Boolean).map((block) => {
    const lines = block.split('\n').map((l) => l.trim());
    const mark = [BULLET, NUMBER].find((re) => lines.every((l) => re.test(l)));
    if (mark) { const tag = mark === BULLET ? 'ul' : 'ol'; return `<${tag}>${lines.map((l) => `<li>${escapeHtml(l.replace(mark, ''))}</li>`).join('')}</${tag}>`; }
    return `<p>${lines.map(escapeHtml).join('<br>')}</p>`;
  }).join('');
}

// ---------- colors, from the token blocks of global.css ----------
const block = (css: string, selector: string): Record<string, string> => {
  // A block that begins a line: the token blocks of global.css hold no braces of their own.
  const at = `\n${css}`.indexOf(`\n${selector} {`);
  if (at < 0) return {};
  const body = css.slice(css.indexOf('{', at) + 1, css.indexOf('}', at)).replace(/\/\*[\s\S]*?\*\//g, '');
  return Object.fromEntries([...body.matchAll(/(--[\w-]+)\s*:\s*([^;]+?)\s*(?:;|$)/g)].map((m) => [m[1], m[2]]));
};
/** The tokens in use: :root, then the chosen theme's block and the section accents'. */
export function themeTokens(css: string, theme: string, sectionAccents: boolean): Record<string, string> {
  const t = { ...block(css, ':root'), ...(theme === 'current' ? {} : block(css, `[data-theme='${theme}']`)), ...(sectionAccents ? block(css, '[data-section-accents]') : {}) };
  for (const key of Object.keys(t)) { const ref = /^var\((--[\w-]+)\)$/.exec(t[key]); if (ref && t[ref[1]]) t[key] = t[ref[1]]; }
  return t;
}

const channel = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
function luminance(hex: string): number {
  const h = hex.slice(1), full = h.length === 3 ? [...h].map((c) => c + c).join('') : h;
  const [r, g, b] = [0, 2, 4].map((i) => channel(parseInt(full.slice(i, i + 2), 16) / 255));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
/** WCAG contrast of two #rgb or #rrggbb colors. */
export function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m);
  return (x + 0.05) / (y + 0.05);
}
/** Shown to one decimal, rounded down, so a ratio is never said to pass when it does not. */
export const ratioText = (r: number): string => `${(Math.floor(r * 10 + 1e-9) / 10).toFixed(1)}:1`;

export interface ColorUse { on: string; value: string; ratio: number }
export interface Swatch { token: string; name: string; value: string; used: string; uses: ColorUse[]; advice: string }
/** `text`: the color is lettering. `fill`: lettering sits on it. `line`: borders only. */
type Role = 'text' | 'fill' | 'line';
const COLORS: [string, string, Role, string, [string, string][]][] = [
  ['--ink', 'Navy', 'text', 'Headings, body text, and the header and footer bands', [['--bg', 'the page'], ['--surface', 'cards']]],
  ['--ink-2', 'Secondary text', 'text', 'Summaries and menus', [['--bg', 'the page'], ['--surface', 'cards']]],
  ['--ink-3', 'Quiet text', 'text', 'Bylines, dates and notes', [['--bg', 'the page'], ['--surface', 'cards']]],
  ['--brand-text', 'Links and labels', 'text', 'Links, section labels and the site name', [['--bg', 'the page'], ['--surface', 'cards']]],
  ['--brand', 'Main color', 'fill', 'Filled buttons', [['--brand-ink', 'white lettering on it']]],
  ['--accent', 'Bright accent', 'fill', 'Highlights on navy, and buttons with navy lettering', [['--ink', 'navy'], ['--surface', 'white']]],
  ['--brand-soft', 'Soft tint', 'fill', 'Quiet backgrounds behind labels', [['--brand-text', 'label lettering on it']]],
  ['--bg', 'Page background', 'fill', 'Behind every page', [['--ink', 'navy lettering on it']]],
  ['--surface', 'Card background', 'fill', 'Cards and forms', [['--ink', 'navy lettering on it']]],
  ['--field-line', 'Borders of controls', 'line', 'The edges of fields and outlined buttons', [['--surface', 'cards'], ['--bg', 'the page']]],
];
function advice(role: Role, token: string, uses: ColorUse[]): string {
  const of = (on: string) => uses.find((u) => u.on === on)?.ratio ?? 0;
  if (token === '--accent') {
    return `${of('navy') >= 4.5 ? 'Good on navy, and as a fill under navy lettering.' : of('navy') >= 3 ? 'On navy, for headings and buttons only, not small text.' : 'For decoration only.'}${of('white') < 3 ? ' Not for text on white.' : ''}`;
  }
  const low = Math.min(...uses.map((u) => u.ratio));
  if (role === 'line') return low >= 3 ? 'Strong enough for borders. Not for text.' : 'Too faint for the border of a control. For decoration only.';
  if (low >= 4.5) return role === 'text' ? 'Fine for text of any size.' : 'Lettering of any size reads well here.';
  if (low >= 3) return 'For headings and buttons, not small text.';
  return 'Too faint for lettering. For decoration only.';
}
/** The colors in use, each with what it is used for, its measured contrast and plain advice. `sections` names the accents. */
export function swatches(tokens: Record<string, string>, sections: readonly { key: string; label: string }[] = []): Swatch[] {
  const accents = sections.filter((s) => tokens[`--sec-${s.key}`] && tokens[`--sec-${s.key}`] !== tokens['--brand-text'])
    .map((s) => [`--sec-${s.key}`, `${s.label} accent`, 'text', `The ${s.label} section’s labels`, [['--bg', 'the page'], ['--surface', 'cards']]] as (typeof COLORS)[number]);
  return [...COLORS, ...accents].flatMap(([token, name, role, used, on]) => {
    const value = tokens[token];
    if (!value?.startsWith('#')) return [];
    const uses = on.flatMap(([other, label]) => (tokens[other]?.startsWith('#') ? [{ on: label, value: tokens[other], ratio: contrast(value, tokens[other]) }] : []));
    return [{ token, name, value: value.toUpperCase(), used, uses, advice: advice(role, token, uses) }];
  });
}

export interface Face { name: string; stack: string; used: string }
export function faces(tokens: Record<string, string>): Face[] {
  return ([['--sans', 'The headline of a story and of the lead story, menus, buttons, labels and forms.'], ['--serif', 'The words of a story, summaries, key points, and headlines on cards.']] as const)
    .flatMap(([token, used]) => (tokens[token] ? [{ name: tokens[token].split(',')[0].replace(/['"]/g, ''), stack: tokens[token], used }] : []));
}

// ---------- the guide as one piece of HTML: the reading page, the public page and the saved copy ----------
export interface GuideView { guide: Guide; colors: Swatch[]; faces: Face[]; logos: { dark: string; light: string; name: string }; wording: boolean }

export function guideHtml({ guide, colors, faces: type, logos, wording }: GuideView): string {
  const part = (key: PartKey) => {
    const p = GUIDE_PARTS.find((x) => x.key === key)!;
    return guide.parts[key] ? `<section id="sg-${key}"><h2>${p.label}</h2>${textHtml(guide.parts[key])}</section>` : '';
  };
  const color = (c: Swatch) => `<li><span class="sg-chip" style="background:${escapeHtml(c.value)}"></span><h3>${escapeHtml(c.name)}</h3><p class="sg-value">${escapeHtml(c.value)}</p><p>${escapeHtml(c.used)}.</p><ul>${c.uses.map((u) => `<li>${ratioText(u.ratio)} against ${escapeHtml(u.on)}</li>`).join('')}</ul><p><strong>${escapeHtml(c.advice)}</strong></p></li>`;
  const words = wording && guide.words.length
    ? `<section id="sg-words"><h2>Words we use</h2><table><thead><tr><th scope="col">Write this</th><th scope="col">Instead of</th><th scope="col">Why</th></tr></thead><tbody>${guide.words.map((w) => `<tr><td><strong>${escapeHtml(w.write)}</strong></td><td>${escapeHtml(w.instead)}</td><td>${escapeHtml(w.why)}</td></tr>`).join('')}</tbody></table></section>` : '';
  const logo = `<p class="sg-logos"><span class="sg-on-dark"><img src="${escapeHtml(logos.dark)}" alt="${escapeHtml(logos.name)} logo for dark backgrounds"></span><span class="sg-on-light"><img src="${escapeHtml(logos.light)}" alt="${escapeHtml(logos.name)} logo for light backgrounds"></span></p>`;
  return `<section id="sg-colors"><h2>Colors</h2><ul class="sg-colors">${colors.map(color).join('')}</ul></section>`
    + `<section id="sg-lettering"><h2>Lettering</h2>${type.map((f) => `<div class="sg-face"><p class="sg-sample" style="font-family:${escapeHtml(f.stack)}">${escapeHtml(f.name)}</p><p>${escapeHtml(f.used)}</p></div>`).join('')}</section>`
    + `<section id="sg-logo"><h2>Logo use</h2>${logo}${guide.parts.logo ? textHtml(guide.parts.logo) : ''}</section>`
    + (['voice', 'names', 'dates', 'photos', 'social'] as const).map(part).join('') + words;
}

/** Layout of guideHtml(), with no color of its own: it takes the page's. */
export const GUIDE_CSS = `.sg{max-width:860px;overflow-wrap:break-word}.sg h2{margin:36px 0 10px;font-size:1.5rem;line-height:1.2}.sg h3{margin:8px 0 0;font-size:1rem}.sg p,.sg ul,.sg ol{max-width:66ch}
.sg-colors{list-style:none;padding:0;display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,230px),1fr));gap:20px;max-width:none!important}.sg-colors p{margin:4px 0}.sg-colors ul{padding-left:1.1em;margin:4px 0}
.sg-chip{display:block;height:72px;border:1px solid currentColor;border-radius:10px;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.sg-sample{font-size:2rem;line-height:1.2;margin:0}.sg-face{margin-bottom:18px}
.sg-logos{display:flex;flex-wrap:wrap;gap:12px;max-width:none}.sg-logos span{display:block;padding:20px;border:1px solid currentColor;border-radius:10px;-webkit-print-color-adjust:exact;print-color-adjust:exact}.sg-logos img{display:block;width:240px;max-width:100%;height:auto}
.sg table{border-collapse:collapse;width:100%}.sg th,.sg td{text-align:left;vertical-align:top;padding:8px 12px 8px 0;border-bottom:1px solid currentColor;overflow-wrap:anywhere}
@media print{.sg section,.sg-colors>li,.sg tr{break-inside:avoid}}`;

/** "Save a copy": one file, no script and no outside request. Colors are the tokens themselves. */
export function copyHtml(view: GuideView, title: string, tokens: Record<string, string>): string {
  const t = (name: string) => escapeHtml(tokens[name] ?? '');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:"><title>${escapeHtml(title)}</title><style>body{margin:0;padding:24px 16px;background:${t('--surface')};color:${t('--ink')};font:18px/1.6 ${tokens['--sans'] ?? 'sans-serif'}}h1{line-height:1.1}.sg{margin:auto}.sg-on-dark{background:${t('--ink')}}${GUIDE_CSS}</style></head><body><main class="sg"><h1>${escapeHtml(title)}</h1>${guideHtml(view)}</main></body></html>`;
}
