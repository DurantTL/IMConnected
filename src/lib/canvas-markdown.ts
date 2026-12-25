// The Markdown a paragraph or quote module may hold, and only that much of it, as editable characters (issue #221).
// Pure and import-free: the browser canvas uses it, and scripts/test-canvas-text.mjs holds it against the real renderer.
//
// The rule it keeps: `serializeRich(parseRich(text)) === text` for every text it accepts. Anything it is not sure the real
// renderer reads the same way is refused (null), and the canvas then shows that module rendered and never rewrites it.
//
// Accepted: paragraphs, soft and hard line breaks, bold (** or __), italic (* or _), links to http, https and mailto,
// backslash escapes, and &lt; &gt; &amp;.

export type Bold = '**' | '__';
export type Italic = '*' | '_';
/** `inner`: formats were written inside the link's brackets. */
export interface Link { href: string; inner?: boolean }
/** One visible character. `c` is "\n" for a line break (hard when `br` is set). */
export interface Cell {
  c: string;
  b?: Bold;
  i?: Italic;
  /** Characters of one link share one object. */
  a?: Link;
  /** How this character was written, to be written the same way again (an escape, an entity, a bare bracket). */
  s?: string;
  /** A hard line break, as written before the newline. */
  br?: string;
}
/** `lead` and `trail` are newlines around the paragraph inside its blank-line separators (a textarea's last Enter). */
export interface Para { cells: Cell[]; lead?: string; trail?: string }

const MAX_TEXT = 200_000; // far above what a module may hold, even written with every mark escaped

const LINK_URL = /^(?:https?:\/\/[^\s()<>"'`\\[\]]+|mailto:[^\s()<>"'`\\[\]?]+(?:\?[^\s()<>"'`\\[\]]*)?)$/i;
export const isLinkUrl = (url: string): boolean => url.length <= 2048 && LINK_URL.test(url) && !/[\u0000-\u0020\u007f]/.test(url);
/** A typed address as a Markdown link address: brackets and spaces encoded. Null when it may not be linked. */
export function linkHref(typed: string): string | null {
  const url = typed.trim().replace(/ /g, '%20').replace(/\(/g, '%28').replace(/\)/g, '%29').replace(/\[/g, '%5B').replace(/\]/g, '%5D')
    .replace(/"/g, '%22').replace(/'/g, '%27').replace(/\\/g, '%5C').replace(/`/g, '%60');
  return isLinkUrl(url) && url.replace(/^[a-z]+:(\/\/)?/i, '').length > 0 ? url : null;
}

