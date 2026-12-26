// The new dashboard's Content list (issue #251): open drafts, rejected drafts and live stories as one list, one row for
// each work. It adds no rule of its own about what a person may see: the draft side is draftWhere() (the drafts list) and
// the story side publishedWhere() (the Published list), each with that list's own scope, joined by slug. A filter matches a
// work when either side would have matched it in its own list, so the list is what the two lists show, put together.
// The SQL text is built from constants; every value from a person is bound. No JSON is read per row outside the two type
// expressions, and everything a row shows is read for the page's rows only.
import { kindOn } from './features';
import { getDb } from './db';
import { can, draftScope, storyScope, type Actor } from './permissions';
import { loadDraftItem, storyItem } from './draft-access';
import { CONTENT_KINDS, DRAFT_SOURCES, KIND_SQL, PER_PAGE_CHOICES, REVIEW_SQL, WORK_GROUPS, draftWhere, normalizeDraftFilter, scopeSql, type ContentKind, type DraftSource, type WorkGroup } from './drafts';
import { PUB_AT, PUB_KIND_SQL, parsePublishedFilter, publishedWhere, scopeCond } from './story-store';
import { draftExtraSql } from './site';
import { DRAFT_GROUP_SQL, NEEDS_OWNER_SQL, MAX_FAILURES } from './work-sql';
import { readReviewState, type ReviewState } from './review-state';
import { monthFilter, monthSql } from './magazine';
import { adminPhotoSrc, ownPhotoPath } from './admin-photo';

export const CONTENT_PATH = '/admin/content';

export const CONTENT_TYPES = ['all', 'story', 'announcement', 'event', 'video', 'audio', 'gallery', 'live', 'document'] as const;
export type ContentType = (typeof CONTENT_TYPES)[number];
export const CONTENT_STATUSES = ['all', 'review', 'drafts', 'scheduled', 'published', 'rejected'] as const;
export type ContentStatus = (typeof CONTENT_STATUSES)[number];
export const CONTENT_SORTS = [
  { value: 'changed', label: 'Recently changed' },
  { value: 'published', label: 'Newest published' },
  { value: 'oldest', label: 'Waiting longest' },
  { value: 'title', label: 'Title A to Z' },
  { value: 'date', label: 'Story date, newest first' },
  { value: 'scheduled', label: 'Publish time, soonest first' },
  { value: 'due', label: 'Due date, soonest first' },
] as const;
export type ContentSort = (typeof CONTENT_SORTS)[number]['value'];
export const defaultSort = (status: ContentStatus): ContentSort => (status === 'published' ? 'published' : status === 'scheduled' ? 'scheduled' : 'changed');

export interface ContentFilter {
  type: ContentType;
  status: ContentStatus;
  q: string;
  section: string;
  area: string;
  /** Issue #267: a conference or group key, `none`, or ''. */
  group: string;
  /** A newsletter issue number as digits, `none`, or ''. */
  issue: string;
  year: string;
  /** Issue #269: a magazine month, `none` (in no month), or ''. */
  mag: string;
  source: DraftSource | '';
  featured: boolean;
  assigned: string;
  overdue: 'yes' | '';
  /** A My work group (Home's links), or ''. */
  work: WorkGroup | '';
  /** '' means the status's own default order. */
  sort: ContentSort | '';
  perPage: number;
  page: number;
}

