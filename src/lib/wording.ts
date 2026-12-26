// Preferred wording (issue #260): finds the listed words in a draft. It only finds: nothing here changes text by itself.
// Pure, used in the browser. Whole words only; never inside links, addresses, code, quotations or the names of people
// and churches; when in doubt a word is left out. One pass over the words of the text, so long stories stay quick.
import type { Pair } from './style-guide';

export interface Match { start: number; end: number; found: string; write: string; why: string; instead: string }

const WORD = /[\p{L}\p{M}\p{N}]+/gu;
const IN_WORD = /[\p{L}\p{M}\p{N}_]/u;
const capital = (v: string) => v.replace(/^\p{Ll}/u, (c) => c.toUpperCase());
const isCapital = (v: string) => /^\p{Lu}/u.test(v);

/** True for every character that must be left alone. */
function protectedMask(text: string, markdown: boolean): Uint8Array {
  const mask = new Uint8Array(text.length);
  const hide = (from: number, to: number) => { mask.fill(1, from, to); };
  // Addresses: any unbroken run that looks like one.
  for (const m of text.matchAll(/\S+/g)) if (/:\/\/|www\.|@|\p{L}\.(?:org|com|net|edu|info)\b|^\/\S/iu.test(m[0])) hide(m.index, m.index + m[0].length);
  // Quotations: from an opening mark to its partner, or to the end of the paragraph when there is none.
  const CLOSE: Record<string, string> = { '“': '”', '"': '"', '«': '»', '‘': '’' };
  let open = '', from = 0;
  for (let i = 0; i <= text.length; i++) {
    const c = text[i];
    if (open && (i === text.length || (c === '\n' && /^[ \t]*\n/.test(text.slice(i + 1, i + 80))))) { hide(from, i); open = ''; }
    else if (open) { if (c === open && !(open === '’' && IN_WORD.test(text[i + 1] ?? ''))) { hide(from, i + 1); open = ''; } }
    else if (c !== undefined && CLOSE[c]) { open = CLOSE[c]; from = i; }
  }
  if (!markdown) return mask;
  // Line by line: quoted lines (and what runs on from them), and code.
  let at = 0, fence = false, quoted = false;
  for (const line of text.split('\n')) {
    const fenced = /^\s{0,3}(```|~~~)/.test(line);
    quoted = !!line.trim() && (quoted || /^\s{0,3}>/.test(line));
    if (fence || fenced || quoted || /^(?: {4}|\t)/.test(line)) hide(at, at + line.length);
    if (fenced) fence = !fence;
    at += line.length + 1;
  }
  // Inline code, {{photo}} lines, <addresses>, and everything in square brackets with the address after it. A pair of
  // brackets alone may be a link too (its address can stand anywhere in the story), so those words are left alone as well.
  const lineEnd = (i: number) => { const n = text.indexOf('\n', i); return n < 0 ? text.length : n; };
  const brackets: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '\\') i++;
    else if (c === '\n') { if (text[i + 1] === '\n') brackets.length = 0; }
    else if (c === '`') {
      // Code ends at a run of as many marks; one that never ends hides the rest of its paragraph.
      const run = (k: number) => { let n = k; while (text[n] === '`') n++; return n; };
      const size = run(i) - i;
      let at = i + size;
      while (at < text.length && !(text[at] === '\n' && text[at + 1] === '\n')) {
        if (text[at] !== '`') { at++; continue; }
        const end = run(at), closes = end - at === size;
        at = end;
        if (closes) break;
      }
      hide(i, at); i = at - 1;
    } else if (c === '{' && text[i + 1] === '{') { const n = text.indexOf('}}', i), end = n < 0 ? text.length : n + 2; hide(i, end); i = end - 1; }
    else if (c === '<') { const m = /^<[^<>\n]{0,500}>/.exec(text.slice(i, i + 502)); if (m) { hide(i, i + m[0].length); i += m[0].length - 1; } }
    else if (c === '[') brackets.push(i);
    else if (c === ']') {
      const begin = brackets.pop();
      if (begin === undefined) continue;
      const next = text[i + 1], stop = lineEnd(i);
      let end = i + 1;
      if (next === ':') end = stop;
      else if (next === '(' || next === '[') {
        // To the bracket that closes it; a line that never does is left alone to its end.
        const shut = next === '(' ? ')' : ']';
        let depth = 0;
        for (end = i + 1; end < stop; end++) {
          if (text[end] === '\\') end++;
          else if (text[end] === next) depth++;
          else if (text[end] === shut && --depth === 0) { end++; break; }
        }
        end = Math.min(end, stop);
      }
      hide(begin, end);
      i = end - 1;
    }
  }
  return mask;
}

