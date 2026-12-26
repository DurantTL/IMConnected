// Checking and cleaning an uploaded PDF (issue #310), without a dependency and without moving anything: every change
// overwrites bytes in place, so the file's own index of where things are stays right.
//
// Removed: the document information (title, author, program, dates), also from a compressed part, XMP metadata, comments in
// the file's own code, and the EXIF, IPTC and comments of JPEG pictures stored directly. Refused: encrypted files, scripts,
// launch and send actions, links that open other files, XFA forms, rich media, attached files, and anything that can't be
// read with certainty: whatever two programs could read differently is refused, or one of them would see what this did not.
// Not removed: what is on the pages, notes and their authors' names, form values, bookmarks, earlier saved versions of a
// file edited and saved again, private program data (PieceInfo), and details inside a picture compressed a second time.
//
// It runs in a worker (pdf-worker.ts) with a time limit, and every step is linear and capped all the same.
import { constants, deflateRawSync, inflateSync } from 'node:zlib';

export class PdfRefusal extends Error {
  /** @param {'pdf'|'encrypted'|'script'|'attachment'|'details'|'damaged'|'complex'} reason */
  constructor(reason) {
    super(`PDF refused: ${reason}`);
    this.reason = reason;
  }
}
const refuse = (reason) => { throw new PdfRefusal(reason); };

const LIMIT = { tokens: 3_000_000, objects: 150_000, depth: 100, inflated: 32 * 1024 * 1024, streams: 5_000, name: 600 };
const BAD = new Map([
  ...['JS', 'JavaScript', 'Launch', 'RichMedia', 'XFA', 'SubmitForm', 'ImportData', 'GoToR'].map((n) => [n, 'script']),
  ...['EmbeddedFile', 'EmbeddedFiles', 'EF', 'FileAttachment', 'GoToE'].map((n) => [n, 'attachment']),
  ['Encrypt', 'encrypted'],
]);
const TOKEN = /[\0\t\n\f\r ]+|<<|>>|[[\]{}]|\/[^\0\t\n\f\r ()<>[\]{}/%]*|[^\0\t\n\f\r ()<>[\]{}/%]+|[%()<>]/y;
const STRING_STOP = /[\\()]/g;
const EOL = /[\r\n]/g;
const space = (c) => c === 32 || c === 10 || c === 13 || c === 9 || c === 12 || c === 0;
const digit = (c) => c >= 48 && c <= 57;

const OBJ = /(?<=[0-9\0\t\n\f\r \x80\xff])obj(?![^\0\t\n\f\r \x80\xff()<>[\]{}/%])/g;
/** Bytes that Chrome's PDF engine takes for white space and others for letters. */
const odd = (c) => c === 0x80 || c === 0xff;

/**
 * Could a reader sent into this text find an "N G obj" header? None may hide in a string, comment or stream. The word alone
 * is ordinary text and turns up in pictures by chance; right after a number (programs take "+0" and "0." for one) or a
 * comment it is refused, however the rest is written. One pass: every search only moves forward.
 */
function holdsObject(text) {
  const last = { '%': -1, '\n': -1, '\r': -1 };
  const next = { '%': -2, '\n': -2, '\r': -2 };
  const before = (c, at) => {
    if (next[c] === -2) next[c] = text.indexOf(c);
    while (next[c] >= 0 && next[c] <= at) { last[c] = next[c]; next[c] = text.indexOf(c, next[c] + 1); }
    return last[c];
  };
  OBJ.lastIndex = 0;
  for (let m = OBJ.exec(text); m; m = OBJ.exec(text)) {
    let j = m.index - 1;
    while (j >= 0 && (space(text.charCodeAt(j)) || odd(text.charCodeAt(j)))) j--;
    if (j < 0) continue;
    if (/[0-9+.-]/.test(text[j])) return true;
    if (before('%', j) > Math.max(before('\n', j), before('\r', j))) return true;
  }
  return false;
}

