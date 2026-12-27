// Scroll scenes (issue #274): the story's rendered text shared out among its photos, in order. Pure. The text is split only
// between top-level elements, so every word appears once and in its place.
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);

/** The top-level pieces of the server's own HTML. Text outside an element stays with its neighbours. */
export function topLevel(html: string): string[] {
  const out: string[] = [];
  let depth = 0, from = 0;
  const tag = /<!--[\s\S]*?-->|<(\/?)([a-zA-Z][\w:-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g;
  for (let m; (m = tag.exec(html));) {
    const name = m[2]?.toLowerCase();
    if (!name) continue;
    if (m[1]) depth = Math.max(0, depth - 1);
    else if (!VOID.has(name) && !m[3].endsWith('/')) { depth++; continue; }
    if (depth === 0) {
      out.push(html.slice(from, tag.lastIndex));
      from = tag.lastIndex;
    }
  }
  const rest = html.slice(from);
  if (rest.trim()) out.push(rest);
  return out.filter((p) => p.trim());
}

const length = (piece: string): number => piece.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim().length + 40;
const isHeading = (piece: string): boolean => /^\s*(?:<div class="story-module[^"]*"[^>]*>\s*)?<h[1-6][\s>]/.test(piece);

/** `count` runs of text of about the same length; the later ones may be empty. A heading stays with what follows it. */
export function shareText(html: string, count: number): string[] {
  const pieces = topLevel(html);
  const out: string[] = [];
  let at = 0, left = pieces.reduce((n, p) => n + length(p), 0);
  for (let scene = 0; scene < count; scene++) {
    const scenes = count - scene;
    const wanted = left / scenes;
    let taken = '', size = 0;
    const from = at;
    while (at < pieces.length) {
      // Keep one piece for each scene still to come.
      if (taken && scenes > 1 && (size + length(pieces[at]) / 2 > wanted || pieces.length - at < scenes)) break;
      taken += pieces[at];
      size += length(pieces[at]);
      at++;
    }
    if (at < pieces.length && at - from > 1 && isHeading(pieces[at - 1])) {
      at--;
      taken = taken.slice(0, -pieces[at].length);
      size -= length(pieces[at]);
    }
    left -= size;
    out.push(taken);
  }
  return out;
}