/** What stands between two words: any run of space on one paragraph reads as one space, anything else as it is. */
const gapOf = (v: string) => (/^(?:[^\S\n]+(?:\n[^\S\n]*)?|\n[^\S\n]*)$/.test(v) ? ' ' : v);
interface Phrase { words: string[]; low: string[]; gaps: string[]; tail: string }
/** A listed term cut into words once, or null when it can never be found (it does not start with a letter or a figure). */
function phraseOf(v: string): Phrase | null {
  const found = [...v.trim().matchAll(WORD)];
  if (!found.length || found[0].index !== 0) return null;
  const end = (m: RegExpMatchArray) => m.index! + m[0].length;
  return { words: found.map((m) => m[0]), low: found.map((m) => m[0].toLowerCase()), gaps: found.slice(1).map((m, i) => gapOf(v.trim().slice(end(found[i]), m.index))), tail: v.trim().slice(end(found.at(-1)!)) };
}

/** The words of a text, ready to be compared. */
class Words {
  text: string; all: RegExpMatchArray[]; low: string[]; gaps: (string | undefined)[];
  constructor(text: string) {
    this.text = text;
    this.all = [...text.matchAll(WORD)];
    this.low = this.all.map((m) => m[0].toLowerCase());
    this.gaps = [];
  }
  gap(i: number) { return (this.gaps[i] ??= gapOf(this.text.slice(this.all[i].index! + this.all[i][0].length, this.all[i + 1].index))); }
  /** Where `p` ends when it stands as whole words from word `i`, or -1. */
  end(i: number, p: Phrase, exact: boolean): number {
    const n = p.words.length, { all, low, text } = this;
    if (i + n > all.length) return -1;
    for (let k = 0; k < n; k++) if (low[i + k] !== p.low[k] || (exact && all[i + k][0] !== p.words[k])) return -1;
    for (let k = 0; k < n - 1; k++) if (this.gap(i + k) !== p.gaps[k]) return -1;
    const start = all[i].index!, close = all[i + n - 1].index! + all[i + n - 1][0].length, at = close + p.tail.length;
    if (p.tail && !text.startsWith(p.tail, close)) return -1;
    const before = text[start - 1] ?? '', after = text[at] ?? '';
    // A letter joined by a hyphen or an apostrophe makes another word; a possessive "’s" does not.
    if (IN_WORD.test(before) || (/['’-]/.test(before) && IN_WORD.test(text[start - 2] ?? ''))) return -1;
    if (IN_WORD.test(after) || (after === '-' && IN_WORD.test(text[at + 1] ?? ''))) return -1;
    if (/['’]/.test(after) && IN_WORD.test(text[at + 1] ?? '') && !(/s/i.test(text[at + 1]) && !IN_WORD.test(text[at + 2] ?? ''))) return -1;
    return at;
  }
}

/** Every place `phrase` stands in `text` as whole words, written just so: how "Show" finds the same one on a drawn page. */
export function occurrences(text: string, phrase: string): [number, number][] {
  const p = phraseOf(phrase), words = new Words(text), out: [number, number][] = [];
  if (p) for (let i = 0; i < words.all.length; i++) { const end = words.end(i, p, true); if (end >= 0) out.push([words.all[i].index!, end]); }
  return out;
}

/** The listed terms by their first word, without those holding a word the text does not have. */
function index<T>(list: T[], of: (v: T) => string, words: Words): Map<string, { v: T; p: Phrase }[]> {
  const has = new Set(words.low), map = new Map<string, { v: T; p: Phrase }[]>();
  for (const v of list) {
    const p = phraseOf(of(v));
    if (!p || !p.low.every((w) => has.has(w))) continue;
    const same = map.get(p.low[0]);
    if (same) same.push({ v, p }); else map.set(p.low[0], [{ v, p }]);
  }
  return map;
}

/**
 * The words of `text` the list would write differently. A term written all in small letters is found however it is
 * capitalised, except where it looks like part of a name; a term with a capital is found only as written.
 */
export function findWording(text: string, pairs: Pair[], names: string[] = [], markdown = false): Match[] {
  if (!pairs.length || !text) return [];
  const mask = protectedMask(text, markdown);
  const words = new Words(text);
  const byName = index(names, (n) => n, words);
  const byWord = index([...pairs].sort((a, b) => b.instead.length - a.instead.length), (p) => p.instead, words);
  for (const [i, m] of words.all.entries()) {
    let end = -1;
    for (const { p } of byName.get(words.low[i]) ?? []) end = Math.max(end, words.end(i, p, false));
    if (end >= 0) mask.fill(1, m.index, end);
  }
  const out: Match[] = [];
  let taken = 0;
  for (const [i, m] of words.all.entries()) {
    const start = m.index!;
    if (start < taken) continue;
    for (const { v: pair, p } of byWord.get(words.low[i]) ?? []) {
      const small = pair.instead === pair.instead.toLowerCase();
      const end = words.end(i, p, !small);
      if (end < 0 || mask.subarray(start, end).includes(1)) continue;
      const found = text.slice(start, end);
      if (found === pair.write || (small && found === capital(pair.write))) continue;
      // The words already read as they should ("church family" for "church").
      const inside = pair.write.toLowerCase().indexOf(pair.instead.toLowerCase());
      if (inside >= 0 && text.slice(start - inside, start - inside + pair.write.length).toLowerCase() === pair.write.toLowerCase() && pair.write.length > found.length) continue;
      if (small && isCapital(found)) {
        // Capitalised beside another capital, in the same sentence: most likely a name ("Young Adults", "Grace Church").
        const next = words.all[i + p.words.length], prev = words.all[i - 1];
        const beside = (other: RegExpMatchArray | undefined, gap: string) => !!other && /^[ \t]+$/.test(gap) && isCapital(other[0]);
        if (beside(next, next ? text.slice(end, next.index) : '') || beside(prev, prev ? text.slice(prev.index! + prev[0].length, start) : '')) continue;
      }
      out.push({ start, end, found, write: small && isCapital(found) ? capital(pair.write) : pair.write, why: pair.why, instead: pair.instead });
      taken = end;
      break;
    }
  }
  return out;
}

/** May this word take the place of text[start, end) in Markdown, without the site reading it as anything but words? */
export function inertInMarkdown(text: string, start: number, write: string, end = start): boolean {
  if (/[\\`*_[\]<>#&~|{}]|:\/\/|www\./i.test(write)) return false;
  // Beside a mark for bold or italic, only a letter or a figure leaves the mark working.
  if (/[*_]/.test(text[start - 1] ?? '') && !IN_WORD.test(write[0] ?? '')) return false;
  if (/[*_]/.test(text[end] ?? '') && !IN_WORD.test(write.at(-1) ?? '')) return false;
  // At the start of a line, of a quoted line or of a list item, "10." or "-" would begin a list.
  const line = text.slice(text.lastIndexOf('\n', start - 1) + 1, start);
  const begins = line.trim().split(/\s+/).every((w) => /^(?:|>+|[-+*]|\d{1,9}[.)])$/.test(w));
  return !(begins && /^\s*(?:[-+=]|\d{1,9}[.)])/.test(write + text.slice(end, end + 12)));
}