const ESCAPES = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f' };
/** What a string starts with, its escapes read. Enough to know a link that is really a script. */
function startOf(raw, hex) {
  // All of it is read: any amount of padding may stand before the word.
  if (hex) return Buffer.from(raw.replace(/[^0-9A-Fa-f]/g, ''), 'hex').toString('latin1');
  return raw.replace(/\\(?:([0-7]{1,3})|(\r\n|[\s\S]))/g, (_, o, c) => (o ? String.fromCharCode(parseInt(o, 8) & 255) : /[\r\n]/.test(c) ? '' : ESCAPES[c] ?? c));
}
const isScriptLink = (raw, hex) => /^javascript:/i.test(startOf(raw, hex).replace(/[\0-\x20\xfe\xff]/g, ''));

/** Values that decide how a stream is read. Given twice, two programs could each take another one. */
const ONCE = ['Type', 'N', 'First', 'Filter', 'DecodeParms', 'Length', 'F', 'FFilter'];
/** All that may stand between the objects. */
const BETWEEN = new Set(['xref', 'trailer', 'startxref', 'f', 'n', 'obj', 'endobj']);

/**
 * Read PDF syntax, collecting the objects, what points where and the comments to blank. `pack` is the object stream this
 * text is one object of (`number`), which has no "obj" words of its own; `base` is where the text starts in it.
 */