/** The only reader of the address: anything unknown or malformed falls back to its default. */
export function parseContentFilter(params: URLSearchParams): ContentFilter {
  const one = (k: string) => params.get(k) ?? '';
  // The two lists' own parsers decide what a section, category, issue, year and the draft filters may be.
  const pub = parsePublishedFilter(params);
  const d = normalizeDraftFilter({ source: one('source'), assigned: one('assigned'), overdue: one('overdue'), work: one('work') }, 'all');
  const type = (CONTENT_TYPES as readonly string[]).includes(one('type')) && kindOn(one('type')) ? (one('type') as ContentType) : 'all';
  const status = (CONTENT_STATUSES as readonly string[]).includes(one('status')) ? (one('status') as ContentStatus) : 'all';
  const asked = CONTENT_SORTS.some((s) => s.value === one('sort')) ? (one('sort') as ContentSort) : '';
  return {
    type, status, q: pub.q.trim(), section: pub.section, area: pub.area, group: pub.group, issue: pub.issue === null ? '' : String(pub.issue), year: pub.year, mag: monthFilter(one('mag')),
    source: DRAFT_SOURCES.includes(d.source as DraftSource) ? d.source : '', featured: pub.featured, assigned: d.assigned, overdue: d.overdue,
    work: WORK_GROUPS.includes(d.work as WorkGroup) ? d.work : '', sort: asked === defaultSort(status) ? '' : asked,
    perPage: (PER_PAGE_CHOICES as readonly number[]).includes(pub.perPage) ? pub.perPage : 25, page: pub.page,
  };
}

/** The canonical address of a view, leaving out every default. */
export function contentHref(f: ContentFilter): string {
  const p = new URLSearchParams();
  if (f.type !== 'all') p.set('type', f.type);
  if (f.status !== 'all') p.set('status', f.status);
  for (const k of ['q', 'section', 'area', 'group', 'issue', 'year', 'mag', 'source', 'assigned', 'overdue', 'work'] as const) if (f[k]) p.set(k, f[k]);
  if (f.featured) p.set('featured', 'yes');
  if (f.sort && f.sort !== defaultSort(f.status)) p.set('sort', f.sort);
  if (f.perPage !== 25) p.set('perPage', String(f.perPage));
  if (f.page > 1) p.set('page', String(f.page));
  const s = p.toString();
  return CONTENT_PATH + (s ? '?' + s : '');
}

export interface ContentRow {
  /** The live story, when the work is on the site. */
  slug: string | null;
  /** The draft, when the person may open it. */
  draftId: number | null;
  version: number | null;
  kind: ContentKind;
  title: string;
  section: string;
  area: string;
  /** The open draft's own section: who may see its assignee follows that, not the live story's. '' without one. */
  draftSection: string;
  /** The open draft's group, which may differ from the live story's (issue #267). */
  draftGroup: string;
  /** Its conference or group (issue #267) as readers or the draft have it: the live story's, else the draft's. '' = none. */
  groupKey: string;
  /** What a live story's open draft would change in the row: its headline and type, or null when the same. */
  waiting: { title: string; kind: ContentKind } | null;
  /** The person may open the draft and it is new or opened. */
  open: boolean;
  /** An open draft of this live story exists (the Published list says so to everyone who sees the story). */
  changesWaiting: boolean;
  rejectedEdit: boolean;
  draftStatus: string | null;
  review: ReviewState | null;
  publishAt: number | null;
  publishError: string | null;
  scheduleStopped: boolean;
  publishedAt: number | null;
  updatedAt: number | null;
  rejectedAt: number | null;
  dueDate: string | null;
  assigneeId: number | null;
  assigneeName: string | null;
  needsOwner: boolean;
  photo: { src: string; alt: string; focalX: number; focalY: number } | null;
  /** The one main action. `edit` is the form post that loads a live story into a draft. */
  action: 'review' | 'continue' | 'edit' | 'view';
}

export interface ContentPage {
  rows: ContentRow[];
  total: number;
  page: number;
  pages: number;
  typeCounts: Record<ContentType, number>;
  statusCounts: Record<ContentStatus, number>;
}

type Sql = { sql: string; args: (string | number)[] };
const OPEN = "('new', 'in_review')";

