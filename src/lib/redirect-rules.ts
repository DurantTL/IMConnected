// The rules for forwarding old addresses (issue #263). Pure: no database, no request, so tests can load it.
// redirect-store.ts is the only writer; redirect-serve.ts answers readers.
import { navigationHref } from './site-navigation.ts';

export const PATH_MAX = 500;
/** An address as it arrives (percent-encoded) may be longer than the address it stands for. */
export const RAW_MAX = 1600;
export const FORWARD_LIMIT = 10_000;
export const IMPORT_MAX_BYTES = 1024 * 1024;
export const IMPORT_MAX_ROWS = 5000;
export const MISSED_PATH_MAX = 200;

/** Forwards never apply to these first parts of an address: the dashboard, the APIs and files. */
const NEVER = new Set(['admin', 'api', 'media', 'page-media', 'home-media', '_astro']);

export interface ReadPath {
  /** Decoded once, without a trailing slash. */
  path: string;
  /** The same with ASCII letters in lower case: what is compared. */
  key: string;
}

const lowerAscii = (v: string): string => v.replace(/[A-Z]+/g, (c) => c.toLowerCase());

/**
 * One address path (no query, no fragment), or null for anything that is refused: not starting with one /, control
 * characters, backslashes, //, dot parts, an encoded slash or backslash, or longer than 500 characters.
 */
