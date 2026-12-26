// Checking and cleaning an uploaded PDF (issue #310), without a dependency and without moving anything: every change
// overwrites bytes in place, so the file's own index of where things are stays right.
//
// Removed: the document information (title, author, program, dates), XMP metadata, and the EXIF, IPTC and comments of JPEG
// pictures stored directly. Refused: encrypted files, scripts, launch and send actions, XFA forms, rich media, attached
// files, details kept in a compressed part, and anything that can't be read with certainty.
// Not removed: what is on the pages, comments and their authors' names, form values, bookmarks, earlier saved versions of a
// file edited and saved again, private program data (PieceInfo), and details inside a picture compressed a second time.
//
// It runs on the server's one thread, so every step is linear and capped.
import { inflateSync } from 'node:zlib';

export class PdfRefusal extends Error {
  /** @param {'pdf'|'encrypted'|'script'|'attachment'|'details'|'damaged'|'complex'} reason */
  constructor(reason) {
    super(`PDF refused: ${reason}`);
    this.reason = reason;
  }
}
const refuse = (reason) => { throw new PdfRefusal(reason); };

const LIMIT = { tokens: 400_000, objects: 30_000, depth: 100, inflated: 8 * 1024 * 1024, streams: 5_000 };
const BAD = new Map([
  ...['JS', 'JavaScript', 'Launch', 'RichMedia', 'XFA', 'SubmitForm', 'ImportData'].map((n) => [n, 'script']),
  ...['EmbeddedFile', 'EmbeddedFiles', 'EF', 'FileAttachment'].map((n) => [n, 'attachment']),
  ['Encrypt', 'encrypted'],
]);
const TOKEN = /[\0\t\n\f\r ]+|<<|>>|[[\]{}]|\/[^\0\t\n\f\r ()<>[\]{}/%]*|[^\0\t\n\f\r ()<>[\]{}/%]+|[%()<>]/y;
const STRING_STOP = /[\\()]/g;
const EOL = /[\r\n]/g;
const space = (c) => c === 32 || c === 10 || c === 13 || c === 9 || c === 12 || c === 0;
const digit = (c) => c >= 48 && c <= 57;

/** Is there an "N G obj" header in here? A reader could be sent to it, so none may hide in a string, comment or stream. */
function holdsObject(text) {
  let seen = 0;
  for (let i = text.indexOf('obj'); i >= 0; i = text.indexOf('obj', i + 3)) {
    if (++seen > 2_000) refuse('complex');
    let j = i - 1;
    const run = (is) => { const from = j; while (j >= 0 && is(text.charCodeAt(j))) j--; return j < from; };
    if (run(space) && run(digit) && run(space) && j >= 0 && digit(text.charCodeAt(j))) return true;
  }
  return false;
}

/**
 * Read PDF syntax from `from` to `to`, collecting the objects and what points where. `number` names the one object of a
 * slice of an object stream, which has no "obj" words of its own.
 */