/** The SQL of the two arms: a row per live story (with its draft), and a row per draft that is no visible story's. */
function works(f: ContentFilter, viewer: Actor, now: number): Sql {
  const sees = can(viewer, 'story.list');
  const stories = sees ? storyScope(viewer) : 'none';
  const scope = draftScope(viewer);

  // The draft side: the drafts list's own conditions over every status, plus the three filters only this list has.
  const dBase = draftWhere(normalizeDraftFilter({ status: 'all', kind: 'all', q: f.q, section: f.section, group: f.group, source: f.source, assigned: f.assigned, overdue: f.overdue, work: f.work, issue: f.issue }, 'all'), scope, viewer, now);
  const dParts = [dBase.sql ? dBase.sql.slice('WHERE '.length) : '1'];
  const dArgs = [...dBase.args];
  if (f.area) { dParts.push('d.section = ?', 'd.area = ?'); dArgs.push(f.section, f.area); }
  if (f.year) { dParts.push('substr(d.date, 1, 4) = ?'); dArgs.push(f.year); }
  if (f.featured) dParts.push('0');
  // Which month of the magazine a work is in, asked of the work from either side.
  const inMonth = f.mag && can(viewer, 'magazine.view') ? f.mag : '';
  if (inMonth) { const c = monthSql(inMonth, 'd.slug', 'd.id'); dParts.push(c.sql); dArgs.push(...c.args); }
  const draftSide: Sql = { sql: dParts.map((p) => `(${p})`).join(' AND '), args: dArgs };

  // The story side: the Published list's conditions. A filter only drafts have can't be met by it.
  const params = new URLSearchParams({ q: f.q, section: f.section, area: f.area, group: f.group, issue: f.issue, year: f.year, featured: f.featured ? 'yes' : '' });
  const sBase = publishedWhere(parsePublishedFilter(params), now, stories);
  const storySide: Sql = f.source || f.assigned || f.overdue || f.work ? { sql: '0', args: [] } : { sql: sBase.sql.slice('WHERE '.length), args: sBase.args };
  if (inMonth && storySide.sql !== '0') {
    const c = monthSql(inMonth, 's.slug', '(SELECT id FROM drafts WHERE slug = s.slug)');
    storySide.sql = `${storySide.sql} AND ${c.sql}`;
    storySide.args = [...storySide.args, ...c.args];
  }

  const mine = scopeCond(stories);
  const live: Sql = { sql: `s.status = 'live' AND s.draft = 0${mine.sql ? ` AND ${mine.sql}` : ''}`, args: mine.args };
  const vis = scopeSql(scope);

  const sort = f.sort || defaultSort(f.status);
  // What each side would sort by; the draft's value counts while the person has an open draft of the work.
  const sv: Record<ContentSort, string> = { changed: `COALESCE(${PUB_AT}, s.updated_at)`, published: PUB_AT, oldest: PUB_AT, title: 'LOWER(s.title)', date: 's.date', scheduled: 'NULL', due: 'NULL' };
  const dv: Record<ContentSort, string> = { changed: 'd.updated_at', published: 'd.published_at', oldest: 'd.created_at', title: 'LOWER(d.title)', date: 'd.date', scheduled: 'd.publish_at', due: 'd.due_date' };
  const columns = `d.id AS did, d.status AS dstatus, d.publish_at AS dpublish, ${REVIEW_SQL} AS review, ${KIND_SQL} AS dkind`;

  return {
    sql: `SELECT 0 AS src, s.id AS sid, ${columns}, COALESCE(d.id IS NOT NULL AND (${vis.sql || '1'}), 0) AS v, ${PUB_KIND_SQL} AS skind, ${sv[sort]} AS sval, ${dv[sort]} AS dval
        FROM stories s LEFT JOIN drafts d ON d.slug = s.slug
        WHERE ${live.sql} AND ((${storySide.sql}) OR (d.id IS NOT NULL AND ${draftSide.sql}))
      UNION ALL
      SELECT 1 AS src, NULL AS sid, ${columns}, 1 AS v, NULL AS skind, NULL AS sval, ${dv[sort]} AS dval
        FROM drafts d
        WHERE ${draftSide.sql} AND NOT EXISTS (SELECT 1 FROM stories s WHERE s.slug = d.slug AND ${live.sql})`,
    args: [...vis.args, ...live.args, ...storySide.args, ...draftSide.args, ...draftSide.args, ...live.args],
  };
}