const PUNCT = /[\p{P}\p{S}]/u;
const SPACE = /[\p{Zs}\t\n\r\f]/u;
const ALNUM = /[\p{L}\p{N}]/u;
const ASCII_PUNCT = /^[!-/:-@[-`{-~]$/;
const ENTITY: Record<string, string> = { '&lt;': '<', '&gt;': '>', '&amp;': '&' };
// The renderer's rule for a bare web address it shows exactly as written: http(s) not after a Latin letter, www. at a
// line's start or after a space, ( * _ ~ ] or [, neither inside a "[" that is still open (only a bare one: the
// parser tracks that), no underscore in the last two parts of the host name; it runs to the next space, "<" or "]", less the punctuation at its
// end. Everything in it is shown as written: no escape, entity or format is read there. (No lookbehind: older Safari
// can't read a script that holds one.)
const STARTS = /^(?:https?:\/\/(?=[\p{L}\p{N}])|www\.(?=\S))/iu; // "www." needs nothing more than something after it
const TRAILING = /[?!.,:;*_~'"<\]]/; // "<" reaches the renderer as an entity, which it also leaves out at the end
/** How many characters of `text` from `at` are one bare address; 0 when none starts there. */
function addressLength(text: readonly string[], at: number, end = text.length): number {
  const c = text[at];
  if (c !== 'h' && c !== 'H' && c !== 'w' && c !== 'W') return 0;
  const head = text.slice(at, Math.min(end, at + 9)).join('');
  const start = STARTS.exec(head);
  if (!start) return 0;
  const before = text[at - 1] ?? '';
  // Elsewhere (after "=", a quote...) the renderer links it only after reading escapes and entities: ordinary text here.
  if (start[0].length === 4 ? before !== '' && !/[ \t\n(*_~\][]/.test(before) : /[A-Za-z]/.test(before)) return 0;
  let stop = at, open = 0;
  while (stop < end && !/\s/.test(text[stop]) && !(text[stop] === ']' && (text[stop + 1] === '(' || text[stop + 1] === '['))) {
    open += text[stop] === '(' ? 1 : text[stop] === ')' ? -1 : 0;
    stop++;
  }
  for (;;) {
    const entity = text[stop - 1] === ';' ? /&[a-z0-9]+;$/i.exec(text.slice(Math.max(at, stop - 12), stop).join('')) : null;
    if (entity) { stop -= entity[0].length; continue; }
    if (stop > at && TRAILING.test(text[stop - 1])) { stop--; continue; }
    // So is a ")" that nothing in the address opened.
    if (stop > at && text[stop - 1] === ')' && open < 0) { stop--; open++; continue; }
    break;
  }
  let host = '';
  for (let i = at + (start[0].length === 4 ? 0 : start[0].length); i < stop && /[\p{L}\p{N}._-]/u.test(text[i]); i++) host += text[i];
  if (host.split('.').slice(-2).some((part) => part.includes('_'))) return 0;
  return stop - at;
}
/**
 * Would a "<" be read as part of a bare address? The site stores it as "&lt;" before rendering, and inside an address
 * that shows letter for letter: "https://x.org/a<b" reads "a&lt;b". (One at the very end is left out of the address.)
 */
function takesAngle(text: readonly string[]): boolean {
  if (!text.includes('<')) return false;
  const sent = Array.from(text.join('').replace(/</g, '&lt;'));
  for (let i = 0; i < sent.length; i++) {
    const length = addressLength(sent, i);
    if (!length) continue;
    if (sent.slice(i, i + length).join('').includes('&lt;')) return true;
    i += length - 1;
  }
  return false;
}
/**
 * For each character: 1 inside a bare address, 2 the punctuation (or "]") that directly follows one, where a backslash
 * would become part of the address. 0 elsewhere. One pass.
 */
function inAddress(text: readonly string[]): Uint8Array {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) {
    const length = addressLength(text, i);
    if (!length) continue;
    out.fill(1, i, i + length);
    let k = i + length;
    while (k < text.length && (TRAILING.test(text[k]) || text[k] === ')' || text[k] === '(' && text[k - 1] === ']' || text[k] === '[' && text[k - 1] === ']')) out[k++] = 2;
    i = k - 1;
  }
  return out;
}

const chars = (s: string) => Array.from(s);
const isSpace = (c: string | undefined) => c === undefined || SPACE.test(c);
const isPunct = (c: string | undefined) => c !== undefined && PUNCT.test(c);
const leftFlanking = (before: string | undefined, after: string | undefined) => !isSpace(after) && (!isPunct(after) || isSpace(before) || isPunct(before));
const rightFlanking = (before: string | undefined, after: string | undefined) => !isSpace(before) && (!isPunct(before) || isSpace(after) || isPunct(after));
const canOpen = (ch: string, before?: string, after?: string) => leftFlanking(before, after) && (ch === '*' || !rightFlanking(before, after) || isPunct(before));
const canClose = (ch: string, before?: string, after?: string) => rightFlanking(before, after) && (ch === '*' || !leftFlanking(before, after) || isPunct(after));

/**
 * Which character of a line would start a Markdown block (a heading, list, quote, rule, table...) if written plainly:
 * its index in the line, or -1. `line` is the visible characters.
 */
export function blockStarter(line: string): number {
  if (/^#{1,6}(?:[ \t]|$)/.test(line) || line.startsWith('>')) return 0;
  if (/^[-+*](?:[ \t]|$)/.test(line)) return 0;
  if (/^(?:=+|-+)[ \t]*$/.test(line) || /^([-_*])(?:[ \t]*\1){2,}[ \t]*$/.test(line)) return 0;
  if (/^[|:\- \t]*-[|:\- \t]*$/.test(line)) return 0;
  if (line.startsWith('|')) return 0;
  const ordered = /^(\d{1,9})[.)](?:[ \t]|$)/.exec(line);
  return ordered ? ordered[1].length : -1;
}

// ---------------------------------------------------------------- reading

interface Open { ch: string; len: number; from: number }

/** One paragraph's source (no blank lines) to cells, or null. */
function parseInline(source: string): Cell[] | null {
  if (/[\u0000-\u0008\u000B-\u001F\u007f\u2028\u2029]/.test(source)) return null;
  const lines = source.split('\n');
  const src: string[] = [];
  const hard = new Map<number, string>(); // index in src of a newline that is a hard break
  for (const [n, line] of lines.entries()) {
    const last = n === lines.length - 1;
    let text = line;
    let br = '';
    if (!last) {
      const spaces = / {2,}$/.exec(text);
      const slashes = /\\+$/.exec(text);
      if (spaces) { br = spaces[0]; text = text.slice(0, -br.length); }
      else if (slashes && slashes[0].length % 2) { br = '\\'; text = text.slice(0, -1); }
    }
    if (/^[ \t]|[ \t]$/.test(text)) return null; // the renderer drops these spaces
    if (br && !text) return null;
    // A definition line ([x]: address) disappears from the page.
    if (/^\[[^\]]*\]:/.test(text)) return null;
    for (const c of text) src.push(c);
    if (!last) { if (br) hard.set(src.length, br); src.push('\n'); }
  }

  // What the page would show is not what was written: shown as readers see it, never typed into.
  if (takesAngle(src)) return null;
  const cells: Cell[] = [];
  const bare = new Set<Cell>(); // characters of bare addresses and what ends them: not brackets that could make a link
  const marks: Open[] = [];
  let link: { a: Link; end: number; after: number; depth: number } | null = null;
  const push = (cell: Cell) => { if (link) cell.a = link.a; cells.push(cell); };
  const apply = (from: number, len: number, ch: string) => {
    for (let k = from; k < cells.length; k++) {
      if (len === 2) { if (cells[k].b) return false; cells[k].b = (ch + ch) as Bold; }
      else { if (cells[k].i) return false; cells[k].i = ch as Italic; }
    }
    return cells.length > from;
  };
  let rawBrackets = false;
  let open = 0; // bare "[" not yet closed: an address inside one is read as ordinary text

  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (link && i === link.end) {
      if (marks.length !== link.depth) return null;
      i = link.after - 1;
      link = null;
      continue;
    }
    if (c === '\n') { push({ c: '\n', ...(hard.has(i) ? { br: hard.get(i) } : {}) }); continue; }
    const length = link || open > 0 ? 0 : addressLength(src, i);
    if (length) {
      // With a backtick in it the renderer may read code there: refused.
      if (src.slice(i, i + length).includes('`')) return null;
      for (let k = i; k < i + length; k++) { const cell = { c: src[k], s: src[k] }; push(cell); bare.add(cell); }
      // A "]" right after an address is written bare.
      for (i += length; src[i] === ']'; i++) { const cell = { c: ']', s: ']' }; push(cell); bare.add(cell); }
      i--;
      continue;
    }
    if (c === '\\') {
      const next = src[i + 1];
      if (next !== undefined && ASCII_PUNCT.test(next)) { push({ c: next, s: `\\${next}` }); i++; continue; }
      return null;
    }
    if (c === '&') {
      const m = /^&(?:#\d+|#x[0-9a-f]+|[a-z][a-z0-9]*);/i.exec(src.slice(i, i + 12).join(''));
      if (m) {
        if (!Object.hasOwn(ENTITY, m[0])) return null;
        push({ c: ENTITY[m[0]], s: m[0] });
        i += m[0].length - 1;
        continue;
      }
      push({ c });
      continue;
    }
    if (c === '`') return null;
    if (c === '*' || c === '~' || (c === '_' && !(ALNUM.test(src[i - 1] ?? '') && ALNUM.test(src[i + 1] ?? '')))) {
      let run = 1;
      while (src[i + run] === c) run++;
      const before = src[i - 1], after = src[i + run];
      // A tilde that could open strikethrough is refused; one that can't is only a tilde.
      if (c === '~') {
        if (leftFlanking(before, after)) return null;
        for (let k = 0; k < run; k++) push({ c, s: c });
        i += run - 1;
        continue;
      }
      if (run > 3) return null;
      let left = run;
      if (canClose(c, before, after)) {
        while (left && marks.length && marks[marks.length - 1].ch === c) {
          const top = marks[marks.length - 1];
          if (top.len === 3) {
            // `***` opened both: whichever closes first is the inner one.
            if (left === 3) { if (!apply(top.from, 1, c) || !apply(top.from, 2, c)) return null; marks.pop(); left = 0; }
            else { if (!apply(top.from, left, c)) return null; top.len = 3 - left; left = 0; }
          } else if (left >= top.len) {
            if (!apply(top.from, top.len, c)) return null;
            marks.pop();
            left -= top.len;
          } else break; // too short to close what is open: it opens something inside
        }
      }
      if (left) {
        if (left !== run) { if (!canOpen(c, before, after)) return null; return null; }
        // A run that can't open anything is only characters.
        if (!canOpen(c, before, after)) for (let k = 0; k < run; k++) push({ c, s: c });
        else {
          if (link) link.a.inner = true;
          marks.push({ ch: c, len: left, from: cells.length });
        }
      }
      i += run - 1;
      continue;
    }
    if (c === '[' && !link) {
      const found = linkAt(src, i);
      if (found) {
        link = { a: { href: found.href }, end: found.end, after: found.after, depth: marks.length };
        if (found.end === i + 1) return null;
        continue;
      }
      if (src[i - 1] === '!') return null;
      rawBrackets = true;
      open++;
      push({ c, s: c });
      continue;
    }
    if (c === '[' || c === ']') { rawBrackets = true; open += c === '[' ? 1 : -1; push({ c, s: c }); continue; }
    push({ c });
  }
  if (marks.length || link) return null;
  // Brackets written without a backslash are text only while nothing could turn them into a link or a footnote.
  if (rawBrackets && /\]\(|\]\[|\[\^|\]:/.test(cells.filter((cell) => (!cell.s || cell.s === cell.c) && !cell.a && !bare.has(cell)).map((cell) => cell.c).join(''))) return null;
  // No line may read as a block of its own.
  let lineStart = 0;
  for (let k = 0; k <= cells.length; k++) {
    if (k < cells.length && cells[k].c !== '\n') continue;
    if (k > lineStart) {
      const first = cells[lineStart];
      const escaped = (cell?: Cell) => !!cell?.s && cell.s !== cell.c;
      if (!escaped(first) && !first.b && !first.i && !first.a) {
        let line = '';
        for (let n = lineStart; n < k; n++) line += cells[n].c;
        const at = blockStarter(line);
        if (at >= 0 && !escaped(cells[lineStart + at])) return null;
      }
    }
    lineStart = k + 1;
  }
  return cells;
}

