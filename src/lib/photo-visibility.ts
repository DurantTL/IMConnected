// Which story photos an address may open (a photo of an unpublished story must not open for anyone who has its address).
//
// A file in media/stories/<slug>/ opens while the story <slug> is live and not a draft. That includes a photo since
// replaced on that story, which a sent newsletter may still show. It also opens while another live story or page shows it (by its
// own address in a photo, the text or an announcement). Everything else is the same 404 as a file that never existed.
import { TYPE_SQL } from './content-types';
import { hiddenKindSql } from './features';
import { getDb } from './db';
import { cacheGeneration } from './public-cache';
import { isAdopted } from './story-adopt';

/** How long a photo address may be kept before it is asked for again: the longest an unpublished photo stays visible. */
export const PHOTO_MAX_AGE = 300;
export const PHOTO_CACHE_CONTROL = `public, max-age=${PHOTO_MAX_AGE}, must-revalidate`;

// A story of a type that is turned off (issue #296) is not on the site, so its photos follow its page.
const live = (alias = '') => `${alias}status = 'live' AND ${alias}draft = 0${hiddenKindSql(alias)}`;
/** The list below is rebuilt after any story write here, and after this long for writes by another process. */
const REFS_TTL_MS = 60_000;

function storyState(slug: string): 'live' | 'off' | 'none' {
  const r = getDb().prepare(`SELECT (${live()}) AS live FROM stories WHERE slug = ?`).get(slug) as { live: number } | undefined;
  return !r ? 'none' : r.live ? 'live' : 'off';
}

const ADDRESS = /\/(media|images)\/stories\/([A-Za-z0-9][A-Za-z0-9._-]{0,150})\/([A-Za-z0-9][A-Za-z0-9._-]{0,150})/g;
let refs: { generation: number; until: number; set: Set<string> } | null = null;

/** Photo addresses in another story's folder that live stories show. Rare, so it is one remembered list, not a lookup. */
function elsewhere(): Set<string> {
  const generation = cacheGeneration();
  if (refs && refs.generation === generation && refs.until > Date.now()) return refs.set;
  const set = new Set<string>();
  const add = (slug: string, text: unknown) => {
    if (typeof text !== 'string' || !text.includes('/stories/')) return;
    for (const m of text.matchAll(ADDRESS)) if (m[2] !== slug) set.add(m[0]);
  };
  const db = getDb();
  for (const s of db.prepare(`SELECT slug, image, photos, body, announcement FROM stories WHERE ${live()}`).iterate() as Iterable<Record<string, unknown>>) {
    for (const column of ['image', 'photos', 'body', 'announcement']) add(String(s.slug), s[column]);
  }
  for (const p of db.prepare(`SELECT s.slug, sp.path, sp.url FROM story_photos sp JOIN stories s ON s.id = sp.story_id WHERE ${live('s.')}`).iterate() as Iterable<Record<string, unknown>>) {
    add(String(p.slug), p.path ? `/media/${p.path}` : p.url);
  }
  // A live simple page (issue #189) may show a story photo in its text.
  for (const p of db.prepare('SELECT live_content FROM pages WHERE live = 1').iterate() as Iterable<Record<string, unknown>>) add('', p.live_content);
  refs = { generation, until: Date.now() + REFS_TTL_MS, set };
  return set;
}

/** May /media/stories/<slug>/<file> be sent? Throws when the database can't be read (the route answers 503). */
export function mediaPhotoVisible(slug: string, file: string): boolean {
  return storyState(slug) === 'live' || elsewhere().has(`/media/stories/${slug}/${file}`);
}

/**
 * The same for the older /images/stories/<folder>/<file> (the frozen archive in the build). Before the one-time adoption
 * there are no rows yet, and nothing can have been unpublished.
 */
export function archivePhotoVisible(folder: string, file: string): boolean {
  const state = storyState(folder);
  return state === 'live' || elsewhere().has(`/images/stories/${folder}/${file}`) || (state === 'none' && !isAdopted());
}

/** May /media/stories/<slug>/<file>.pdf be sent? Only the PDF the story shows now, while it is on the site (issue #310). */
export function documentVisible(slug: string, file: string): boolean {
  return !!getDb().prepare(`SELECT 1 FROM stories WHERE slug = ? AND ${live()} AND (${TYPE_SQL()}) = 'document' AND json_extract(document, '$.file') = ?`).get(slug, file);
}