/** Each work with a yes/no for every tab and its sort key. */
function flagged(f: ContentFilter, viewer: Actor, now: number): Sql {
  const inner = works(f, viewer, now);
  const sort = f.sort || defaultSort(f.status);
  // For these the story's own value stands unless the person has an open draft of it; the rest are the story's own.
  const fromDraft = sort === 'changed' || sort === 'oldest' || sort === 'scheduled' || sort === 'due';
  const key = sort === 'oldest' ? 'CASE WHEN src = 1 OR v THEN dval ELSE sval END'
    : fromDraft ? 'CASE WHEN src = 1 OR (v AND dstatus IN ' + OPEN + ') THEN dval ELSE sval END'
    : 'CASE WHEN src = 1 THEN dval ELSE sval END';
  const open = `(v AND COALESCE(dstatus IN ${OPEN}, 0))`;
  const is = (kind: string) => `CASE WHEN src = 1 THEN dkind = '${kind}' ELSE (skind = '${kind}' OR (${open} AND dkind = '${kind}')) END`;
  return {
    sql: `SELECT src, sid, CASE WHEN v THEN did END AS did, COALESCE(dstatus IN ${OPEN}, 0) AS hopen, v, ${key} AS sk, COALESCE(sid, did) AS id,
        ${CONTENT_TYPES.slice(1).map((t) => `${is(t)} AS t_${t}`).join(', ')}, 1 AS t_all,
        CASE WHEN src = 1 THEN dstatus <> 'rejected' ELSE 1 END AS s_all,
        CASE WHEN ${open} THEN dpublish IS NULL AND review = 'submitted' ELSE 0 END AS s_review,
        CASE WHEN ${open} THEN dpublish IS NULL AND review <> 'submitted' ELSE 0 END AS s_drafts,
        CASE WHEN ${open} THEN dpublish IS NOT NULL ELSE 0 END AS s_scheduled,
        CASE WHEN src = 1 THEN dstatus = 'published' ELSE 1 END AS s_published,
        CASE WHEN v THEN COALESCE(dstatus = 'rejected', 0) ELSE 0 END AS s_rejected
      FROM (${inner.sql})`,
    args: inner.args,
  };
}

const ASCENDING: ReadonlySet<ContentSort> = new Set(['oldest', 'title', 'scheduled', 'due']);

export function listContent(f: ContentFilter, viewer: Actor, now = Date.now()): ContentPage {
  const db = getDb();
  const all = flagged(f, viewer, now);
  // One grouped query: every type tab under the chosen status, and every status tab under the chosen type.
  // Both names come from the whitelists above, never from the request's text.
  const sums = [
    ...CONTENT_TYPES.map((t) => `COALESCE(SUM(t_${t} AND s_${f.status}), 0) AS type_${t}`),
    ...CONTENT_STATUSES.map((s) => `COALESCE(SUM(s_${s} AND t_${f.type}), 0) AS status_${s}`),
  ].join(', ');
  const c = db.prepare(`SELECT ${sums} FROM (${all.sql})`).get(...all.args) as Record<string, number>;
  const typeCounts = Object.fromEntries(CONTENT_TYPES.map((t) => [t, Number(c[`type_${t}`])])) as Record<ContentType, number>;
  const statusCounts = Object.fromEntries(CONTENT_STATUSES.map((s) => [s, Number(c[`status_${s}`])])) as Record<ContentStatus, number>;
  const total = typeCounts[f.type];
  const pages = Math.max(1, Math.ceil(total / f.perPage));
  const page = Math.min(f.page, pages);
  const sort = f.sort || defaultSort(f.status);
  const found = db
    .prepare(`SELECT src, sid, did, hopen, v FROM (${all.sql}) WHERE t_${f.type} AND s_${f.status} ORDER BY (sk IS NULL), sk ${ASCENDING.has(sort) ? 'ASC' : 'DESC'}, src, id LIMIT ? OFFSET ?`)
    .all(...all.args, f.perPage, (page - 1) * f.perPage) as { src: number; sid: number | null; did: number | null; hopen: number; v: number }[];
  return { rows: rowsFor(found, viewer), total, page, pages, typeCounts, statusCounts };
}

/**
 * Quick search (issue #253): the same works, scopes and matching as the list above, rejected drafts left out as All does.
 * Titles that hold the words come first, however old, then the latest. No counts: only whether there are more.
 */
