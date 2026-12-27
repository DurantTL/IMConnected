#!/usr/bin/env node
import { IMAGE_TYPES, sniffImage } from '../src/lib/image-formats.mjs';
import { cleanImage } from '../src/lib/photo-clean.mjs';
// Import Markdown stories that were committed by hand into the database (epic #25, step 4).
//
// Stories live in the database now. The Markdown files in src/content/stories are a frozen archive that the site never
// reads. If someone adds or changes a story file in git anyway (or you have a folder of them), this script brings them
// in. It PRINTS WHAT IT WOULD CHANGE and changes nothing unless you pass --apply.
//
// Usage:
//   node scripts/import-git-stories.mjs [--dir src/content/stories] [--public public] [--apply] [--force]
//   Docker: copy the folder in first, e.g.
//     docker compose cp ./stories imconnected:/tmp/stories && docker compose cp ./public-images imconnected:/tmp/public
//     docker compose exec imconnected node scripts/import-git-stories.mjs --dir /tmp/stories --public /tmp/public --apply
//
//   --dir     folder of .md story files (top level only; the file name without .md is the story's address)
//   --public  folder that holds images/ (a story's /images/... photos are read from <public>/images/...)
//   --apply   write the changes (default: only report)
//   --force   also overwrite a story that was published, edited or unpublished in the dashboard or Studio since its
//             last import. Without --force such a story is always left alone.
//
// What it does for each file:
//   * no story with that address in the database: it is created (live; a file with draft: true is skipped);
//   * a story that was only ever imported from git and whose text differs: it is updated;
//   * a story that was changed in the dashboard or Studio since (stories.source is not 'git', or stories.edited_at is
//     set): left alone, reported as "changed in the dashboard or Studio ... --force overwrites it with the file", unless --force;
//   * an identical story: unchanged.
// Photos are copied to DATA_DIR/media/stories/<slug>/<sha256>.<ext>. The site's page cache is in the server's memory, so
// the server shows the change within about 10 minutes (or at once after a restart), and search picks new stories up
// within about a minute. Use synthetic data in tests; never run this against a real server's data without a backup.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import { openDatabase, runMigrations, readMigrationsFromDir, dataDir } from '../src/lib/db/db-core.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : d; };
if (flag('--help') || flag('-h')) {
  console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').filter((l) => l.startsWith('//')).map((l) => l.slice(3)).join('\n'));
  process.exit(0);
}
const unknown = args.filter((a) => a.startsWith('--') && !['--dir', '--public', '--apply', '--force', '--help'].includes(a));
if (unknown.length) { console.error(`Unknown option ${unknown[0]}. Use --help.`); process.exit(2); }
const APPLY = flag('--apply');
const FORCE = flag('--force');
const DIR = path.resolve(opt('--dir', path.join(here, '../src/content/stories')));
const PUBLIC = path.resolve(opt('--public', path.join(here, '../public')));

// Sections, areas and limits come from the site's own definitions (src/lib/site.ts and limits.ts, so there is no second
// copy to drift). They are TypeScript files with only type annotations, which Node can load by stripping the types: built in
// from Node 22.18, behind --experimental-strip-types from 22.6 (package.json requires 22.22). On a Node that does not strip by
// default the script re-runs itself once with the flag, so it works on any 22.6+ image.
let site, limitsMod, blockMod, announcementMod, typesMod;
try {
  // The current definitions (issue #187), read from the database this run writes to; the defaults when nothing is saved.
  site = { ...(await import(path.join(here, '../src/lib/site.ts'))), ...(await import(path.join(here, '../src/lib/sections.ts'))) };
  limitsMod = await import(path.join(here, '../src/lib/limits.ts'));
  blockMod = await import(path.join(here, '../src/lib/story-blocks.ts'));
  announcementMod = await import(path.join(here, '../src/lib/announcement.ts'));
  typesMod = await import(path.join(here, '../src/lib/content-types.ts'));
} catch (err) {
  if (!process.env.IMPORT_STRIP_RETRY && /ERR_UNKNOWN_FILE_EXTENSION|Unknown file extension/.test(String(err?.code ?? err))) {
    const r = spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', ...process.argv.slice(1)], { stdio: 'inherit', env: { ...process.env, IMPORT_STRIP_RETRY: '1' } });
    process.exit(r.status ?? 2);
  }
  console.error('Cannot load src/lib/site.ts and limits.ts to check sections and limits:', err instanceof Error ? err.message : err);
  process.exit(2);
}
const LIMITS = limitsMod.LIMITS;