/** `[text](address)` starting at `open`: where the text ends and the link ends, or null. */
function linkAt(src: string[], open: number): { href: string; end: number; after: number } | null {
  if (src[open - 1] === '!') return null;
  let depth = 0;
  for (let i = open + 1; i < src.length; i++) {
    if (src[i] === '\\') { i++; continue; }
    if (src[i] === '[') depth++;
    else if (src[i] === ']') {
      if (depth) { depth--; continue; }
      if (src[i + 1] !== '(') return null;
      const rest = src.slice(i + 2, i + 2100);
      const close = rest.indexOf(')');
      if (close < 0) return null;
      const href = rest.slice(0, close).join('');
      // The renderer decodes an entity in an address, so one is never accepted.
      if (!isLinkUrl(href) || /&(?:#\d+|#x[0-9a-f]+|[a-z][a-z0-9]*);/i.test(href)) return null;
      return { href, end: i, after: i + 3 + close };
    }
  }
  return null;
}

function parseParagraph(part: string): Para | null {
  const lead = /^\n*/.exec(part)![0];
  const trail = lead.length === part.length ? '' : /\n*$/.exec(part)![0];
  const body = part.slice(lead.length, part.length - trail.length);
  const cells = parseInline(body);
  if (!cells) return null;
  return { cells, ...(lead ? { lead } : {}), ...(trail ? { trail } : {}) };
}

const parsed = new Map<string, Para[] | null>();
const copy = (paras: Para[]): Para[] => {
  const links = new Map<Link, Link>();
  return paras.map((p) => ({ ...p, cells: p.cells.map((x) => {
    if (!x.a) return { ...x };
    let a = links.get(x.a);
    if (!a) links.set(x.a, a = { ...x.a });
    return { ...x, a };
  }) }));
};
/** True when the canvas can type into this text. Cheaper than `parseRich` where the characters aren't wanted. */
export function isRich(text: string): boolean {
  if (!parsed.has(text)) parseRich(text);
  return parsed.get(text) !== null;
}

/** The whole module text, or null when the canvas must not edit it in place. */
export function parseRich(text: string): Para[] | null {
  let found = parsed.get(text);
  if (found === undefined) {
    if (parsed.size > 400) parsed.clear();
    parsed.set(text, found = parseText(text));
  }
  return found && copy(found);
}

function parseText(text: string): Para[] | null {
  if (text.length > MAX_TEXT || text.includes('\r')) return null;
  const paras: Para[] = [];
  for (const part of text.split('\n\n')) {
    const para = parseParagraph(part);
    if (!para) return null;
    paras.push(para);
  }
  return serializeRich(paras) === text ? paras : null;
}

// ---------------------------------------------------------------- writing

/** How a paragraph is written: as a person would; with no remembered source forms; with every mark escaped. */
type Mode = 'kept' | 'canonical' | 'escaped';
interface Ctx {
  cells: Cell[];
  out: string[];
  italic: Italic | null;
  mode: Mode;
  /** Per character: bare address (see inAddress), and for the line it is in, its ends and the character that would start a block. */
  address: Uint8Array;
  lines: { from: number; to: number; starter: number }[];
}

/** The text of one plain character, escaped when written plainly it would mean something. */
function writeChar(ctx: Ctx, k: number): string {
  const { cells } = ctx;
  const cell = cells[k];
  const c = cell.c;
  // Every mark with a backslash: nothing can mean anything. "<" alone is left, as the site escapes it itself.
  if (ctx.mode === 'escaped') return c !== '<' && ASCII_PUNCT.test(c) ? `\\${c}` : c;
  if (cell.s !== undefined && ctx.mode === 'kept') return cell.s;
  // In and right after a bare address a backslash would be part of the address.
  if (ctx.address[k]) return c;
  const prev = cells[k - 1]?.c, next = cells[k + 1]?.c;
  if (c === '&') {
    let rest = '';
    for (let n = k; n < cells.length && n < k + 34 && cells[n].c !== '\n'; n++) rest += cells[n].c;
    return /^&(?:#\d+|#x[0-9a-f]+|[a-z][a-z0-9]*);/i.test(rest) ? '\\&' : '&';
  }
  if (c === '\\' || c === '*' || c === '`' || c === '[' || c === ']' || c === '~') return `\\${c}`;
  if (c === '_') return ALNUM.test(prev ?? '') && ALNUM.test(next ?? '') ? c : '\\_';
  if (c === '!' && cells[k + 1]?.a && !cell.a) return '\\!';
  if (ASCII_PUNCT.test(c)) {
    const line = ctx.lines[k];
    if (line.starter === k && !cells[line.from].b && !cells[line.from].i && !cells[line.from].a) return `\\${c}`;
  }
  return c;
}

/** Is there a web address, or the start of one, in the unbroken run before `k`? */
function afterAddress(cells: readonly Cell[], k: number): boolean {
  let run = '';
  for (let i = k - 1; i >= 0 && !/\s/.test(cells[i].c) && run.length < 2048; i--) run = cells[i].c + run;
  return /https?:\/\/|www\./i.test(run);
}

/** Cells `from`..`to`, wrapping links, bold and italic as nested as they overlap. */
function emit(ctx: Ctx, from: number, to: number, open: { b: boolean; i: boolean; a: boolean }): void {
  const { cells } = ctx;
  let k = from;
  while (k < to) {
    const cell = cells[k];
    const wantB = !open.b && !!cell.b, wantI = !open.i && !!cell.i, wantA = !open.a && !!cell.a;
    if (!wantB && !wantI && !wantA) {
      // After a bare address a backslash would join it: two spaces make the same break.
      if (cell.c === '\n') ctx.out.push(cell.br === undefined ? '\n' : `${cell.br === '\\' && afterAddress(cells, k) ? '  ' : cell.br}\n`);
      else ctx.out.push(writeChar(ctx, k));
      k++;
      continue;
    }
    const run = (key: 'a' | 'b' | 'i') => {
      let n = k;
      while (n < to && cells[n][key] === cell[key]) n++;
      // A link is never cut in two: a format that stops inside one stops before it, and goes on inside.
      if (key !== 'a' && !open.a && n < to && cells[n].a && cells[n - 1].a === cells[n].a) {
        let start = n;
        while (start > k && cells[start - 1].a === cells[n].a) start--;
        if (start > k) n = start;
      }
      return n;
    };
    const endA = wantA ? run('a') : -1, endB = wantB ? run('b') : -1, endI = wantI ? run('i') : -1;
    const end = Math.max(endA, endB, endI);
    // The longest wraps the others. On a tie italic is outside bold, and both outside a link unless it was written inside.
    const key: 'a' | 'b' | 'i' = endA === end && (cell.a!.inner || endB < end && endI < end) ? 'a' : endI === end ? 'i' : 'b';
    if (key === 'a') {
      ctx.out.push('[');
      emit(ctx, k, end, { ...open, a: true });
      ctx.out.push(`](${cell.a!.href})`);
      k = end;
      continue;
    }
    const delim: string = key === 'b' ? cell.b! : ctx.italic ?? cell.i!;
    // Delimiters only count beside the right characters: spaces, and punctuation that would hide them, stay outside.
    let a = k, z = end;
    const ch = delim[0];
    // What will stand beside a delimiter in the text: a link puts its brackets there.
    const linkStarts = (n: number) => !!cells[n]?.a && cells[n].a !== cells[n - 1]?.a;
    const linkEnds = (n: number) => !!cells[n]?.a && cells[n].a !== cells[n + 1]?.a;
    const before = () => (open.a && a === from ? '[' : linkEnds(a - 1) && !open.a ? ')' : cells[a - 1]?.c);
    const after = () => (open.a && z === to ? ']' : linkStarts(z) && !open.a ? '[' : cells[z]?.c);
    const inner = () => (!open.a && linkStarts(a) ? '[' : cells[a].c);
    const last = () => (!open.a && linkEnds(z - 1) ? ')' : cells[z - 1].c);
    while (a < z && (isSpace(inner()) || !canOpen(ch, before(), inner()) && isPunct(inner()))) a++;
    while (z > a && (isSpace(last()) || !canClose(ch, last(), after()) && isPunct(last()))) z--;
    const plain = (x: number, y: number) => {
      const saved = cells.slice(x, y);
      for (let n = x; n < y; n++) cells[n] = { ...cells[n], ...(key === 'b' ? { b: undefined } : { i: undefined }) };
      emit(ctx, x, y, open);
      for (let n = x; n < y; n++) cells[n] = saved[n - x];
    };
    plain(k, a);
    if (z > a) {
      ctx.out.push(delim);
      emit(ctx, a, z, { ...open, [key]: true });
      ctx.out.push(delim);
    }
    plain(z, end);
    k = end;
  }
}

const blank = (cell: Cell | undefined) => !!cell && (cell.c === ' ' || cell.c === '\t') && (cell.s === undefined || cell.s === ' ');

/**
 * Which characters are written: the page drops spaces at either end of a paragraph and of a line, and a break with
 * nothing around it. The new editor also uses this to say where in the stored text the caret is.
 */
export function kept(cells: readonly Cell[]): boolean[] {
  const keep = cells.map(() => true);
  // Blank runs that touch a line end or either end of the paragraph.
  for (let i = 0; i < cells.length;) {
    if (!blank(cells[i])) { i++; continue; }
    let j = i;
    while (j < cells.length && blank(cells[j])) j++;
    if (i === 0 || j === cells.length || cells[i - 1].c === '\n' || cells[j].c === '\n') keep.fill(false, i, j);
    i = j;
  }
  // Breaks at the start, at the end, and after another break.
  let seen = false, lastBreak = false;
  for (let i = 0; i < cells.length; i++) {
    if (!keep[i]) continue;
    if (cells[i].c === '\n') { if (!seen || lastBreak) keep[i] = false; else lastBreak = true; }
    else { seen = true; lastBreak = false; }
  }
  for (let i = cells.length - 1; i >= 0; i--) {
    if (!keep[i]) continue;
    if (cells[i].c !== '\n') break;
    keep[i] = false;
  }
  return keep;
}

function writeParagraph(para: Para, italic: Italic | null, mode: Mode): string {
  const keep = kept(para.cells);
  const cells = para.cells.filter((_, i) => keep[i]);
  const text = cells.map((cell) => cell.c);
  const address = inAddress(text);
  for (let i = 0; i < cells.length; i++) if (cells[i].a) address[i] = 0; // inside a link everything is escaped as usual
  const lines: Ctx['lines'] = new Array(cells.length);
  for (let from = 0; from < cells.length;) {
    let to = from;
    while (to < cells.length && text[to] !== '\n') to++;
    const at = blockStarter(text.slice(from, to).join(''));
    const line = { from, to, starter: at < 0 ? -1 : from + at };
    for (let i = from; i <= to && i < cells.length; i++) lines[i] = line;
    from = to + 1;
  }
  const ctx: Ctx = { cells, out: [], italic, mode, address, lines };
  emit(ctx, 0, cells.length, { b: false, i: false, a: false });
  return `${para.lead ?? ''}${ctx.out.join('')}${para.trail ?? ''}`;
}

export function serializeRich(paras: readonly Para[]): string {
  return paras.map((p) => writeParagraph(p, null, 'kept')).join('\n\n');
}

/** What a reader would see of a paragraph's cells, for comparing: spaces the page drops are left out. */
export function shape(cells: readonly Cell[]): string {
  const out: string[] = [];
  let link: Link | undefined;
  let n = 0;
  for (const cell of cells) {
    if (cell.a !== link) { link = cell.a; if (link) n++; }
    const space = cell.c === ' ' || cell.c === '\t';
    const mark = `${!space && cell.b ? 'b' : ''}${!space && cell.i ? 'i' : ''}${cell.a ? `a${n}:${cell.a.href}` : ''}`;
    out.push(`${cell.br !== undefined ? 'BR' : cell.c}\u0001${cell.c === '\n' ? '' : mark}`);
  }
  while (out.length && /^[ \t\n]\u0001|^BR/.test(out[out.length - 1])) out.pop();
  while (out.length && /^[ \t\n]\u0001|^BR/.test(out[0])) out.shift();
  return out.join('\u0002');
}

export interface Written {
  text: string;
  /** True when some bold, italic or link could not be written as Markdown and was left as plain text. */
  simplified: boolean;
}

/** Characters no stored text holds (the server strips them): line separators become spaces, controls go. */
function cleanCells(cells: readonly Cell[]): Cell[] {
  const out: Cell[] = [];
  for (const cell of cells) {
    if (/[\r\u2028\u2029]/.test(cell.c)) out.push({ ...cell, c: ' ', s: undefined });
    else if (!/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007f]/.test(cell.c)) out.push(cell);
  }
  return out;
}

const written = new Map<string, Written>(); // one paragraph, as it was written last: typing elsewhere costs nothing

/**
 * Markdown for what is on the screen. Whatever is typed, the result reads back as the same characters and can be typed
 * into again: the last form tried, every mark escaped and no formats, always can. If a mix of formats can't be written
 * so the page would show it (each try is checked by reading it back), the format gives way and `simplified` says so.
 */
function writeOne(para: Para): Written {
  const cells = cleanCells(para.cells);
  const key = JSON.stringify([para.lead, para.trail, cells.map((x) => [x.c, x.b, x.i, x.a?.href, x.a?.inner, x.s, x.br])]);
  const known = written.get(key);
  if (known) return known;
  const source = { ...para, cells };
  const want = shape(cells);
  const words = (list: readonly Cell[]) => { const keep = kept(list); return list.filter((_, i) => keep[i]).map((x) => x.c).join(''); };
  const formats = cells.some((x) => x.b || x.i || x.a);
  // What a form reads back as, when the reading writes the same text again (or it could not be typed into later).
  const read = (text: string): Para | null => {
    const back = parseParagraph(text);
    return back && writeParagraph(back, null, 'kept') === text ? back : null;
  };
  // A bare address with a format starting or ending inside it, or a backtick in it, is read by the renderer in its own
  // way: only the form that escapes every mark (which also stops it being read as a bare address) is safe there.
  const chars = cells.map((x) => x.c);
  // A "<" that the address before it would swallow: every mark escaped, so there is no address and "<" reads as "<".
  let odd = takesAngle(chars);
  for (let i = 0; i < chars.length && !odd; i++) {
    const length = addressLength(chars, i);
    if (!length) continue;
    for (let k = i; k < i + length; k++) if (chars[k] === '`' || cells[k].b !== cells[i].b || cells[k].i !== cells[i].i || cells[k].a !== cells[i].a) { odd = true; break; }
    i += length - 1;
  }
  let result: Written | null = null;
  for (const [italic, mode] of [[null, 'kept'], [null, 'canonical'], ['_', 'canonical'], [null, 'escaped'], ['_', 'escaped']] as [Italic | null, Mode][]) {
    if (odd && mode !== 'escaped') continue;
    const text = writeParagraph(source, italic, mode);
    const back = read(text);
    if (back && shape(back.cells) === want) { result = { text, simplified: false }; break; }
  }
  // A format can't be held: the words first, then as much format as reads back.
  if (!result) {
    for (const [italic, mode] of [[null, 'canonical'], ['_', 'canonical'], [null, 'escaped']] as [Italic | null, Mode][]) {
      if (odd && mode !== 'escaped') continue;
      const text = writeParagraph(source, italic, mode);
      const back = read(text);
      if (back && words(back.cells) === words(cells)) { result = { text, simplified: formats && shape(back.cells) !== want }; break; }
    }
  }
  if (!result) {
    const plain = { ...para, cells: cells.map(({ c, br }) => ({ c, br })) };
    let text = writeParagraph(plain, null, odd ? 'escaped' : 'canonical');
    const back = read(text);
    // Every mark escaped: nothing in this can be read as anything but itself.
    if (!back || words(back.cells) !== words(cells)) text = writeParagraph(plain, null, 'escaped');
    result = { text, simplified: formats };
  }
  if (written.size > 600) written.clear();
  written.set(key, result);
  return result;
}

export function writeRich(paras: readonly Para[]): Written {
  const each = paras.map(writeOne);
  return { text: each.map((w) => w.text).join('\n\n'), simplified: each.some((w) => w.simplified) };
}
