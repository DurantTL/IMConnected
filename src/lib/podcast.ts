// The podcast feed (issue #310): its settings (one version-checked row, podcast_settings) and the RSS made from live
// podcast items with an uploaded recording. Off by default (the "podcastfeed" feature); /podcast.xml answers 404 until it
// is on and the settings are complete. What Apple and Spotify ask of a feed is noted in docs/STORAGE.md.
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { audioType } from './audio-files';
import { audit } from './auth/audit';
import { getDb } from './db';
import { siteUrl } from './draft-http';
import { tx } from './drafts';
import { featureOn, hiddenKindSql } from './features';
import { imageSizeOfBytes } from './image-size';
import { mediaDir } from './media';
import { EMAIL } from './organization-rules';
import { organization } from './organization';
import { intakeImage } from './photo-identity';
import { AUDIO_KEY, readStoredStoryBlocks, walkStoryBlocks } from './story-blocks';
import { readEpisode, TYPE_SQL } from './content-types';

export const FEED_PATH = '/podcast.xml';
export const PICTURE_FILE = /^[0-9a-f]{64}\.(?:jpg|png)$/;
export const PICTURE_MB = 10;

/** Apple's category list (podcasters.apple.com/support/1691-apple-podcasts-categories, read 2026-12-26). */
export const CATEGORIES: Readonly<Record<string, readonly string[]>> = {
  'Arts': ['Books', 'Design', 'Fashion & Beauty', 'Food', 'Performing Arts', 'Visual Arts'],
  'Business': ['Careers', 'Entrepreneurship', 'Investing', 'Management', 'Marketing', 'Non-Profit'],
  'Comedy': ['Comedy Interviews', 'Improv', 'Stand-Up'],
  'Education': ['Courses', 'How To', 'Language Learning', 'Self-Improvement'],
  'Fiction': ['Comedy Fiction', 'Drama', 'Science Fiction'],
  'Government': [],
  'History': [],
  'Health & Fitness': ['Alternative Health', 'Fitness', 'Medicine', 'Mental Health', 'Nutrition', 'Sexuality'],
  'Kids & Family': ['Education for Kids', 'Parenting', 'Pets & Animals', 'Stories for Kids'],
  'Leisure': ['Animation & Manga', 'Automotive', 'Aviation', 'Crafts', 'Games', 'Hobbies', 'Home & Garden', 'Video Games'],
  'Music': ['Music Commentary', 'Music History', 'Music Interviews'],
  'News': ['Business News', 'Daily News', 'Entertainment News', 'News Commentary', 'Politics', 'Sports News', 'Tech News'],
  'Religion & Spirituality': ['Buddhism', 'Christianity', 'Hinduism', 'Islam', 'Judaism', 'Religion', 'Spirituality'],
  'Science': ['Astronomy', 'Chemistry', 'Earth Sciences', 'Life Sciences', 'Mathematics', 'Natural Sciences', 'Nature', 'Physics', 'Social Sciences'],
  'Society & Culture': ['Documentary', 'Personal Journals', 'Philosophy', 'Places & Travel', 'Relationships'],
  'Sports': ['Baseball', 'Basketball', 'Cricket', 'Fantasy Sports', 'Football', 'Golf', 'Hockey', 'Rugby', 'Running', 'Soccer', 'Swimming', 'Tennis', 'Volleyball', 'Wilderness', 'Wrestling'],
  'Technology': [],
  'True Crime': [],
  'TV & Film': ['After Shows', 'Film History', 'Film Interviews', 'Film Reviews', 'TV Reviews'],
};
/** Each choice as the form posts it: "Category" or "Category|Subcategory". */
export const CATEGORY_VALUES: readonly string[] = Object.entries(CATEGORIES).flatMap(([name, subs]) => [name, ...subs.map((s) => `${name}|${s}`)]);