/** Same rule as src/lib/markdown.ts safeUrl: web, mail, tel, relative and anchor targets only. */
function safeUrl(raw) {
  const v = raw
    .replace(/&#x([0-9a-f]+);?/gi, (_, h) => String.fromCodePoint(Math.min(parseInt(h, 16), 0x10ffff)))
    .replace(/&#(\d+);?/g, (_, d) => String.fromCodePoint(Math.min(parseInt(d, 10), 0x10ffff)))
    .replace(/&(colon|tab|newline);/gi, (_, n) => ({ colon: ':', tab: '\t', newline: '\n' })[n.toLowerCase()])
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000- \u007f-\u009f]+/g, '')
    .toLowerCase();
  if (/^(https?:|mailto:|tel:)/.test(v)) return true;
  const colon = v.indexOf(':');
  if (colon === -1) return true;
  const stop = v.search(/[/?#]/);
  return stop !== -1 && stop < colon;
}
/** Link and image targets in Markdown text: [x](target "title"), ![x](target) and reference definitions. */
function linkTargets(md) {
  const out = [];
  for (const m of md.matchAll(/\]\(\s*<?([^)\s>]*)/g)) out.push(m[1]);
  for (const m of md.matchAll(/^ {0,3}\[[^\]]+\]:\s*<?(\S+)/gm)) out.push(m[1]);
  return out;
}

const MEDIA_TYPES = IMAGE_TYPES;
const SLUG = /^[a-z0-9][a-z0-9-]{0,159}$/;
const sha256 = (b) => createHash('sha256').update(b).digest('hex');
const str = (v) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : undefined);

