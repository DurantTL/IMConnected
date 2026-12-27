import { TYPE_SQL } from './content-types';
// What the editorial calendar shows (issue #186). Read only. Every draft query carries the person's draft scope
// (permissions.draftScope) in SQL, so entries, per-day totals and "n more" can't include anything they may not open.
// Published stories, live events and the issues linked for non-administrators are public. Never select submitter
// fields, notes or agent notes here.
import { plannedPosts } from './social-store';
import { featureOn, hiddenKindSql, kindOn } from './features';
import { getDb } from './db';
import { scopeSql } from './drafts';
import { can, draftScope, type Actor } from './permissions';
import { DRAFT_GROUP_SQL, MAX_FAILURES, OPEN_SQL, chicagoDay, isOverdue } from './work-sql';
import { zoneWords } from './organization';
import { magazineHref, magazineOn, monthName, listMonths } from './magazine';
import { CALENDAR_KINDS, addDays, clockTime, dayStartMs, shortDay, validDay, type CalendarKind } from './calendar-dates';

export type EntryType = 'scheduled' | 'stopped' | 'due' | 'overdue' | 'event' | 'draft-event' | 'magazine' | 'social' | 'issue' | 'published';
export const ENTRY_LABEL: Record<EntryType, string> = {
  scheduled: 'Scheduled', stopped: 'Schedule stopped', due: 'Due', overdue: 'Overdue', event: 'Event', 'draft-event': 'Event, not published', magazine: 'Magazine deadline', social: 'Social post', issue: 'Issue', published: 'Published',
};
export interface CalendarEntry {
  type: EntryType;
  title: string;
  href: string;
  /** A short second line, or ''. */
  detail: string;
}
export interface CalendarDay { entries: CalendarEntry[]; total: number }
export interface CalendarData { days: Map<string, CalendarDay>; failed: CalendarKind[] }

type Row = Record<string, unknown>;
interface Found { day: string; entry: CalendarEntry }
/** Per day: what was fetched (at most `perDay`) and how many there are. */
interface Source { rows: Found[]; totals: Map<string, number> }

const titleOf = (v: unknown) => String(v ?? '').trim() || 'Untitled draft';
const draftHref = (id: unknown) => `/admin/drafts/${Number(id)}`;
const storyHref = (slug: unknown) => `/stories/${encodeURIComponent(String(slug))}/`;

/**
 * The first `perDay` rows of each day and each day's total, from one query. `from` holds the FROM and WHERE of the
 * inner query; `day` is the SQL of the row's day and `order` its order within the day. Constant SQL only: every value is
 * bound.
 */
function perDayRows(columns: string, day: string, order: string, from: string, args: (string | number)[], perDay: number): Row[] {
  return getDb()
    .prepare(`SELECT * FROM (SELECT ${columns}, ${day} AS day, ROW_NUMBER() OVER (PARTITION BY ${day} ORDER BY ${order}) AS rn, COUNT(*) OVER (PARTITION BY ${day}) AS total ${from}) WHERE rn <= ? ORDER BY day, rn`)
    .all(...args, perDay) as Row[];
}
function windowed(rows: Row[], entry: (r: Row) => CalendarEntry): Source {
  const out: Source = { rows: [], totals: new Map() };
  for (const r of rows) {
    out.rows.push({ day: String(r.day), entry: entry(r) });
    out.totals.set(String(r.day), Number(r.total));
  }
  return out;
}

const EVENT_DATE = (t: string) => `CASE WHEN json_valid(${t}.announcement) THEN CASE WHEN json_extract(${t}.announcement, '$.kind') = 'event' AND json_type(${t}.announcement, '$.eventDate') = 'text' THEN json_extract(${t}.announcement, '$.eventDate') END END`;

// Issue #259: a live stream is on the day it starts.
const LIVE_DATE = (t: string) => `CASE WHEN ${t}.content_type = 'live' AND json_valid(${t}.content_details) THEN substr(json_extract(${t}.content_details, '$.start'), 1, 10) END`;
const LIVE_TIME = (t: string) => `json_extract(${t}.content_details, '$.start') AS start`;
const liveNote = (start: unknown) => `Live stream at ${new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', hour: 'numeric', minute: '2-digit' }).format(new Date(`${String(start)}:00Z`))}`;

export interface CalendarQuery {
  /** First day shown and the day after the last one. */
  from: string;
  to: string;
  perDay: number;
  hide: CalendarKind[];
  /** Only this conference or group ('none': without one), issue #267. Already whitelisted by groupFilter(). */
  group?: string;
  now?: number;
}