export const LANGUAGES: readonly [string, string][] = [['en-us', 'English (United States)'], ['en', 'English'], ['es', 'Spanish'], ['es-mx', 'Spanish (Mexico)'], ['fr', 'French'], ['pt-br', 'Portuguese (Brazil)'], ['de', 'German'], ['ko', 'Korean'], ['zh-cn', 'Chinese (Simplified)'], ['tl', 'Tagalog'], ['ru', 'Russian'], ['uk', 'Ukrainian'], ['rw', 'Kinyarwanda'], ['sw', 'Swahili'], ['my', 'Burmese'], ['vi', 'Vietnamese']];

export const TEXT_FIELDS = { title: 200, description: 3900, language: 10, category: 80, contactName: 100, contactEmail: 254 } as const;
export type TextField = keyof typeof TEXT_FIELDS;
export const FIELD_LABEL: Record<TextField | 'picture' | 'explicit', string> = { title: 'Show title', description: 'Description', picture: 'Picture', language: 'Language', category: 'Category', contactName: 'Contact name', contactEmail: 'Contact email', explicit: 'Explicit content' };
export type PodcastSettings = Record<TextField, string> & { explicit: boolean; picture: string; feedId: string };
const EMPTY: PodcastSettings = { title: '', description: '', language: 'en-us', category: '', contactName: '', contactEmail: '', explicit: false, picture: '', feedId: '' };