function readStory(file) {
  const slug = path.basename(file, '.md');
  const text = fs.readFileSync(file, 'utf8').replace(/^﻿/, '');
  const m = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)([\s\S]*)$/.exec(text);
  if (!m) throw new Error('no front matter');
  const fm = YAML.parse(m[1]);
  if (!fm || typeof fm !== 'object') throw new Error('front matter is not a mapping');
  if (!SLUG.test(slug)) throw new Error('file name is not a valid story address (lowercase letters, digits and dashes)');
  const title = str(fm.title)?.trim();
  const author = str(fm.author)?.trim();
  if (!title) throw new Error('missing title');
  if (!author) throw new Error('missing author');
  // A retired section in a file means what replaced it (issue #188).
  const { section, area: placed } = site.currentPlace(str(fm.section) ?? '', str(fm.area) ?? '');
  if (!site.getSection(section)) throw new Error(`unknown section "${section}"`);
  const area = placed || undefined;
  if (!site.isValidArea(section, area)) throw new Error(`area "${area}" does not belong to section "${section}"`);
  const d = fm.date instanceof Date ? fm.date : new Date(String(fm.date));
  if (Number.isNaN(d.getTime())) throw new Error('missing or unreadable date');
  const date = d.toISOString().slice(0, 10);
  const photos = Array.isArray(fm.photos) ? fm.photos.map(String) : [];
  const photoAlts = Array.isArray(fm.photoAlts) ? fm.photoAlts.map(String) : [];
  // Captions (issue #84): the lead's, then each gallery photo's, in photo order; plain text up to 300 characters. Absent means none.
  const captionList = [...(str(fm.image) ? [String(fm.imageCaption ?? '')] : []), ...photos.map((_, i) => String((Array.isArray(fm.photoCaptions) ? fm.photoCaptions[i] : '') ?? ''))].map((c) => c.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').replace(/\s+/g, ' ').trim());
  if (captionList.some((c) => c.length > 300)) throw new Error('a photo caption is longer than 300 characters');
  const captions = captionList.some(Boolean) ? captionList : undefined;
  const image = str(fm.image) || undefined;
  const photoLayout = fm.photoLayout === undefined || fm.photoLayout === null ? 'one' : String(fm.photoLayout);
  if (!['one', 'twoUp', 'heroGrid', 'mosaic', 'stack', 'carousel', 'threeUp'].includes(photoLayout)) throw new Error(`unknown photoLayout "${photoLayout.slice(0, 40)}"`);
  // Story design (issue #193). Absent means "keep what the database has" (Standard for a new story).
  const storyDesign = fm.storyDesign === undefined || fm.storyDesign === null ? undefined : String(fm.storyDesign);
  if (storyDesign !== undefined && !['standard', 'feature', 'photoEssay', 'scrollScenes'].includes(storyDesign)) throw new Error(`unknown storyDesign "${storyDesign.slice(0, 40)}"`);
  const dropCap = fm.dropCap === undefined || fm.dropCap === null ? undefined : fm.dropCap === true;
  // Content type (issue #259). Absent means "keep what the database has".
  const contentType = fm.contentType === undefined || fm.contentType === null ? undefined : String(fm.contentType);
  if (contentType !== undefined && !typesMod.isContentType(contentType)) throw new Error(`unknown contentType "${contentType.slice(0, 40)}"`);
  if (contentType && fm.announcement) throw new Error('a story has one type: contentType or announcement, not both');
  if (contentType === 'document') throw new Error('a document and its PDF are added in the dashboard'); // issue #310
  const liveDetails = contentType === 'live' ? typesMod.normalizeLive(fm.liveStream, (v) => blockMod.parseStoryVideo(v)?.url ?? null) : null;
  // Same as the dashboard: every "<" becomes &lt; so no tag, comment or autolink can be stored.
  const storyBlocks = blockMod.escapeStoryBlocks(blockMod.normalizeStoryBlocks(fm.storyBlocks));
  // An image module can only show one of this story's own photos (its lead image or gallery), never another address.
  blockMod.assertOwnStoryImages(storyBlocks, [...(str(fm.image) ? [str(fm.image)] : []), ...photos]);
  blockMod.checkStoryBlockLength(storyBlocks);
  const photoFocus = Array.isArray(fm.photoFocus) ? fm.photoFocus.map((p) => ({ focalX: blockMod.focalPoint(p?.focalX), focalY: blockMod.focalPoint(p?.focalY), zoom: blockMod.photoZoom(p?.zoom), fit: blockMod.photoFit(p?.fit), fitFill: blockMod.photoFitFill(p?.fitFill) })) : [];
  const raw = (storyBlocks.length ? blockMod.storyBlocksToMarkdown(storyBlocks) : m[2]).replace(/\r\n?/g, '\n').trim();
  if (!raw) throw new Error('empty story text');
  if (raw.includes('<')) console.warn(`  note: ${slug} contains "<"; it is stored as &lt; and shown as plain text, never as markup`);
  const body = raw.replace(/</g, '&lt;');
  const bad = linkTargets(body).find((t) => !safeUrl(t));
  if (bad) throw new Error(`a link or image target is not a web, mail or tel link: ${bad.slice(0, 40)}`);
  if (body.replace(/&lt;/g, '<').length > LIMITS.bodyMax || body.length > 4 * LIMITS.bodyMax) throw new Error(`story text is longer than ${LIMITS.bodyMax} characters`);
  return {
    slug, title, dek: str(fm.dek) || undefined, section, additionalSections: fm.additionalSections === undefined ? undefined : site.normalizeAdditionalSections(fm.additionalSections, section), area, column: undefined, author, authorTitle: str(fm.authorTitle) || undefined,
    church: str(fm.church) || undefined, date, image, imageAlt: str(fm.imageAlt) || undefined, photoCredit: str(fm.photoCredit) || undefined,
    announcement: announcementMod.normalizeAnnouncement(fm.announcement), photos, photoAlts, captions, photoLayout, storyDesign, dropCap, contentType, liveDetails, storyBlocks, photoFocus, featured: fm.featured === true, draft: fm.draft === true, body,
  };
}