export function loadCalendar(actor: Actor, q: CalendarQuery): CalendarData {
  const now = q.now ?? Date.now();
  const today = chicagoDay(now);
  const shown = (k: CalendarKind) => !q.hide.includes(k);
  const own = scopeSql(draftScope(actor));
  // The group filter narrows drafts and stories alike; newsletter issues belong to no group.
  const only = q.group ? (q.group === 'none' ? '' : q.group) : null;
  const inDrafts = only === null ? '' : ` AND ${DRAFT_GROUP_SQL} = ?`;
  const inStories = only === null ? '' : ' AND s.group_key = ?';
  const bound = only === null ? [] : [only];
  const andOwn = (own.sql ? ` AND ${own.sql}` : '') + inDrafts;
  const draftArgs = [...own.args, ...bound];
  // Issue #296: a type that is turned off is left off the calendar too.
  const stopped = (r: Row) => Number(r.publish_fail_count) >= MAX_FAILURES;
  const admin = can(actor, 'issue.manage');
  // Events that have not happened yet: nothing before today.
  const eventsFrom = q.from > today ? q.from : today;

  const sources: Record<CalendarKind, () => Source[]> = {
    scheduled: () => {
      // Moments, not days: the range is the organization's days' own start and end. Few rows (open drafts with a schedule).
      const rows = getDb()
        .prepare(`SELECT d.id, d.title, d.publish_at, d.publish_fail_count, d.due_date FROM drafts d WHERE d.publish_at >= ? AND d.publish_at < ? AND +${OPEN_SQL}${andOwn}${hiddenKindSql('d.')} ORDER BY d.publish_at, d.id`)
        .all(dayStartMs(q.from), dayStartMs(q.to), ...draftArgs) as Row[];
      const out: Source = { rows: [], totals: new Map() };
      for (const r of rows) {
        const at = Number(r.publish_at);
        const day = chicagoDay(at);
        const n = (out.totals.get(day) ?? 0) + 1;
        out.totals.set(day, n);
        if (n > q.perDay) continue;
        const bits = [stopped(r) ? `Was set for ${clockTime(at)}. It will not publish until rescheduled` : at <= now ? `Was set for ${clockTime(at)}; not published yet` : `${clockTime(at)} ${zoneWords().replace(/ Time$/, '')}`];
        if (shown('due') && r.due_date && validDay(String(r.due_date))) bits.push(`also due ${shortDay(String(r.due_date))}`);
        out.rows.push({ day, entry: { type: stopped(r) ? 'stopped' : 'scheduled', title: titleOf(r.title), href: draftHref(r.id), detail: bits.join('; ') } });
      }
      return [out];
    },
    due: () => [windowed(
      perDayRows('d.id AS id, d.title AS title, d.status AS status, d.publish_at AS publish_at, d.publish_fail_count AS publish_fail_count', 'd.due_date', 'd.title COLLATE NOCASE, d.id',
        `FROM drafts d WHERE ${OPEN_SQL} AND d.due_date >= ? AND d.due_date < ?${andOwn}${hiddenKindSql('d.')}`, [q.from, q.to, ...draftArgs], q.perDay),
      (r) => ({
        type: isOverdue(String(r.day), String(r.status), now) ? 'overdue' : 'due',
        title: titleOf(r.title),
        href: draftHref(r.id),
        detail: shown('scheduled') && r.publish_at != null ? (stopped(r) ? 'Its schedule has stopped' : `Also scheduled for ${shortDay(chicagoDay(Number(r.publish_at)))}, ${clockTime(Number(r.publish_at))}`) : '',
      }),
    )],
    events: () => {
      if (eventsFrom >= q.to) return [];
      const live = windowed(
        perDayRows('s.id AS id, s.title AS title, s.slug AS slug', EVENT_DATE('s'), 's.title COLLATE NOCASE, s.id',
          `FROM stories s WHERE s.status = 'live' AND s.draft = 0 AND s.announcement IS NOT NULL AND ${EVENT_DATE('s')} >= ? AND ${EVENT_DATE('s')} < ?${hiddenKindSql('s.')}${inStories}`, [eventsFrom, q.to, ...bound], q.perDay),
        (r) => ({ type: 'event', title: titleOf(r.title), href: storyHref(r.slug), detail: '' }),
      );
      // An open draft of an event that is already live on the same date adds nothing, so it is left out.
      const drafts = windowed(
        perDayRows('d.id AS id, d.title AS title', EVENT_DATE('d'), 'd.title COLLATE NOCASE, d.id',
          `FROM drafts d WHERE ${OPEN_SQL} AND d.announcement IS NOT NULL AND ${EVENT_DATE('d')} >= ? AND ${EVENT_DATE('d')} < ?${andOwn}${hiddenKindSql('d.')}
             AND NOT EXISTS (SELECT 1 FROM stories s WHERE s.slug = d.slug AND s.status = 'live' AND s.draft = 0 AND ${EVENT_DATE('s')} = ${EVENT_DATE('d')})`, [eventsFrom, q.to, ...draftArgs], q.perDay),
        (r) => ({ type: 'draft-event', title: titleOf(r.title), href: draftHref(r.id), detail: '' }),
      );
      // Issue #259: asked only while live streams are on, so the calendar otherwise reads what it did.
      const streams = (): Source[] => !kindOn('live') ? [] : [windowed(
        perDayRows(`s.id AS id, s.title AS title, s.slug AS slug, ${LIVE_TIME('s')}`, LIVE_DATE('s'), 's.title COLLATE NOCASE, s.id',
          `FROM stories s WHERE s.status = 'live' AND s.draft = 0 AND (${TYPE_SQL('s.')}) = 'live' AND ${LIVE_DATE('s')} >= ? AND ${LIVE_DATE('s')} < ?${hiddenKindSql('s.')}${inStories}`, [eventsFrom, q.to, ...bound], q.perDay),
        (r) => ({ type: 'event', title: titleOf(r.title), href: storyHref(r.slug), detail: liveNote(r.start) }),
      ), windowed(
        perDayRows(`d.id AS id, d.title AS title, ${LIVE_TIME('d')}`, LIVE_DATE('d'), 'd.title COLLATE NOCASE, d.id',
          `FROM drafts d WHERE ${OPEN_SQL} AND (${TYPE_SQL('d.')}) = 'live' AND ${LIVE_DATE('d')} >= ? AND ${LIVE_DATE('d')} < ?${andOwn}${hiddenKindSql('d.')}
             AND NOT EXISTS (SELECT 1 FROM stories s WHERE s.slug = d.slug AND s.status = 'live' AND s.draft = 0 AND ${LIVE_DATE('s')} = ${LIVE_DATE('d')})`, [eventsFrom, q.to, ...draftArgs], q.perDay),
        (r) => ({ type: 'draft-event', title: titleOf(r.title), href: draftHref(r.id), detail: liveNote(r.start) }),
      )];
      return [live, drafts, ...streams()];
    },
    // Issue #277: the times people planned to post by hand; only posts this person may open.
    social: () => {
      if (!featureOn('social') || !can(actor, 'social.edit')) return [];
      const out: Source = { rows: [], totals: new Map() };
      for (const post of plannedPosts(actor, dayStartMs(q.from), dayStartMs(q.to), only)) {
        const day = chicagoDay(post.planAt);
        const n = (out.totals.get(day) ?? 0) + 1;
        out.totals.set(day, n);
        if (n <= q.perDay) out.rows.push({ day, entry: { type: 'social', title: post.title, href: `/admin/social/${post.id}?tab=post`, detail: `${clockTime(post.planAt)}${post.posted ? ', posted' : ''}` } });
      }
      return [out];
    },
    // Issue #269: a month's two deadlines, for people who may see the magazine.
    magazine: () => {
      if (!magazineOn() || !can(actor, 'magazine.view')) return [];
      const out: Source = { rows: [], totals: new Map() };
      for (const m of listMonths().values()) {
        for (const [day, what] of [[m.textDue, 'Stories due'], [m.adsDue, 'Ads due']]) {
          if (!day || day < q.from || day >= q.to) continue;
          out.totals.set(day, (out.totals.get(day) ?? 0) + 1);
          out.rows.push({ day, entry: { type: 'magazine', title: `${what} for the ${monthName(m.month)} magazine`, href: magazineHref({ month: m.month }), detail: m.theme } });
        }
      }
      return [out];
    },
    issues: () => {
      if (!featureOn('newsletter')) return [];
      // Administrators open Newsletter issues; everyone else the public issue page, which exists only once a story is live.
      const published = admin ? '' : " AND EXISTS (SELECT 1 FROM stories s WHERE s.newsletter_issue = i.number AND s.status = 'live' AND s.draft = 0)";
      return [windowed(
        perDayRows('i.title AS title, i.number AS number', 'i.date', 'i.number', `FROM newsletter_issues i WHERE i.date >= ? AND i.date < ?${published}`, [q.from, q.to], q.perDay),
        (r) => ({ type: 'issue', title: `Newsletter issue ${Number(r.number)}${r.title ? `: ${String(r.title)}` : ''}`, href: admin ? `/admin/issues?issue=${Number(r.number)}` : `/issues/${Number(r.number)}/`, detail: '' }),
      )];
    },
    published: () => [windowed(
      perDayRows('s.id AS id, s.title AS title, s.slug AS slug', 's.date', 's.title COLLATE NOCASE, s.id', "FROM stories s WHERE s.status = 'live' AND s.draft = 0 AND s.date >= ? AND s.date < ?" + hiddenKindSql('s.') + inStories, [q.from, q.to, ...bound], q.perDay),
      (r) => ({ type: 'published', title: titleOf(r.title), href: storyHref(r.slug), detail: '' }),
    )],
  };

  const days = new Map<string, CalendarDay>();
  for (let day = q.from; day < q.to; day = addDays(day, 1)) days.set(day, { entries: [], total: 0 });
  const failed: CalendarKind[] = [];
  for (const kind of CALENDAR_KINDS) {
    if (!shown(kind)) continue;
    let found: Source[];
    try {
      found = sources[kind]();
    } catch (err) {
      failed.push(kind);
      console.error(`[calendar] could not read ${kind}`, err instanceof Error ? err.message.slice(0, 200) : 'unknown error');
      continue;
    }
    for (const source of found) {
      for (const { day, entry } of source.rows) {
        const slot = days.get(day);
        if (slot && slot.entries.length < q.perDay) slot.entries.push(entry);
      }
      for (const [day, n] of source.totals) {
        const slot = days.get(day);
        if (slot) slot.total += n;
      }
    }
  }
  return { days, failed };
}