export function findContent(q: string, viewer: Actor, max: number, now = Date.now()): { rows: ContentRow[]; more: boolean } {
  const f = parseContentFilter(new URLSearchParams({ q }));
  if (!f.q) return { rows: [], more: false };
  const all = flagged(f, viewer, now);
  // The live title (what the row shows), or that of a draft the person may open.
  const named = `EXISTS (SELECT 1 FROM stories WHERE id = sid AND title LIKE ? ESCAPE '\\') OR ((src = 1 OR (v AND hopen)) AND EXISTS (SELECT 1 FROM drafts WHERE id = did AND title LIKE ? ESCAPE '\\'))`;
  const like = `%${f.q.replace(/[\\%_]/g, '\\$&')}%`;
  const found = getDb()
    .prepare(`SELECT src, sid, did, hopen, v FROM (${all.sql}) WHERE t_all AND s_all ORDER BY (${named}) DESC, (sk IS NULL), sk DESC, src, id LIMIT ?`)
    .all(...all.args, like, like, max + 1) as { src: number; sid: number | null; did: number | null; hopen: number; v: number }[];
  const rows = rowsFor(found, viewer);
  return { rows: rows.slice(0, max), more: rows.length > max };
}

type Row = Record<string, unknown>;
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const str = (v: unknown) => (typeof v === 'string' ? v : '');
const marks = (n: number) => Array(n).fill('?').join(', ');
const kindOf = (v: unknown): ContentKind => ((CONTENT_KINDS as readonly unknown[]).includes(v) ? (v as ContentKind) : 'story');