function scan(s, found, number, pack, base = 0) {
  const from = 0, to = s.length;
  let at = from;
  const where = pack ?? found;
  const fresh = (num, start) => ({ num, start, end: to, text: s, base, pack, names: new Set(), values: new Map(), counts: new Map(), ints: new Map(), filters: null, refs: [], stream: null });
  let object = number === undefined ? null : fresh(number, from);
  const stack = [];
  /** The last three tokens: names with their slash, everything else as written. */
  let a = '', b = '', c = '';
  let filterList = false;
  const push = (t) => { a = b; b = c; c = t; };
  while (at < to) {
    TOKEN.lastIndex = at;
    const m = TOKEN.exec(s);
    if (!m) refuse('damaged');
    let t = m[0];
    const start = at;
    at = TOKEN.lastIndex;
    const first = t.charCodeAt(0);
    if (space(first)) continue;
    if (++found.tokens > LIMIT.tokens) refuse('complex');
    if (t === '%') {
      EOL.lastIndex = at;
      const end = EOL.exec(s)?.index ?? to;
      const words = s.slice(at, end);
      if (holdsObject(words)) refuse('damaged');
      // The first line names the version, and the next marks the file as binary.
      const kept = !pack && start === 0 ? 8 : words.startsWith('%EOF') ? start + 5 : start;
      if (kept < end && /[A-Za-z]{2}/.test(s.slice(kept, end))) where.edits.push([base + kept, base + end, '']);
      at = end;
      continue;
    }
    if (t === '(') {
      let open = 1;
      STRING_STOP.lastIndex = at;
      while (open) {
        const hit = STRING_STOP.exec(s);
        if (!hit || hit.index >= to) refuse('damaged');
        if (hit[0] === '\\') STRING_STOP.lastIndex = hit.index + 2;
        else open += hit[0] === '(' ? 1 : -1;
        if (++found.tokens > LIMIT.tokens) refuse('complex');
      }
      const end = STRING_STOP.lastIndex;
      const words = s.slice(at, end);
      if (holdsObject(words) || (!object && !stack.length)) refuse('damaged');
      if ((c === '/URI' || !stack.length) && isScriptLink(words, false)) refuse('script');
      at = end;
      push('()');
      continue;
    }
    if (t === '<') {
      const end = s.indexOf('>', at);
      if (end < 0) refuse('damaged');
      const digits = s.slice(at, end);
      if ((!object && !stack.length) || /[^0-9A-Fa-f\0\t\n\f\r ]/.test(digits)) refuse('damaged');
      if ((c === '/URI' || !stack.length) && isScriptLink(digits, true)) refuse('script');
      at = end + 1;
      push('()');
      continue;
    }
    if (t === ')' || t === '>') refuse('damaged');
    if (/[\x80\xff]/.test(t)) refuse('damaged'); // "/JavaScript\x80" would be a script to one program and nothing to another
    if (first === 47) {
      if (t.length > LIMIT.name) refuse('complex');
      if (!object && !stack.length) refuse('damaged');
      if (t.includes('#')) t = t.replace(/#([0-9A-Fa-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
      const name = t.slice(1);
      const bad = BAD.get(name);
      if (bad) refuse(bad);
      if (name === 'Root') found.root = true;
      if (object && stack.length === 1 && stack[0] === '<<') {
        object.names.add(name);
        if (ONCE.includes(name)) object.counts.set(name, (object.counts.get(name) ?? 0) + 1);
        if (c.startsWith('/')) object.values.set(c.slice(1), name);
        if (c === '/Filter') object.filters = [name];
      }
      if (object && filterList && stack.length === 2) object.filters.push(name);
      push(t);
      continue;
    }
    if (t === '<<' || t === '[') {
      if (t === '<<' && c === '/Info') refuse('details'); // the details written straight into the index, where nothing can blank them safely
      if (object && stack.length === 1 && c === '/Filter' && t === '[') { object.filters = []; filterList = true; }
      stack.push(t);
      if (stack.length > LIMIT.depth) refuse('complex');
      push(t);
      continue;
    }
    if (t === '>>' || t === ']') {
      if (stack.pop() !== (t === '>>' ? '<<' : '[')) refuse('damaged');
      if (stack.length < 2) filterList = false;
      push(t);
      continue;
    }
    if (t === 'R' && !(/^\d+$/.test(b) && /^\d+$/.test(c))) refuse('damaged');
    if (t === 'R' && /^\d+$/.test(b) && /^\d+$/.test(c)) {
      const target = Number(b);
      if (a === '/Info') found.info.add(target);
      if (a === '/Metadata') found.meta.add(target);
      if (object && a === '/Filter') object.filters = ['?'];
      if (object && stack.length === 1) object.ints.delete(a.slice(1)); // a number kept elsewhere
      object?.refs.push(target);
      push(t);
      continue;
    }
    if (number === undefined && t === 'obj' && /^\d+$/.test(b) && /^\d+$/.test(c)) {
      if (object || stack.length) refuse('damaged');
      object = fresh(Number(b), at);
      push(t);
      continue;
    }
    if (number === undefined && t === 'endobj') {
      if (!object || stack.length) refuse('damaged');
      object.end = start;
      keep(found, object);
      object = null;
      push(t);
      continue;
    }
    if (number === undefined && t.includes('obj')) refuse('damaged'); // "0obj", or a header without its numbers
    if (t === 'stream' && number === undefined) {
      if (!object || object.stream || stack.length) refuse('damaged');
      let data = at;
      if (s[data] === '\r') data++;
      if (s[data] === '\n') data++;
      // Programs disagree about where the data starts after anything else on this line. See unpack().
      object.plainStart = data > at && s[data - 1] === '\n';
      let end = s.indexOf('endstream', data);
      if (end < 0) refuse('damaged');
      if (holdsObject(s.slice(at, end))) refuse('damaged');
      object.stream = [data, end];
      at = end + 9;
      push(t);
      continue;
    }
    if (number === undefined && !object && !stack.length && !/^\d+$/.test(t) && !BETWEEN.has(t)) refuse('damaged');
    if (object && stack.length === 1 && c.startsWith('/') && /^\d+$/.test(t)) object.ints.set(c.slice(1), Number(t));
    push(t);
  }
  if (stack.length || (number === undefined && object)) refuse('damaged');
  if (number !== undefined) keep(found, object);
}

function keep(found, object) {
  if (found.objects.length >= LIMIT.objects) refuse('complex');
  if (object.stream && [...object.counts.values()].some((n) => n > 1)) refuse('damaged');
  found.objects.push(object);
}

/** The objects kept compressed in an object stream, read by the same rules. */
function unpack(s, input, object, found) {
  if (object.names.has('DecodeParms') || object.names.has('F')) refuse('complex');
  if (object.filters && !(object.filters.length === 1 && object.filters[0] === 'FlateDecode')) refuse('complex');
  if (!object.plainStart) refuse('damaged');
  if (++found.streams > LIMIT.streams) refuse('complex');
  const [from, to] = object.stream;
  let text, size = to - from;
  if (!object.filters) text = s.slice(from, to);
  else {
    try {
      // What follows the compressed data (a line end) is left alone; its last byte may look like one.
      const { buffer, engine } = inflateSync(input.subarray(from, to), { maxOutputLength: LIMIT.inflated - found.inflated + 1, info: true });
      text = buffer.toString('latin1');
      size = engine.bytesWritten;
    } catch (err) {
      refuse(err?.code === 'ERR_BUFFER_TOO_LARGE' ? 'complex' : 'damaged');
    }
  }
  found.inflated += text.length;
  if (found.inflated > LIMIT.inflated) refuse('complex');
  // "number offset" pairs, then the objects.
  const count = object.ints.get('N'), first = object.ints.get('First');
  if (object.counts.get('N') !== 1 || object.counts.get('First') !== 1 || !(count >= 0 && count <= LIMIT.objects && first >= 0 && first <= text.length)) refuse('damaged');
  const pairs = text.slice(0, first).split(/[\0\t\n\f\r ]+/).filter(Boolean);
  if (pairs.length !== count * 2 || pairs.some((p) => !/^\d{1,9}$/.test(p))) refuse('damaged');
  // A number cut in two by where the objects start is a longer number to a program that reads on.
  if (/\d$/.test(text.slice(0, first)) && /[^\0\t\n\f\r ()<>[\]{}/%]/.test(text[first] ?? ' ')) refuse('damaged');
  const pack = { from, size, text, packed: !!object.filters, edits: [] };
  found.packs.push(pack);
  const starts = Array.from({ length: count }, (_, i) => first + Number(pairs[i * 2 + 1]));
  // Nothing may stand before the first object, where no program is told to look.
  if (/[^\0\t\n\f\r ]/.test(text.slice(first, starts[0] ?? text.length))) refuse('damaged');
  for (let i = 0; i < count; i++) {
    const end = starts[i + 1] ?? text.length;
    if (!(starts[i] < end && end <= text.length)) refuse('damaged'); // each has its own place
    scan(text.slice(starts[i], end), found, Number(pairs[i * 2]), pack, starts[i]);
  }
}

function adler32(bytes) {
  let a = 1, b = 0;
  for (let i = 0; i < bytes.length;) {
    for (const end = Math.min(i + 3800, bytes.length); i < end; i++) { a += bytes[i]; b += a; }
    a %= 65521;
    b %= 65521;
  }
  return ((b << 16) | a) >>> 0;
}

/**
 * The changed text of an object stream, compressed to exactly the size it had, so nothing in the file moves: what is left
 * over is filled with empty blocks, which the format allows anywhere. Null when it can't be made to fit.
 */
function repack(text, size) {
  for (const level of [9, 8, 7, 6]) {
    const body = deflateRawSync(text, { level, memLevel: 9, finishFlush: constants.Z_SYNC_FLUSH });
    const spare = size - 2 - body.length - 4;
    const six = ((spare % 5) + 5) % 5; // blocks of six bytes; the others take five
    const five = (spare - six * 6) / 5 - 1; // and the last block
    if (five < 0) continue;
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(adler32(text));
    return Buffer.concat([
      Buffer.from([0x78, 0xda]), body,
      ...Array(six).fill(Buffer.from([2, 0, 0, 0, 0xff, 0xff])), ...Array(five).fill(Buffer.from([0, 0, 0, 0xff, 0xff])),
      Buffer.from([1, 0, 0, 0xff, 0xff]), sum,
    ]);
  }
  return null;
}

const DETAIL_KEYS = ['Producer', 'CreationDate', 'ModDate', 'Author', 'Creator', 'Keywords'];
const looksLikeDetails = (o) => !o.stream && !o.names.has('Subtype') && !o.names.has('Filter') && DETAIL_KEYS.some((k) => o.names.has(k))
  && (!o.names.has('Type') || o.values.get('Type') === 'Info');

/** Blank the EXIF, XMP, IPTC and comments of a JPEG kept as it is inside the file (the lengths stay). */
function cleanJpeg(out, from, to) {
  if (out[from] !== 0xff || out[from + 1] !== 0xd8) return;
  for (let i = from + 2; i + 4 <= to && out[i] === 0xff;) {
    const marker = out[i + 1];
    if (marker === 0xff) { i++; continue; }
    if (marker === 0xda || marker === 0xd9) return;
    const length = out.readUInt16BE(i + 2);
    if (length < 2) return;
    // APP0 (JFIF), APP2 (colour profile) and APP14 (colour transform) change how the picture looks, so they stay.
    if (marker === 0xfe || (marker >= 0xe1 && marker <= 0xef && marker !== 0xe2 && marker !== 0xee)) out.fill(0, i + 4, Math.min(to, i + 2 + length));
    i += 2 + length;
  }
}

/** The cleaned copy of a PDF, the same length, or a PdfRefusal. */
export function cleanPdf(input) {
  const out = cleanOnce(input);
  // Read again as readers will get it: accepted, and nothing left to remove.
  if (!out.equals(input) && !cleanOnce(out).equals(out)) refuse('details');
  return out;
}

function cleanOnce(input) {
  if (!Buffer.isBuffer(input) || input.subarray(0, 5).toString('latin1') !== '%PDF-') refuse('pdf');
  const s = input.toString('latin1');
  if (!s.includes('%%EOF')) refuse('damaged');
  const found = { tokens: 0, inflated: 0, streams: 0, objects: [], packs: [], edits: [], info: new Set(), meta: new Set(), root: false };
  scan(s, found);
  const top = found.objects.length;
  for (let i = 0; i < top; i++) {
    const o = found.objects[i];
    // A reader opens any stream with N and First as an object stream, whatever it calls itself.
    if (o.stream && (o.values.get('Type') === 'ObjStm' || (o.names.has('N') && o.names.has('First')))) unpack(s, input, o, found);
  }
  if (!found.objects.length || !found.root) refuse('damaged');

  // The details, and everything they point at (a name can be kept in an object of its own).
  const byNumber = new Map();
  for (const o of found.objects) {
    const same = byNumber.get(o.num);
    if (same) same.push(o); else byNumber.set(o.num, [o]);
  }
  const details = new Set(found.objects.filter((o) => found.info.has(o.num) || looksLikeDetails(o)));
  const starts = new Set(details);
  for (const o of details) for (const n of o.refs) {
    for (const next of byNumber.get(n) ?? []) details.add(next);
    byNumber.delete(n); // each number once
  }
  for (const o of details) {
    const text = o.text.slice(o.start, o.end), body = text.replace(/[\0\t\n\f\r ]+/g, '');
    if (body === '<<>>' || body === '()' || body === '<>' || body === 'null' || !body) continue;
    // Part of the document itself is never blanked, even when the details point at it.
    if (o.stream || (!starts.has(o) && o.names.has('Type'))) refuse('details');
    const empty = starts.has(o) && text.length > 4 ? '<<>>' : '()';
    if (text.length <= empty.length) refuse('details');
    (o.pack ?? found).edits.push([o.base + o.start, o.base + o.end, empty]);
  }

  const out = Buffer.from(input);
  const write = (bytes, edits, shift = 0) => {
    for (const [from, to, put] of edits) {
      bytes.fill(0x20, shift + from, shift + to);
      if (put) bytes.write(put, shift + from + 1, 'latin1');
    }
  };
  write(out, found.edits);
  for (const pack of found.packs) {
    if (!pack.edits.length) continue;
    if (!pack.packed) { write(out, pack.edits, pack.from); continue; }
    const text = Buffer.from(pack.text, 'latin1');
    write(text, pack.edits);
    (repack(text, pack.size) ?? refuse('details')).copy(out, pack.from);
  }
  for (const o of found.objects) {
    if (!o.stream) continue;
    const [from, to] = o.stream;
    if (o.values.get('Type') === 'Metadata' || o.values.get('Subtype') === 'XML' || found.meta.has(o.num)) {
      if (o.names.has('N') && o.names.has('First')) refuse('details');
      out.fill(0x20, from, to);
    } else if (!o.filters) {
      // A packet inside something else: only the packet, so a page that shows such words keeps the rest.
      const data = s.slice(from, to);
      for (const [open, close] of [['<?xpacket begin', '<?xpacket end'], ['<x:xmpmeta', '</x:xmpmeta>']]) {
        for (let i = data.indexOf(open); i >= 0; i = data.indexOf(open, i)) {
          const end = data.indexOf(close, i);
          if (end < 0) break;
          out.fill(0x20, from + i, from + end + close.length);
          i = end;
        }
      }
    } else if (o.filters.length === 1 && (o.filters[0] === 'DCTDecode' || o.filters[0] === 'DCT')) cleanJpeg(out, from, to);
  }
  return out;
}