/** Resolve a story's photos to files (or remote addresses) without copying anything yet. */
function planPhotos(s) {
  if ((s.image ? 1 : 0) + s.photos.length > LIMITS.maxPhotos) throw new Error(`more than ${LIMITS.maxPhotos} photos`);
  const located = [];
  if (s.image) located.push({ src: s.image, kind: 'lead', alt: s.imageAlt ?? '' });
  s.photos.forEach((src, i) => located.push({ src, kind: 'gallery', alt: s.photoAlts[i] ?? '' }));
  return located.map((p, position) => {
    if (/^https:\/\//i.test(p.src)) return { ...p, position, remote: true };
    if (!/^\/images\/[A-Za-z0-9._\-/]+$/.test(p.src) || p.src.includes('..')) throw new Error(`photo address not allowed: ${p.src}`);
    const ext = path.extname(p.src).slice(1).toLowerCase().replace('jpeg', 'jpg');
    if (!MEDIA_TYPES[ext]) throw new Error(`photo is not a jpg, png, webp or avif: ${p.src}`);
    const file = path.join(PUBLIC, p.src);
    if (!file.startsWith(path.join(PUBLIC, 'images') + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) throw new Error(`photo file not found: ${p.src}`);
    if (fs.statSync(file).size > LIMITS.maxPhotoMB * 1024 * 1024) throw new Error(`photo is larger than ${LIMITS.maxPhotoMB} MB: ${p.src}`);
    const bytes = fs.readFileSync(file);
    if (sniffImage(bytes) !== ext) throw new Error(`photo is not really a ${ext} image: ${p.src}`);
    // Stored without hidden information (location and the like), like every other photo (photo-clean.mjs).
    const clean = cleanImage(bytes);
    if (!clean.ok) throw new Error(`the hidden information could not be removed from this photo (is the file damaged?): ${p.src}`);
    return { ...p, position, ext, file, bytes: clean.bytes, sha: sha256(clean.bytes), sentSha: sha256(bytes) };
  });
}

const db = openDatabase();
runMigrations(db, readMigrationsFromDir(path.join(here, '../src/lib/db/migrations')));
const mediaRoot = path.join(dataDir(), 'media');

let files;
try {
  files = fs.readdirSync(DIR).filter((f) => f.endsWith('.md')).sort();
} catch {
  console.error(`Cannot read the stories folder ${DIR}`);
  process.exit(2);
}
console.log(`${APPLY ? 'APPLY' : 'DRY RUN (nothing will be changed; add --apply)'}${FORCE ? ' with --force' : ''}\nStories folder: ${DIR}\nData folder:    ${dataDir()}\n`);

/**
 * The extra sections to store. What the file asks for is checked strictly; a file that does not say keeps the stored list;
 * either way, sections the row holds that this version does not know stay (issue #188).
 */
const heldBy = (row, section) => site.readAdditionalSections(row?.additional_sections, row?.extra_sections, section);
const additionalFor = (requested, row, section) => site.keepUnknownSections(
  requested === undefined ? heldBy(row, section) : site.normalizeAdditionalSections(requested, section),
  heldBy(row), section);

const same = (row, s) =>
  row.title === s.title && (row.dek ?? undefined) === s.dek && row.section === s.section && (row.area ?? undefined) === s.area && (row.story_column || undefined) === s.column &&
  row.author === s.author && (row.author_title ?? undefined) === s.authorTitle && (row.church ?? undefined) === s.church && row.date === s.date &&
  (row.image ?? undefined) === s.image && (row.image_alt ?? undefined) === s.imageAlt && (row.photo_credit ?? undefined) === s.photoCredit &&
  row.photos === JSON.stringify(s.photos) && row.photo_alts === JSON.stringify(s.photoAlts) && row.photo_layout === s.photoLayout && JSON.stringify(heldBy(row, s.section)) === JSON.stringify(s.additionalSections) && (row.announcement ?? null) === (s.announcement ? JSON.stringify(s.announcement) : null) && (row.story_blocks ?? '[]') === JSON.stringify(s.storyBlocks) && (row.featured === 1) === s.featured &&
  (s.storyDesign === undefined || row.story_design === s.storyDesign) && (s.dropCap === undefined || (row.drop_cap === 1) === s.dropCap) &&
  (s.contentType === undefined || (row.content_type === s.contentType && (row.content_details ?? null) === (s.liveDetails ? JSON.stringify(s.liveDetails) : null))) &&
  (row.draft === 1) === s.draft && String(row.body).replace(/\r\n?/g, '\n').trim() === s.body &&
  db.prepare('SELECT focal_x, focal_y, zoom, fit, fit_fill, caption FROM story_photos WHERE story_id = ? ORDER BY position').all(row.id).every((p, i) => p.focal_x === (s.photoFocus[i]?.focalX ?? 50) && p.focal_y === (s.photoFocus[i]?.focalY ?? 50) && p.zoom === (s.photoFocus[i]?.zoom ?? 1) && p.fit === (s.photoFocus[i]?.fit ?? 'cover') && p.fit_fill === (s.photoFocus[i]?.fitFill ?? 'blur') && p.caption === (s.captions?.[i] ?? ''));

const tally = { created: 0, updated: 0, unchanged: 0, skipped: 0, errors: 0 };
for (const f of files) {
  const slug = path.basename(f, '.md');
  try {
    const s = readStory(path.join(DIR, f));
    const row = db.prepare('SELECT * FROM stories WHERE slug = ?').get(slug);
    if (row && blockMod.readStoredStoryBlocks(row.story_blocks) === null) { tally.skipped++; console.log(`  skip     ${slug}  (its modules are from a newer version of the site: left exactly as it is, even with --force)`); continue; }
    // A newer version filed it in a section this one does not know: the file would move it, so it is left alone.
    if (row && !site.getSection(row.section)) { tally.skipped++; console.log(`  skip     ${slug}  (it is filed under a section this version of the site does not know, “${row.section}”: left exactly as it is, even with --force)`); continue; }
    const requestedAdditionalSections = s.additionalSections;
    s.additionalSections = additionalFor(requestedAdditionalSections, row, s.section);
    // Issue #187: a file without a category does not clear the one the story has where a category is optional.
    if (row && s.area === undefined && row.section === s.section && !site.requiresArea(s.section)) s.area = row.area ?? undefined;
    const edited = row && (row.source !== 'git' || row.edited_at !== null);
    if (row && edited && !FORCE) { tally.skipped++; console.log(`  skip     ${slug}  (changed in the dashboard or Studio since its last import, or unpublished or republished there: the database copy is newer than this file, so it is left alone. --force overwrites it with this file)`); continue; }
    if (!row && s.draft) { tally.skipped++; console.log(`  skip     ${slug}  (draft: true, not published)`); continue; }
    const plan = planPhotos(s); // also checks the photos exist
    if (row && !edited && same(row, s) && (row.status === 'live') === !s.draft) { tally.unchanged++; console.log(`  same     ${slug}`); continue; }
    const action = row ? 'update' : 'create';
    console.log(`  ${action.padEnd(8)} ${slug}${row && edited ? '  (--force: overwriting dashboard edits)' : ''}${s.draft ? '  (draft: true -> unpublished)' : ''}  [${plan.length} photo${plan.length === 1 ? '' : 's'}]`);
    tally[row ? 'updated' : 'created']++;
    if (!APPLY) continue;

    // Photos first (content-addressed, no transaction open), then one transaction for the story.
    const rows = [];
    const made = [];
    try {
      for (const p of plan) {
        if (p.remote) { rows.push({ position: p.position, kind: p.kind, path: null, url: p.src, alt: p.alt, sha256: null, bytes: null }); continue; }
        // As src/lib/photo-identity.ts does: if the library knows the file as it is, note that the cleaned one is the same picture.
        if (p.sentSha !== p.sha && db.prepare('SELECT 1 FROM library_photos WHERE sha256 = ?').get(p.sentSha)) {
          db.prepare('INSERT OR IGNORE INTO app_state (key, value, updated_at) VALUES (?, ?, ?)').run(`photo_twin:${p.sentSha}`, p.sha, Date.now());
        }
        const rel = `stories/${slug}/${p.sha}.${p.ext}`;
        const dest = path.join(mediaRoot, rel);
        if (!fs.existsSync(dest)) {
          fs.mkdirSync(path.dirname(dest), { recursive: true });
          const tmp = path.join(path.dirname(dest), `.${randomBytes(6).toString('hex')}.tmp`);
          fs.writeFileSync(tmp, p.bytes, { flag: 'wx' });
          fs.renameSync(tmp, dest);
          made.push(dest);
        }
        rows.push({ position: p.position, kind: p.kind, path: rel, url: null, alt: p.alt, sha256: p.sha, bytes: p.bytes.length });
      }
      const now = Date.now();
      const status = s.draft ? 'unpublished' : 'live';
      db.exec('BEGIN IMMEDIATE');
      try {
        const current = db.prepare('SELECT additional_sections, extra_sections, story_blocks FROM stories WHERE slug=?').get(slug);
        if (current && blockMod.readStoredStoryBlocks(current.story_blocks) === null) throw new Error('its modules are from a newer version of the site: left as it is');
        s.additionalSections = additionalFor(requestedAdditionalSections, current, s.section);
        const cols = [s.title, s.dek ?? null, s.section, s.area ?? null, '', s.author, s.authorTitle ?? null, s.church ?? null, s.date, s.image ?? null, s.imageAlt ?? null, s.photoCredit ?? null,
          JSON.stringify(s.photos), JSON.stringify(s.photoAlts), s.featured ? 1 : 0, s.draft ? 1 : 0, s.body, status, 'git', Date.parse(s.date), now, sha256(JSON.stringify([s, rows])), s.photoLayout, JSON.stringify(s.storyBlocks), s.announcement ? JSON.stringify(s.announcement) : null, ...site.splitAdditionalSections(s.additionalSections)];
        let id;
        if (row) {
          id = Number(row.id);
          db.prepare(`UPDATE stories SET title=?, dek=?, section=?, area=?, story_column=?, author=?, author_title=?, church=?, date=?, image=?, image_alt=?, photo_credit=?,
            photos=?, photo_alts=?, featured=?, draft=?, body=?, status=?, source=?, published_at=?, updated_at=?, content_hash=?, photo_layout=?, story_blocks=?, announcement=?, additional_sections=?, extra_sections=?, edited_at=NULL, first_live_at=COALESCE(first_live_at, ?), rev=rev+1 WHERE id = ?`).run(...cols, cols[19], id);
          db.prepare('DELETE FROM story_photos WHERE story_id = ?').run(id);
        } else {
          id = Number(db.prepare(`INSERT INTO stories (title, dek, section, area, story_column, author, author_title, church, date, image, image_alt, photo_credit,
            photos, photo_alts, featured, draft, body, status, source, published_at, updated_at, content_hash, photo_layout, story_blocks, announcement, additional_sections, extra_sections, first_live_at, slug) VALUES (${Array(cols.length + 2).fill('?').join(',')})`).run(...cols, cols[19], slug).lastInsertRowid);
        }
        if (s.contentType !== undefined) {
          db.prepare('UPDATE stories SET content_type = ?, content_details = ?, rev = rev + 1 WHERE id = ?').run(s.contentType, s.liveDetails ? JSON.stringify(s.liveDetails) : null, id);
        } else if (s.announcement) {
          db.prepare("UPDATE stories SET content_type = '', content_details = NULL, rev = rev + 1 WHERE id = ?").run(id);
        }
        if (s.storyDesign !== undefined || s.dropCap !== undefined) {
          db.prepare('UPDATE stories SET story_design = COALESCE(?, story_design), drop_cap = COALESCE(?, drop_cap), rev = rev + 1 WHERE id = ?').run(s.storyDesign ?? null, s.dropCap === undefined ? null : s.dropCap ? 1 : 0, id);
        }
        const ins = db.prepare('INSERT INTO story_photos (story_id, position, kind, path, url, alt, sha256, bytes, focal_x, focal_y, zoom, fit, fit_fill, caption) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
        for (const r of rows) ins.run(id, r.position, r.kind, r.path, r.url, r.alt, r.sha256, r.bytes, s.photoFocus[r.position]?.focalX ?? 50, s.photoFocus[r.position]?.focalY ?? 50, s.photoFocus[r.position]?.zoom ?? 1, s.photoFocus[r.position]?.fit ?? 'cover', s.photoFocus[r.position]?.fitFill ?? 'blur', s.captions?.[r.position] ?? '');
        db.exec('COMMIT');
      } catch (err) {
        try { db.exec('ROLLBACK'); } catch { /* already rolled back */ }
        throw err;
      }
    } catch (err) {
      for (const f2 of made) { try { fs.rmSync(f2, { force: true }); } catch { /* best effort */ } }
      throw err;
    }
  } catch (err) {
    tally.errors++;
    console.log(`  ERROR    ${slug}  ${err instanceof Error ? err.message : 'unknown error'}`);
  }
}
console.log(`\n${APPLY ? 'Done' : 'Would change'}: ${tally.created} created, ${tally.updated} updated, ${tally.unchanged} unchanged, ${tally.skipped} left alone, ${tally.errors} errors.`);
if (!APPLY && (tally.created || tally.updated)) console.log('Nothing was written. Run again with --apply to make these changes.');
if (APPLY && (tally.created || tally.updated)) console.log('The running server shows the changes within about 10 minutes (immediately after a restart).');
db.close();
process.exit(tally.errors ? 1 : 0);