/** Characters XML 1.0 has no way to carry (control characters, lone surrogates, two non-characters). */
const NOT_XML = /[^\t\n\r\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu;
export const xml = (value: string): string => value.replace(NOT_XML, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

interface Row { data: string; version: number; updated_by: number | null; updated_at: number }
const stored = () => getDb().prepare('SELECT data, version, updated_by, updated_at FROM podcast_settings WHERE id = 1').get() as Row | undefined;
function parsed(raw: string | undefined): Record<string, unknown> {
  try { const v = JSON.parse(raw ?? '{}') as unknown; return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}; } catch { return {}; }
}
function read(raw: string | undefined): PodcastSettings {
  const all = parsed(raw), out: PodcastSettings = { ...EMPTY };
  for (const key of Object.keys(TEXT_FIELDS) as TextField[]) if (typeof all[key] === 'string') out[key] = (all[key] as string).slice(0, TEXT_FIELDS[key]);
  out.explicit = all.explicit === true;
  if (typeof all.picture === 'string' && PICTURE_FILE.test(all.picture)) out.picture = all.picture;
  if (typeof all.feedId === 'string' && /^[0-9a-f]{16}$/.test(all.feedId)) out.feedId = all.feedId;
  return out;
}
export function podcastView() {
  const row = stored();
  const who = row?.updated_by ? (getDb().prepare('SELECT name FROM users WHERE id = ?').get(row.updated_by) as { name: string } | undefined)?.name : undefined;
  return { value: read(row?.data), version: row?.version ?? 0, changedBy: row ? who || 'Someone who no longer has an account' : null, changedAt: row?.updated_at ?? null };
}

export const pictureFile = (name: string) => path.join(mediaDir(), 'podcast', name);

/** What still keeps the feed closed, in the screen's words. */
export function podcastMissing(s: PodcastSettings): string[] {
  const out: string[] = [];
  if (!featureOn('podcasts')) out.push('“Podcast or audio” turned on under Settings, Features');
  for (const key of ['title', 'description'] as const) if (!s[key]) out.push(FIELD_LABEL[key]);
  if (!s.picture || !fs.existsSync(pictureFile(s.picture))) out.push(FIELD_LABEL.picture);
  if (!LANGUAGES.some(([v]) => v === s.language)) out.push(FIELD_LABEL.language);
  if (!CATEGORY_VALUES.includes(s.category)) out.push(FIELD_LABEL.category);
  for (const key of ['contactName', 'contactEmail'] as const) if (!s[key]) out.push(FIELD_LABEL[key]);
  return out;
}

/** A show picture as Apple asks: a square JPEG or PNG, 1400 to 3000 pixels. Cleaned like every photo. */
function takePicture(bytes: Uint8Array): { error: string } | { name: string; bytes: Uint8Array } {
  if (bytes.length > PICTURE_MB * 1024 * 1024) return { error: `The picture is larger than ${PICTURE_MB} MB.` };
  const clean = intakeImage(bytes);
  if (!clean.ok || (clean.ext !== 'jpg' && clean.ext !== 'png')) return { error: 'The picture must be a JPEG or PNG file.' };
  const size = imageSizeOfBytes(Buffer.from(clean.bytes));
  if (!size) return { error: 'The picture’s size could not be read.' };
  if (size.width !== size.height || size.width < 1400 || size.width > 3000) return { error: `The picture must be square, 1400 to 3000 pixels on each side. This one is ${size.width} by ${size.height}.` };
  return { name: `${createHash('sha256').update(clean.bytes).digest('hex')}.${clean.ext}`, bytes: clean.bytes };
}

export type PodcastSave = { status: 'saved' | 'unchanged' | 'conflict' } | { status: 'invalid'; error: string; field: TextField | 'picture' };

/** Version-checked. Parts may be left empty (the feed stays closed); the audit entry names fields, never their values. */
export function savePodcast(input: Record<string, string>, explicit: boolean, picture: Uint8Array | null, expected: number, userId: number, ip: string): PodcastSave {
  const next = {} as Record<TextField, string>;
  for (const key of Object.keys(TEXT_FIELDS) as TextField[]) {
    const raw = (input[key] ?? '').replace(NOT_XML, '');
    next[key] = (key === 'description' ? raw.replace(/\r\n?/g, '\n') : raw.replace(/\s+/g, ' ')).trim();
    if (next[key].length > TEXT_FIELDS[key]) return { status: 'invalid', field: key, error: `${FIELD_LABEL[key]} is longer than ${TEXT_FIELDS[key]} characters.` };
  }
  if (next.language && !LANGUAGES.some(([v]) => v === next.language)) return { status: 'invalid', field: 'language', error: 'Choose a language from the list.' };
  if (next.category && !CATEGORY_VALUES.includes(next.category)) return { status: 'invalid', field: 'category', error: 'Choose a category from the list.' };
  if (next.contactEmail && !EMAIL.test(next.contactEmail)) return { status: 'invalid', field: 'contactEmail', error: 'Contact email must be an email address like name@example.org.' };
  let chosen: { name: string; bytes: Uint8Array } | null = null;
  if (picture?.length) {
    const taken = takePicture(picture);
    if ('error' in taken) return { status: 'invalid', field: 'picture', error: taken.error };
    chosen = taken;
  }
  let replaced = '';
  const saved = tx((): PodcastSave => {
    const row = stored();
    if ((row?.version ?? 0) !== expected) return { status: 'conflict' };
    const before = read(row?.data);
    const after: PodcastSettings = { ...next, explicit, picture: chosen?.name ?? before.picture, feedId: before.feedId || randomBytes(8).toString('hex') };
    const fields = (Object.keys(FIELD_LABEL) as (TextField | 'picture' | 'explicit')[]).filter((k) => before[k] !== after[k]);
    if (row ? !fields.length : JSON.stringify({ ...after, feedId: '' }) === JSON.stringify(EMPTY)) return { status: 'unchanged' };
    if (chosen) {
      fs.mkdirSync(path.dirname(pictureFile(chosen.name)), { recursive: true });
      fs.writeFileSync(pictureFile(chosen.name), chosen.bytes, { flush: true });
    }
    // What this release does not know (a later one added it) is kept.
    getDb().prepare('INSERT INTO podcast_settings (id, data, version, updated_by, updated_at) VALUES (1, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data, version = excluded.version, updated_by = excluded.updated_by, updated_at = excluded.updated_at')
      .run(JSON.stringify({ ...parsed(row?.data), ...after }), expected + 1, userId, Date.now());
    audit('podcast.update', { userId, target: 'site:podcast', detail: { version: expected + 1, fields }, ip });
    if (before.picture !== after.picture) replaced = before.picture;
    return { status: 'saved' };
  });
  // The picture it replaces is no longer used anywhere. Only now, when the change is certain.
  if (replaced) fs.rmSync(pictureFile(replaced), { force: true });
  return saved;
}

/** RFC 2822, as RSS asks: "Fri, 25 Dec 2026 15:00:00 +0000". */
const rfc2822 = (at: number) => new Date(at).toUTCString().replace(/GMT$/, '+0000');

interface Item { id: number; slug: string; title: string; dek: string | null; story_blocks: string | null; published_at: number; episode: string | null }

/** The whole feed, or null while it is closed. Nothing but live podcast items with an uploaded recording is read. */
export function podcastFeed(): string | null {
  if (!featureOn('podcastfeed')) return null;
  const s = podcastView().value;
  if (podcastMissing(s).length) return null;
  const site = siteUrl();
  const rows = getDb().prepare(`SELECT id, slug, title, dek, story_blocks, COALESCE(first_live_at, published_at) AS published_at, episode FROM stories
      WHERE status = 'live' AND draft = 0 AND (${TYPE_SQL()}) = 'audio'${hiddenKindSql()} ORDER BY COALESCE(first_live_at, published_at) DESC, id DESC`).all() as unknown as Item[];
  const items = rows.flatMap((row) => {
    const block = walkStoryBlocks(readStoredStoryBlocks(row.story_blocks) ?? []).find((b) => b.type === 'audio' && b.file && AUDIO_KEY.test(b.file));
    if (!block?.file) return [];
    let length: number;
    try { length = fs.statSync(path.join(mediaDir(), 'stories', row.slug, block.file)).size; } catch { return []; }
    const episode = readEpisode(row.episode), seconds = block.seconds || episode?.seconds;
    const page = `${site}/stories/${encodeURIComponent(row.slug)}/`;
    return [[
      '    <item>',
      `      <title>${xml(row.title)}</title>`,
      `      <link>${xml(page)}</link>`,
      `      <description>${xml(row.dek || row.title)}</description>`,
      // The story's row, never its words or address, so an edited story stays the same episode.
      `      <guid isPermaLink="false">podcast-${s.feedId}-${row.id}</guid>`,
      `      <pubDate>${rfc2822(row.published_at)}</pubDate>`,
      `      <enclosure url="${xml(`${site}/media/stories/${encodeURIComponent(row.slug)}/${block.file}`)}" length="${length}" type="${audioType(block.file)}"/>`,
      seconds ? `      <itunes:duration>${seconds}</itunes:duration>` : '',
      episode?.season ? `      <itunes:season>${episode.season}</itunes:season>` : '',
      episode?.number ? `      <itunes:episode>${episode.number}</itunes:episode>` : '',
      '    </item>',
    ].filter(Boolean).join('\n')];
  });
  const [category, sub] = s.category.split('|');
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:atom="http://www.w3.org/2005/Atom">',
    '  <channel>',
    `    <title>${xml(s.title)}</title>`,
    `    <link>${xml(`${site}/`)}</link>`,
    `    <atom:link href="${xml(site + FEED_PATH)}" rel="self" type="application/rss+xml"/>`,
    `    <description>${xml(s.description)}</description>`,
    `    <language>${xml(s.language)}</language>`,
    `    <itunes:author>${xml(organization().publisher || s.contactName)}</itunes:author>`,
    '    <itunes:owner>',
    `      <itunes:name>${xml(s.contactName)}</itunes:name>`,
    `      <itunes:email>${xml(s.contactEmail)}</itunes:email>`,
    '    </itunes:owner>',
    `    <itunes:image href="${xml(`${site}/media/podcast/${s.picture}`)}"/>`,
    sub ? `    <itunes:category text="${xml(category)}">\n      <itunes:category text="${xml(sub)}"/>\n    </itunes:category>` : `    <itunes:category text="${xml(category)}"/>`,
    `    <itunes:explicit>${s.explicit}</itunes:explicit>`,
    ...items,
    '  </channel>',
    '</rss>',
    '',
  ].join('\n');
}
