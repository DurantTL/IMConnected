// The library's filter whitelist and SQL (issue #183). Pure: no database and no imports, so a test can read the query plan.
export const LIBRARY_PER_PAGE = 24;
export const LIBRARY_QUERY_MAX = 200;

export const LIBRARY_SORTS = ['newest', 'oldest', 'used'] as const;
/** 'hidden' is for people who may manage the library; listLibrary ignores it for everyone else. */
export const LIBRARY_SOURCES = ['all', 'uploads', 'stories', 'hidden'] as const;
export interface LibraryFilter {
  q: string;
  source: (typeof LIBRARY_SOURCES)[number];
  sort: (typeof LIBRARY_SORTS)[number];
  /** 'missing' = only photos without a description. */
  details: '' | 'missing';
  page: number;
}

export const SHA = /^[0-9a-f]{64}$/;
export const flat = (v: string) => v.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim();

/** Every parameter is whitelisted; an unknown value is the default. */
export function parseLibraryFilter(params: URLSearchParams): LibraryFilter {
  const pick = <T extends string>(list: readonly T[], v: string | null, fallback: T): T => ((list as readonly string[]).includes(v ?? '') ? (v as T) : fallback);
  const page = params.get('page') ?? '';
  return {
    q: flat(params.get('q') ?? '').slice(0, LIBRARY_QUERY_MAX),
    source: pick(LIBRARY_SOURCES, params.get('source'), 'all'),
    sort: pick(LIBRARY_SORTS, params.get('sort'), 'newest'),
    details: params.get('details') === 'missing' ? 'missing' : '',
    page: /^[1-9]\d{0,5}$/.test(page) ? Number(page) : 1,
  };
}

/** A list address that leaves out every default. `base` is a fixed path of ours; `extra` holds the picker's draft id. */
export function libraryHref(base: string, f: LibraryFilter, over: Partial<LibraryFilter> = {}, extra: Record<string, string> = {}): string {
  const g = { ...f, ...over };
  const q = new URLSearchParams(extra);
  if (g.q) q.set('q', g.q);
  if (g.source !== 'all') q.set('source', g.source);
  if (g.sort !== 'newest') q.set('sort', g.sort);
  if (g.details) q.set('details', g.details);
  if (g.page > 1) q.set('page', String(g.page));
  const s = q.toString();
  return s ? `${base}?${s}` : base;
}

export const LIVE = "s.status = 'live' AND s.draft = 0";
const LIVE_CTE = `
  live(sha, uses, at) AS (
    SELECT sp.sha256, COUNT(DISTINCT sp.story_id), MAX(s.published_at)
    FROM story_photos sp JOIN stories s ON s.id = sp.story_id
    WHERE sp.sha256 IS NOT NULL AND sp.path IS NOT NULL AND ${LIVE}
    GROUP BY sp.sha256
  )`;
/**
 * The one definition of what the library holds: live story photos and library uploads, one row per picture, without the
 * ones somebody stopped offering. `hidden` asks for exactly those instead (managers only).
 */
export const itemsSql = (hidden = false): string => (hidden ? `${LIVE_CTE},
  items(sha, uses, at, uploaded) AS (
    SELECT l.sha256, COALESCE(live.uses, 0), l.updated_at, l.uploaded FROM library_photos l LEFT JOIN live ON live.sha = l.sha256 WHERE l.hidden = 1
  )` : `${LIVE_CTE},
  items(sha, uses, at, uploaded) AS (
    SELECT sha, SUM(uses), MAX(at), MAX(up) FROM (
      SELECT sha, uses, at, 0 AS up FROM live
      UNION ALL SELECT sha256, 0, created_at, 1 FROM library_photos WHERE uploaded = 1
    ) WHERE sha NOT IN (SELECT sha256 FROM library_photos WHERE hidden = 1) GROUP BY sha
  )`);

export const ORDER: Record<LibraryFilter['sort'], string> = { newest: 'i.at DESC, i.sha', oldest: 'i.at ASC, i.sha', used: 'i.uses DESC, i.at DESC, i.sha' };

/** The SQL of one library page and its count. Exported so a test can read the query plan. */
export function libraryQuery(f: LibraryFilter): { with: string; where: string; args: string[] } {
  const where: string[] = [];
  const args: string[] = [];
  let cte = itemsSql(f.source === 'hidden');
  if (f.q) {
    const like = `%${f.q.replace(/[\\%_]/g, '\\$&')}%`;
    const col = (c: string) => `${c} LIKE ? ESCAPE '\\'`;
    cte += `,
  matched(sha) AS (
    SELECT sha256 FROM library_photos WHERE ${['alt', 'caption', 'credit'].map(col).join(' OR ')}
    UNION SELECT sp.sha256 FROM story_photos sp JOIN stories s ON s.id = sp.story_id
      WHERE sp.sha256 IS NOT NULL AND ${LIVE} AND (${['sp.alt', 'sp.caption', 's.title', 's.photo_credit'].map(col).join(' OR ')})
  )`;
    args.push(like, like, like, like, like, like, like);
    where.push('i.sha IN (SELECT sha FROM matched)');
  }
  if (f.source === 'uploads') where.push('i.uploaded = 1');
  if (f.source === 'stories') where.push('i.uses > 0');
  // The description shown: saved in the library, else a live story's (any that has one), else what the uploader typed.
  if (f.details === 'missing') {
    where.push(`COALESCE((SELECT l.alt FROM library_photos l WHERE l.sha256 = i.sha AND l.curated = 1),
      CASE WHEN i.uses > 0 THEN (SELECT MAX(sp.alt) FROM story_photos sp JOIN stories s ON s.id = sp.story_id WHERE sp.sha256 = i.sha AND ${LIVE})
      ELSE (SELECT l.alt FROM library_photos l WHERE l.sha256 = i.sha) END, '') = ''`);
  }
  return { with: `WITH ${cte}`, where: where.length ? `WHERE ${where.join(' AND ')}` : '', args };
}