/** Everything the page's rows show, read for those rows only. A draft the person may not open is never read. */
function rowsFor(found: { src: number; sid: number | null; did: number | null; hopen: number }[], viewer: Actor): ContentRow[] {
  const db = getDb();
  const sids = found.flatMap((r) => (r.sid === null ? [] : [Number(r.sid)]));
  const dids = found.flatMap((r) => (r.did === null ? [] : [Number(r.did)]));
  const stories = new Map<number, Row>();
  const drafts = new Map<number, Row>();
  const storyPhotos = new Map<number, Row>();
  const draftPhotos = new Map<number, Row>();
  if (sids.length) {
    for (const r of db.prepare(`SELECT s.id, s.slug, s.title, s.section, s.area, s.group_key, ${PUB_KIND_SQL} AS kind, ${PUB_AT} AS pub_at FROM stories s LEFT JOIN drafts d ON d.slug = s.slug WHERE s.id IN (${marks(sids.length)})`).all(...sids) as Row[]) stories.set(Number(r.id), r);
    for (const r of db.prepare(`SELECT story_id, path, url, alt, focal_x, focal_y FROM story_photos WHERE story_id IN (${marks(sids.length)}) ORDER BY story_id, position`).all(...sids) as Row[]) if (!storyPhotos.has(Number(r.story_id))) storyPhotos.set(Number(r.story_id), r);
  }
  if (dids.length) {
    for (const r of db.prepare(`SELECT d.id, d.status, d.title, d.section, d.area, ${KIND_SQL} AS kind, ${draftExtraSql('d')} AS extra, d.publish_at, d.publish_error, d.publish_fail_count, d.published_at, d.review_state, d.review_version, d.updated_at, d.rejected_at, d.due_date, d.assignee_id, ${DRAFT_GROUP_SQL} AS group_in,
        (SELECT name FROM users au WHERE au.id = d.assignee_id) AS assignee_name, ${NEEDS_OWNER_SQL} AS needs_owner FROM drafts d WHERE d.id IN (${marks(dids.length)})`).all(...dids) as Row[]) drafts.set(Number(r.id), r);
    for (const r of db.prepare(`SELECT id, draft_id, path, url, alt, focal_x, focal_y FROM draft_photos WHERE draft_id IN (${marks(dids.length)}) ORDER BY draft_id, position, id`).all(...dids) as Row[]) if (!draftPhotos.has(Number(r.draft_id))) draftPhotos.set(Number(r.draft_id), r);
  }
  return found.map((r) => {
    const story = r.sid === null ? undefined : stories.get(Number(r.sid));
    const draft = r.did === null ? undefined : drafts.get(Number(r.did));
    const open = !!draft && (draft.status === 'new' || draft.status === 'in_review');
    const review = draft && open ? readReviewState(draft.review_state, draft.review_version, draft.updated_at) : null;
    const main = story ?? draft!;
    const publishAt = open ? num(draft!.publish_at) : null;
    let photo: ContentRow['photo'] = null;
    const sp = story ? storyPhotos.get(Number(r.sid)) : undefined;
    const dp = !story && draft ? draftPhotos.get(Number(r.did)) : undefined;
    const src = sp ? (str(sp.path) ? `/media/${str(sp.path)}` : ownPhotoPath(str(sp.url))) : dp ? adminPhotoSrc({ id: Number(dp.id), path: str(dp.path), url: str(dp.url) }) : '';
    const from = sp ?? dp;
    // Only the site's own pictures: a row never fetches from another address.
    if (src.startsWith('/') && !src.startsWith('//') && from) photo = { src, alt: str(from.alt), focalX: Number(from.focal_x ?? 50), focalY: Number(from.focal_y ?? 50) };
    let action: ContentRow['action'] = 'view';
    if (open) {
      const item = loadDraftItem(Number(draft!.id));
      if (review === 'submitted' && publishAt === null && can(viewer, 'draft.publish', item)) action = 'review';
      else if (can(viewer, 'draft.edit', item)) action = 'continue';
    } else if (story && can(viewer, 'story.edit', storyItem(str(story.slug), str(story.section)))) action = 'edit';
    return {
      slug: story ? str(story.slug) : null,
      draftId: draft ? Number(draft.id) : null,
      version: draft ? Number(draft.updated_at) : null,
      kind: kindOf(main.kind),
      title: str(main.title),
      section: str(main.section),
      area: str(main.area),
      draftSection: open ? str(draft!.section) : '',
      draftGroup: open ? str(draft!.group_in) : '',
      groupKey: str(story ? story.group_key : draft!.group_in),
      waiting: story && open && (str(draft!.title) !== str(story.title) || kindOf(draft!.kind) !== kindOf(story.kind)) ? { title: str(draft!.title), kind: kindOf(draft!.kind) } : null,
      open,
      changesWaiting: !!story && Number(r.hopen) === 1,
      rejectedEdit: !!story && draft?.status === 'rejected',
      draftStatus: draft ? str(draft.status) : null,
      review,
      publishAt,
      publishError: open ? (str(draft!.publish_error) || null) : null,
      scheduleStopped: publishAt !== null && Number(draft!.publish_fail_count) >= MAX_FAILURES,
      publishedAt: story ? num(story.pub_at) : num(draft?.published_at),
      updatedAt: draft ? Number(draft.updated_at) : null,
      rejectedAt: num(draft?.rejected_at),
      dueDate: open ? (str(draft!.due_date) || null) : null,
      assigneeId: open ? num(draft!.assignee_id) : null,
      assigneeName: open ? (str(draft!.assignee_name) || null) : null,
      needsOwner: open && Number(draft!.needs_owner) === 1,
      photo,
      action,
    };
  });
}

/** Story-date years the person has something in, newest first (for the Year menu). */
export function contentYears(viewer: Actor): string[] {
  const db = getDb();
  const own = scopeSql(draftScope(viewer));
  const mine = scopeCond(can(viewer, 'story.list') ? storyScope(viewer) : 'none');
  const rows = db
    .prepare(`SELECT substr(d.date, 1, 4) AS y FROM drafts d ${own.sql ? `WHERE ${own.sql}` : ''}
      UNION SELECT substr(s.date, 1, 4) FROM stories s WHERE s.status = 'live' AND s.draft = 0${mine.sql ? ` AND ${mine.sql}` : ''} ORDER BY y DESC`)
    .all(...own.args, ...mine.args) as { y: string }[];
  return rows.map((r) => String(r.y)).filter((y) => /^\d{4}$/.test(y));
}