export function readPath(raw: string): ReadPath | null {
  if (!raw.startsWith('/') || raw.length > RAW_MAX || /%2f|%5c/i.test(raw)) return null;
  let path: string;
  try { path = decodeURIComponent(raw).normalize('NFC'); } catch { return null; }
  if (path.length > PATH_MAX || /[\p{Cc}\p{Zl}\p{Zp}\ufffd\\?#]/u.test(path) || path.includes('//')) return null;
  if (path.split('/').some((part) => part === '.' || part === '..')) return null;
  if (path.length > 1 && path.endsWith('/')) path = path.slice(0, -1);
  return { path, key: lowerAscii(path) };
}

/** A stored address where it will be read again (the edit form, a link, the download): its % would be decoded once more. */
export const sourceText = (path: string): string => path.replace(/%/g, '%25');

export const neverForwarded = (key: string): boolean => NEVER.has(key.split('/')[1] ?? '');

export interface Source { source: string; key: string; folder: boolean }

/** An old address as a person typed it; `/old-news/*` is a whole folder. */
export function readSource(text: string): Source | { error: string } {
  let v = text.trim();
  if (!v.startsWith('/') || v.startsWith('//')) return { error: 'The old address starts with one /, such as /old-page.' };
  if (/[?#]/.test(v)) return { error: 'Leave out anything from a ? or # on. A forward covers the address with and without it.' };
  const folder = v.endsWith('/*');
  if (folder) v = v.slice(0, -2);
  if (v.includes('*')) return { error: 'A * can only be the last part of a folder, such as /old-news/*.' };
  const read = v === '' ? null : readPath(v);
  if (!read || read.path === '/') return { error: folder ? 'Choose a folder, such as /old-news/*.' : v === '' || v === '/' ? 'The home page can’t be forwarded.' : `That old address can’t be used. Keep it under ${PATH_MAX} characters, without //, backslashes, . or .. parts.` };
  if (neverForwarded(read.key)) return { error: 'Forwards never apply to the dashboard, the APIs or files.' };
  return { source: folder ? `${read.path}/*` : read.path, key: read.key, folder };
}

export interface Target {
  /** As stored: a site address starting with /, or a full https address; `/*` at the end keeps the rest of a folder. */
  target: string;
  keepRest: boolean;
  /** The path of a target on this site (without the /*), or null for another site. */
  local: ReadPath | null;
}

const BAD_TARGET = 'The new address starts with / or https://, such as /new-page.';

/** A new address. It goes through the website menu's own link check, with ports and tricks refused as well. */
export function readTarget(text: string, siteHost = ''): Target | { error: string } {
  let v = text.trim();
  const keepRest = v.endsWith('/*');
  if (keepRest) v = v.slice(0, -1);
  if (v.includes('*')) return { error: 'A * can only be the last part, such as /news/*.' };
  if (!(v.startsWith('/') ? !v.startsWith('//') : /^https:\/\//i.test(v))) return { error: BAD_TARGET };
  let href: string;
  try {
    href = navigationHref(v.replace(/^https:/i, 'https:'));
    const url = new URL(href, 'https://forward.invalid');
    if (!href.startsWith('/')) {
      // A port, or "https://name@host" written so that the check above saw none of it.
      if (url.port || /^https:\/\/[^/?#]*[@:]/i.test(v)) return { error: 'Use a full https:// address without a port or a name before the host.' };
      // This site's own full address is the same as the address on the site.
      if (siteHost && url.host.replace(/\.$/, '') === siteHost) href = navigationHref(url.pathname + url.search + url.hash);
    }
  } catch {
    return { error: BAD_TARGET };
  }
  if (keepRest && /[?#]/.test(href)) return { error: 'A folder such as /news/* can’t have a ? or # in it.' };
  let local: ReadPath | null = null;
  if (href.startsWith('/')) {
    // "/.//elsewhere" is tidied by the address parser into "//elsewhere", which a browser reads as another site.
    local = href.startsWith('//') ? null : readPath(href.split(/[?#]/)[0]);
    if (!local) return { error: BAD_TARGET };
    if (neverForwarded(local.key)) return { error: 'The new address can’t be in the dashboard, the APIs or files.' };
  }
  return { target: keepRest ? `${href.replace(/\/$/, '')}/*` : href, keepRest, local };
}

export interface Rule { key: string; folder: boolean; target: string; permanent: boolean }

/** '/a/b/c' -> '', '/a', '/a/b'. The folders an address is inside; '' is the whole site. */
export function foldersOf(key: string): string[] {
  if (key === '' || key === '/') return [];
  const out = [''];
  for (let i = key.indexOf('/', 1); i > 0; i = key.indexOf('/', i + 1)) out.push(key.slice(0, i));
  return out;
}

const count = (map: Map<string, number>, key: string, by: number): void => {
  const n = (map.get(key) ?? 0) + by;
  if (n > 0) map.set(key, n);
  else map.delete(key);
};

/** Where a stored or new target points on this site, after the site's own moves. */
export type Resolve = (path: string) => string;

/**
 * Every forward at once, to refuse loops and chains: no forward may lead to an address another one forwards, so the
 * server only ever answers one hop.
 */
export class RuleIndex {
  private exact = new Set<string>();
  private folders = new Set<string>();
  private exactIn = new Map<string, number>(); // folders holding an exact source
  private folderIn = new Map<string, number>(); // folders holding a folder source
  private targets = new Map<string, number>(); // one-page targets
  private targetsIn = new Map<string, number>(); // folders holding a one-page target
  private trees = new Map<string, number>(); // targets that keep the rest of a folder
  private treesAt = new Map<string, number>(); // those folders and every folder holding one

  private readonly resolve: Resolve;
  constructor(resolve: Resolve = (p) => p) { this.resolve = resolve; }

  private targetKey(target: string): { key: string; tree: boolean } | null {
    if (!target.startsWith('/')) return null;
    const tree = target.endsWith('/*');
    const bare = (tree ? target.slice(0, -2) : target).split(/[?#]/)[0] || '/';
    const read = readPath(this.resolve(bare));
    if (!read) return null;
    return { key: tree && read.key === '/' ? '' : read.key, tree };
  }

  has(key: string, folder: boolean): boolean {
    return (folder ? this.folders : this.exact).has(key);
  }

  private shift(rule: Rule, by: 1 | -1): void {
    const set = rule.folder ? this.folders : this.exact;
    if (by === 1) set.add(rule.key);
    else set.delete(rule.key);
    for (const f of foldersOf(rule.key)) count(rule.folder ? this.folderIn : this.exactIn, f, by);
    const t = this.targetKey(rule.target);
    if (!t) return;
    if (t.tree) {
      count(this.trees, t.key, by);
      for (const f of [...foldersOf(t.key), t.key]) count(this.treesAt, f, by);
    } else {
      count(this.targets, t.key, by);
      for (const f of foldersOf(t.key)) count(this.targetsIn, f, by);
    }
  }
  add(rule: Rule): void { this.shift(rule, 1); }
  remove(rule: Rule): void { this.shift(rule, -1); }

  /** Why this forward can't be added (it must not be in the index yet), or '' when it can. */
  problem(rule: Rule): string {
    if (this.has(rule.key, rule.folder)) return 'That old address is already forwarded.';
    const t = this.targetKey(rule.target);
    const insideOwn = (k: string): boolean => (rule.folder ? foldersOf(k).includes(rule.key) : k === rule.key);
    if (t) {
      if (!t.tree) {
        if (insideOwn(t.key)) return rule.folder ? 'That sends the folder back into itself.' : 'Those are the same address.';
        if (this.exact.has(t.key) || foldersOf(t.key).some((f) => this.folders.has(f))) return 'That new address is forwarded somewhere else. Use the final page.';
      } else {
        if (!rule.folder) return 'Only a whole folder, such as /old-news/*, can keep the rest of the address.';
        if (t.key === rule.key || insideOwn(t.key)) return 'That sends the folder back into itself.';
        if (foldersOf(rule.key).includes(t.key)) return 'The new folder holds the old one, so addresses could go round again. Choose a folder that does not.';
        if (this.exactIn.has(t.key) || this.folderIn.has(t.key) || [...foldersOf(t.key), t.key].some((f) => this.folders.has(f))) return 'Some addresses in that folder are forwarded somewhere else. Use the final folder.';
      }
    }
    const already = 'Another address already forwards here. Change that one first.';
    if (!rule.folder) {
      if (this.targets.has(rule.key) || foldersOf(rule.key).some((f) => this.trees.has(f))) return already;
    } else if (this.targetsIn.has(rule.key) || this.treesAt.has(rule.key) || foldersOf(rule.key).some((f) => this.trees.has(f))) return already;
    return '';
  }
}

export interface Stored { source_key: string; folder: number; target: string; permanent: number }

/**
 * Where a forward sends this request, or null. `path` is the address asked for (decoded), `query` its raw query with no
 * ?. Nothing from the request ever chooses the site: only the rest of a folder and the query are carried.
 */
export function destination(rule: Stored, read: ReadPath, query: string): string | null {
  let out = rule.target;
  const local = out.startsWith('/');
  if (out.endsWith('/*')) {
    const rest = read.path.slice(rule.source_key.length).split('/').filter(Boolean).map(encodeURIComponent).join('/');
    if (!rest) return null;
    out = out.slice(0, -1) + rest;
  }
  if (local) {
    if (out.startsWith('//') || out.startsWith('/\\')) return null;
    // Never to the address it came from.
    if (readPath(out.split(/[?#]/)[0])?.key === read.key) return null;
    if (query && query.length <= 2000 && /^[\x21-\x7e]+$/.test(query)) {
      const hash = out.indexOf('#'), end = hash < 0 ? out.length : hash;
      const head = out.slice(0, end);
      out = head + (head.includes('?') ? '&' : '?') + query.replace(/#/g, '%23') + out.slice(end);
    }
  } else if (!/^https:\/\//.test(out)) return null;
  return out;
}

// ---------- missed addresses ----------

const SCANNER_EXT = /\.(php\d?|phtml|env|aspx?|ashx|jsp|cgi|pl|sql|bak|old|swp|zip|tar|gz|rar|7z|ini|conf|config|ya?ml|log|map|sh|exe|dll)$/;
const SCANNER_PART = /^(\..*|wp-login.*|wp-admin|wp-includes|wp-json|xmlrpc.*|phpmyadmin|pma|cgi-bin|vendor|node_modules|_ignition|actuator|boaform|owa|autodiscover)$/;
const BROWSER_FILES = /^\/(favicon\.[a-z]+|apple-touch-icon[^/]*|robots\.txt|sitemap[^/]*\.xml|ads\.txt|browserconfig\.xml|manifest\.json|site\.webmanifest)$/;

/** Does this part of an address look like a random code (a link meant for one person)? Dropping an ordinary one costs little. */
function looksRandom(part: string): boolean {
  if (/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(part)) return true;
  const year = (text: string) => text.replace(/(^|\D)(?:19|20)\d\d(?!\d)/, '$1');
  if (/^[A-Za-z0-9_=]{24,}$/.test(year(part)) && /\d/.test(year(part))) return true;
  return part.split(/[-_.=~]/).some((whole) => {
    // Old sites have names like CampMeeting2024 and youthrally2024photos: a year and whole capitalized words are ordinary.
    const run = year(whole);
    if (/^(?:[A-Z]?[a-z]{2,})(?:[A-Z][a-z]{2,})*$/.test(run) && run.length < 60 && (/[A-Z]/.test(run) || run.length < 28)) return false;
    const upper = /[A-Z]/.test(run), lower = /[a-z]/.test(run), digit = /\d/.test(run);
    if (run.length >= 10 && (run.match(/[a-z][A-Z]/g)?.length ?? 0) >= 3) return true;
    if (run.length >= 10 && upper && lower && digit) return true;
    if (run.length >= 10 && (run.match(/[A-Za-z](?=\d)|\d(?=[A-Za-z])/g)?.length ?? 0) >= 3) return true;
    if (run.length >= 16 && (upper || lower) && digit) return true;
    return run.length >= 28 && /^[A-Za-z]+$/.test(run);
  });
}

/** Is this a missed address worth keeping? Scanners, browsers' own questions and anything that looks personal are not. */
export function worthKeeping(read: ReadPath): boolean {
  const { key, path } = read;
  if (path === '/' || path.length > MISSED_PATH_MAX || neverForwarded(key) || key.startsWith('/images/')) return false;
  if (BROWSER_FILES.test(key) || SCANNER_EXT.test(key)) return false;
  const parts = key.split('/').slice(1);
  if (parts.some((p) => SCANNER_PART.test(p))) return false;
  // An email address, a phone or other long number, or a long random code (a link meant for one person).
  // A % that is still there after decoding was encoded twice, as links in emails often are: it could hide anything.
  if (path.includes('@') || path.includes('%')) return false;
  if (/\d(?:[ .()+_-]{0,2}\d){6,}/.test(path.replace(/(?<!\d)(?:19|20)\d\d-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])(?!\d)/g, 'date'))) return false;
  if (path.split('/').some(looksRandom)) return false;
  return true;
}

// ---------- import and export ----------

export interface ImportLine { line: number; from: string; to: string; permanent?: boolean; error?: string }

/** One CSV line into cells; null when a quote is left open. */
function cells(line: string): string[] | null {
  const out: string[] = [];
  let cell = '', quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (line[i + 1] === '"') { cell += '"'; i++; }
      else quoted = false;
    } else if (c === '"' && !cell.trim()) { quoted = true; cell = ''; }
    else if (c === ',') { out.push(cell.trim()); cell = ''; }
    else cell += c;
  }
  if (quoted) return null;
  out.push(cell.trim());
  return out;
}

const TYPES: Record<string, boolean> = { '301': true, permanent: true, '302': false, temporary: false };

/** `old,new` (with an optional third column: permanent or temporary) or plain "old new" lines. */
export function parseImport(text: string): ImportLine[] | { error: string } {
  const out: ImportLine[] = [];
  const lines = text.replace(/^\ufeff/, '').split(/\r\n|\n|\r/);
  let first = true;
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i].trim();
    if (!raw) continue;
    const bare = !raw.includes(',') && !raw.startsWith('"');
    // An export guards a cell that a spreadsheet would run as a formula with a leading '.
    const found = (bare ? raw.split(/\s+/) : cells(raw))?.map((c) => c.replace(/^'(?=[=+\-@])/, ''));
    if (first) {
      first = false;
      if (found && /^(old|from|old address|source)$/i.test(found[0] ?? '')) continue;
    }
    if (out.length >= IMPORT_MAX_ROWS) return { error: `The file has more than ${IMPORT_MAX_ROWS.toLocaleString('en-US')} rows. Split it and import the parts one at a time.` };
    const line = i + 1;
    while (found && found.length > 2 && !found[found.length - 1]) found.pop();
    const [from = '', to = '', type = ''] = found ?? [];
    const row: ImportLine = { line, from: from.slice(0, RAW_MAX), to };
    if (raw.includes('\ufffd')) row.error = 'This line is not readable text. Save the file as UTF-8.';
    else if (!found) row.error = 'A quotation mark is never closed.';
    else if (found.length < 2 || found.length > 3 || !from || !to) row.error = 'Each line needs an old address and a new one.';
    else if (type) {
      if (Object.hasOwn(TYPES, type.toLowerCase())) row.permanent = TYPES[type.toLowerCase()];
      else row.error = 'The third column is “permanent” or “temporary”.';
    }
    out.push(row);
  }
  return out;
}

const csvCell = (v: string): string => {
  const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return /[",\r\n]|^\s|\s$/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

export const exportCsv = (rows: readonly { source: string; target: string; permanent: number }[]): string =>
  ['old,new,type', ...rows.map((r) => [sourceText(r.source), r.target, r.permanent ? 'permanent' : 'temporary'].map(csvCell).join(','))].join('\r\n') + '\r\n';