function scan(s, from, to, found, number) {
  let at = from;
  const fresh = (num, start) => ({ num, start, end: to, names: new Set(), values: new Map(), filters: null, refs: [], stream: null, packed: number !== undefined, bare: null });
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
      if (holdsObject(s.slice(at, end))) refuse('damaged');
      at = Math.min(end, to);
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
      if (holdsObject(s.slice(at, end))) refuse('damaged');
      at = end;
      push('()');
      continue;
    }
    if (t === '<') {
      const end = s.indexOf('>', at);
      if (end < 0 || end >= to) refuse('damaged');
      at = end + 1;
      push('()');
      continue;
    }
    if (t === ')' || t === '>') refuse('damaged');
    if (first === 47) {
      if (t.includes('#')) t = t.replace(/#([0-9A-Fa-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
      const name = t.slice(1);
      const bad = BAD.get(name);
      if (bad) refuse(bad);
      if (name === 'Root') found.root = true;
      if (object && stack.length === 1 && stack[0] === '<<') {
        object.names.add(name);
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
    if (t === 'R' && /^\d+$/.test(b) && /^\d+$/.test(c)) {
      const target = Number(b);
      if (a === '/Info') found.info.add(target);
      if (a === '/Metadata') found.meta.add(target);
      if (object && a === '/Filter') object.filters = ['?'];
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
    if (t === 'stream' && number === undefined) {
      if (!object || object.stream || stack.length) refuse('damaged');
      let data = at;
      if (s[data] === '\r') data++;
      if (s[data] === '\n') data++;
      let end = s.indexOf('endstream', data);
      if (end < 0) refuse('damaged');
      if (holdsObject(s.slice(data, end))) refuse('damaged');
      object.stream = [data, end];
      at = end + 9;
      push(t);
      continue;
    }
    push(t);
  }
  if (stack.length || (number === undefined && object)) refuse('damaged');
  if (number !== undefined) keep(found, object);
}

function keep(found, object) {
  if (found.objects.length >= LIMIT.objects) refuse('complex');
  found.objects.push(object);
}

/** The objects kept compressed in an object stream, read by the same rules. */
function unpack(s, input, object, found) {
  if (object.names.has('DecodeParms') || object.names.has('F')) refuse('complex');
  if (object.filters && !(object.filters.length === 1 && object.filters[0] === 'FlateDecode')) refuse('complex');
  if (++found.streams > LIMIT.streams) refuse('complex');
  let [from, to] = object.stream;
  while (to > from && (s[to - 1] === '\n' || s[to - 1] === '\r')) to--;
  let text;
  if (!object.filters) text = s.slice(from, to);
  else {
    try {
      text = inflateSync(input.subarray(from, to), { maxOutputLength: LIMIT.inflated - found.inflated + 1 }).toString('latin1');
    } catch (err) {
      refuse(err?.code === 'ERR_BUFFER_TOO_LARGE' ? 'complex' : 'damaged');
    }
  }
  found.inflated += text.length;
  if (found.inflated > LIMIT.inflated) refuse('complex');
  // "number offset" pairs, then the objects. N and First are read from the stream's own dictionary.
  const head = s.slice(object.start, object.stream[0]);
  const count = Number(/\/N[\0\t\n\f\r ]+(\d{1,7})(?!\d)/.exec(head)?.[1] ?? NaN);
  const first = Number(/\/First[\0\t\n\f\r ]+(\d{1,9})(?!\d)/.exec(head)?.[1] ?? NaN);
  if (!(count >= 0 && count <= LIMIT.objects && first >= 0 && first <= text.length)) refuse('damaged');
  const pairs = text.slice(0, first).trim().split(/[\0\t\n\f\r ]+/).filter(Boolean);
  if (pairs.length !== count * 2 || pairs.some((p) => !/^\d{1,9}$/.test(p))) refuse('damaged');
  for (let i = 0; i < count; i++) {
    const start = first + Number(pairs[i * 2 + 1]);
    const end = i + 1 < count ? first + Number(pairs[i * 2 + 3]) : text.length;
    if (!(start <= end && end <= text.length)) refuse('damaged');
    scan(text, start, end, found, Number(pairs[i * 2]));
  }
}

const DETAIL_KEYS = ['Producer', 'CreationDate', 'ModDate'];
const looksLikeDetails = (o) => !o.stream && !o.names.has('Type') && !o.names.has('Subtype') && !o.names.has('Filter') && DETAIL_KEYS.some((k) => o.names.has(k));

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
  if (!Buffer.isBuffer(input) || input.subarray(0, 5).toString('latin1') !== '%PDF-') refuse('pdf');
  const s = input.toString('latin1');
  if (!s.slice(-1024).includes('%%EOF')) refuse('damaged');
  const found = { tokens: 0, inflated: 0, streams: 0, objects: [], info: new Set(), meta: new Set(), root: false };
  scan(s, 0, s.length, found);
  const top = found.objects.length;
  for (let i = 0; i < top; i++) {
    const o = found.objects[i];
    // A reader opens any stream with N and First as an object stream, whatever it calls itself.
    if (o.stream && (o.values.get('Type') === 'ObjStm' || (o.names.has('N') && o.names.has('First')))) unpack(s, input, o, found);
  }
  if (!found.objects.length || !found.root) refuse('damaged');

  const out = Buffer.from(input);
  const details = found.objects.filter((o) => found.info.has(o.num) || looksLikeDetails(o));
  // Text kept in an object of its own that the details point at.
  const pointed = new Set(details.flatMap((o) => o.refs));
  const blank = (o, empty) => {
    const body = s.slice(o.start, o.end).replace(/[\0\t\n\f\r ]+/g, '');
    if (body === '<<>>' || body === '()' || body === '<>' || !body) return;
    if (o.packed || o.stream) refuse('details');
    const length = o.end - o.start;
    if (length < empty.length + 2) refuse('details');
    out.fill(0x20, o.start, o.end);
    out.write(empty, o.start + 1, 'latin1');
  };
  for (const o of details) blank(o, '<<>>');
  for (const o of found.objects) {
    if (pointed.has(o.num) && !o.stream && !o.names.size && /^[\0\t\n\f\r ]*[(<](?!<)/.test(s.slice(o.start, o.start + 200))) blank(o, '()');
  }
  for (const o of found.objects) {
    if (!o.stream) continue;
    const [from, to] = o.stream;
    const xml = o.values.get('Type') === 'Metadata' || o.values.get('Subtype') === 'XML' || found.meta.has(o.num);
    const data = s.slice(from, to);
    if (xml || (!o.filters && (data.includes('<?xpacket') || data.includes('<x:xmpmeta')))) {
      if (o.names.has('N') && o.names.has('First')) refuse('details');
      out.fill(0x20, from, to);
    } else if (o.filters?.length === 1 && (o.filters[0] === 'DCTDecode' || o.filters[0] === 'DCT')) cleanJpeg(out, from, to);
  }
  return out;
}
