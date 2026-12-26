// Each person's choices about the emails they get (issue #249): right away, once a day or off for each kind, quiet hours
// and "only my sections" (the sections they tick;
// it only narrows: permissions still decide). On and off stay in the users.notify_* columns, which an older image reads too ("once a day"
// counts as on there); the rest is one notice_prefs row. No row means everything as before. Also the queue of notices
// waiting for the summary or the end of quiet hours: ids only, never a title, name, address or text.
import { getDb } from './db';
import { loadActor } from './draft-access';
import { audit } from './auth/audit';
import { can, draftScope, mayReview, type Actor } from './permissions';
import { currentSectionKey, sections as allSections } from './sections';
import { NOTICES, PERSONAL_KEYS, SUMMARY_HOUR, isNoticeKind, type NoticeKind } from './notice-kinds';
import { noticeSettings, orgAllows, type NoticeSettings } from './notice-settings';

export interface Prefs {
  daily: NoticeKind[];
  /** Minutes after midnight, America/Chicago; both null = no quiet hours. The start may be later than the end. */
  quietStart: number | null;
  quietEnd: number | null;
  /** Sections ticked under "only my sections"; none = every one. */
  sections: string[];
  /** The day whose 7:00 summary has been sent. */
  summaryDay: string | null;
  version: number;
}

const minute = (v: unknown): number | null => (Number.isInteger(v) && (v as number) >= 0 && (v as number) < 1440 ? (v as number) : null);

export function loadPrefs(userId: number): Prefs {
  const r = getDb().prepare('SELECT daily, quiet_start, quiet_end, sections, summary_day, version FROM notice_prefs WHERE user_id = ?').get(userId) as
    | { daily: string; quiet_start: number | null; quiet_end: number | null; sections: string; summary_day: string | null; version: number }
    | undefined;
  const list = (text: string | undefined): unknown[] => {
    try {
      const v: unknown = JSON.parse(text ?? '[]');
      return Array.isArray(v) ? v : [];
    } catch {
      return [];
    }
  };
  const start = minute(r?.quiet_start), end = minute(r?.quiet_end);
  const both = start !== null && end !== null && start !== end;
  return {
    daily: list(r?.daily).filter(isNoticeKind),
    quietStart: both ? start : null,
    quietEnd: both ? end : null,
    sections: list(r?.sections).filter((k): k is string => typeof k === 'string'),
    summaryDay: r?.summary_day ?? null,
    version: r?.version ?? 0,
  };
}

const zoned = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
/** The wall clock in Chicago: the day, and minutes after midnight. Daylight saving is the clock's own. */
export function chicagoClock(ms: number): { day: string; minutes: number } {
  const p = Object.fromEntries(zoned.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, minutes: Number(p.hour) * 60 + Number(p.minute) };
}

export function inQuietHours(prefs: Pick<Prefs, 'quietStart' | 'quietEnd'>, now: number): boolean {
  const { quietStart: from, quietEnd: to } = prefs;
  if (from === null || to === null) return false;
  const m = chicagoClock(now).minutes;
  return from < to ? m >= from && m < to : m >= from || m < to;
}

/** The day of the latest 7:00 that has passed: the summary due now is that day's. */
export function summaryDayFor(now: number): string {
  const { day, minutes } = chicagoClock(now);
  if (minutes >= SUMMARY_HOUR * 60) return day;
  return new Date(Date.parse(`${day}T12:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
}
/** Was this queued before that day's 7:00? */
export function beforeSummary(createdAt: number, summaryDay: string): boolean {
  const { day, minutes } = chicagoClock(createdAt);
  return day < summaryDay || (day === summaryDay && minutes < SUMMARY_HOUR * 60);
}

/** May it go now, or does it wait for the summary or for quiet hours to end? */
export const waits = (userId: number, kind: NoticeKind, now = Date.now()): boolean => {
  const prefs = loadPrefs(userId);
  return prefs.daily.includes(kind) || inQuietHours(prefs, now);
};

/** Keep a notice for later. One waiting copy per person, kind and draft. */
export function enqueue(userId: number, kind: NoticeKind, draftId: number, now = Date.now()): void {
  getDb().prepare('INSERT OR IGNORE INTO notice_queue (user_id, kind, draft_id, created_at) VALUES (?, ?, ?, ?)').run(userId, kind, draftId, now);
}

/** All of these or none, so a person told now because of an error is not told about some of them again later. */
export function enqueueAll(userId: number, kind: NoticeKind, draftIds: number[]): void {
  const db = getDb();
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const id of draftIds) enqueue(userId, kind, id);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

/**
 * The sections in use now among those ticked. A retired one counts as its replacement (this is a wish about email, not a
 * permission), and when none is left every section counts: nobody silently hears nothing.
 */
export function chosenSections(prefs: Pick<Prefs, 'sections'>): string[] {
  const chosen = new Set(prefs.sections.map((k) => currentSectionKey(k)));
  return allSections().map((s) => s.key as string).filter((k) => chosen.has(k));
}

/** The sections whose drafts this person can open as an editor: the only ones "only my sections" may offer or count. */
export function openSections(actor: Actor | null): string[] {
  const scope = draftScope(actor);
  if (scope === 'none') return [];
  return allSections().map((s) => s.key as string).filter((k) => scope === 'all' || (scope.sections ?? []).includes(k));
}

export function sectionWanted(userId: number, kind: NoticeKind, draftSection: string, prefs = loadPrefs(userId)): boolean {
  if (!NOTICES[kind].bySection) return true;
  let chosen = chosenSections(prefs);
  // Sections they can no longer open don't count, or someone moved to another section would hear nothing.
  if (chosen.length) {
    const open = openSections(loadActor(userId));
    chosen = chosen.filter((k) => open.includes(k));
  }
  return !chosen.length || chosen.includes(draftSection);
}

/** The kinds that can reach this person at all, by what they may do. */
export const possibleKinds = (actor: Actor): NoticeKind[] =>
  PERSONAL_KEYS.filter((k) => (k === 'submission' ? can(actor, 'submission.notify') : k === 'review' ? mayReview(actor) : true));
/** ...split into those they can choose and those the organization has turned off for them. */
export function accountKinds(actor: Actor, settings: NoticeSettings = noticeSettings()): { open: NoticeKind[]; stopped: NoticeKind[] } {
  const all = possibleKinds(actor);
  const role = actor.role === 'admin' ? 'admin' : actor.roleId;
  return { open: all.filter((k) => orgAllows(k, role, settings)), stopped: all.filter((k) => !orgAllows(k, role, settings)) };
}

// ---------- saving from My account ----------

const clock = (m: number | null): string => (m === null ? '' : `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`);
export { clock as clockValue };
const parseClock = (v: string): number | null | false => {
  if (!v) return null;
  const m = /^([01]\d|2[0-3]):([0-5]\d)(?::00)?$/.exec(v);
  return m ? Number(m[1]) * 60 + Number(m[2]) : false;
};

export interface Saved { ok: boolean; status: number; message: string }
const refused = (status: number, message: string): Saved => ({ ok: false, status, message });

/**
 * The My account form. `shown` names the checkboxes the page had and `kept` says the submission one was not there, so a
 * box that was not offered keeps its stored value. Timing, quiet hours and "only my sections" need the page's version; a
 * form without one (a page left open from before an update) changes only the boxes.
 */
export function saveNoticeForm(user: Actor, form: FormData, ip: string): Saved {
  const text = (name: string) => { const v = form.get(name); return typeof v === 'string' ? v.slice(0, 20) : ''; };
  const versioned = form.has('version');
  const version = text('version');
  if (!can(user, 'submission.notify') && !form.has('shown') && !versioned) return refused(403, 'You don’t have permission to do that.');

  let quiet: [number | null, number | null] | undefined;
  if (form.has('quiet_start') || form.has('quiet_end')) {
    const from = parseClock(text('quiet_start')), to = parseClock(text('quiet_end'));
    if (from === false || to === false) return refused(400, 'Quiet hours need times such as 21:00 and 07:00.');
    if ((from === null) !== (to === null)) return refused(400, 'Give both a start and an end for quiet hours, or leave both empty.');
    if (from !== null && from === to) return refused(400, 'Quiet hours must start and end at different times.');
    quiet = [from, to];
  }

  const possible = possibleKinds(user);
  const shown = form.getAll('shown');
  const boxes = possible.filter((k) => (k === 'submission' ? !form.getAll('kept').includes('notify') : shown.includes(k)));
  const db = getDb();
  let message = 'Your email settings were saved.';
  db.exec('BEGIN IMMEDIATE');
  try {
    const before = loadPrefs(user.id);
    if (versioned && version !== String(before.version)) {
      db.exec('ROLLBACK');
      return refused(409, 'Your email settings changed somewhere else, so nothing was saved. What is saved now is shown; make your change again.');
    }
    const values: Record<string, boolean> = {};
    for (const k of boxes) {
      const column = NOTICES[k].column!;
      const on = text(k === 'submission' ? 'notify' : column) === '1';
      db.prepare(`UPDATE users SET ${column} = ? WHERE id = ?`).run(on ? 1 : 0, user.id);
      if (k === 'submission') {
        audit('account.notify_submissions', { userId: user.id, ip, detail: { enabled: on } });
        message = on ? 'You will get an email when a story is submitted.' : 'You will not get emails about new submissions.';
      } else values[k] = on;
    }
    if (Object.keys(values).length) {
      audit('account.notify_work', { userId: user.id, ip, detail: values });
      message = 'Your email settings were saved.';
    }
    if (versioned) {
      const daily = new Set(before.daily);
      for (const k of possible) {
        const when = text(`when_${k}`);
        if (when === 'daily') daily.add(k);
        else if (when === 'now') daily.delete(k);
      }
      let sections = before.sections;
      if (form.has('sections_shown')) {
        const current = openSections(user);
        const ticked = new Set(form.getAll('section'));
        // A key this release doesn't know is kept; one that was offered is as the boxes say.
        sections = [...current.filter((k) => ticked.has(k)), ...before.sections.filter((k) => !current.includes(currentSectionKey(k)))];
      }
      const next = { daily: PERSONAL_KEYS.filter((k) => daily.has(k)), quietStart: quiet ? quiet[0] : before.quietStart, quietEnd: quiet ? quiet[1] : before.quietEnd, sections };
      const fields = (['daily', 'quietStart', 'quietEnd', 'sections'] as const).filter((f) => JSON.stringify(next[f]) !== JSON.stringify(f === 'daily' ? PERSONAL_KEYS.filter((k) => before.daily.includes(k)) : before[f]));
      if (fields.length) {
        audit('account.notice_prefs', { userId: user.id, ip, detail: { fields } });
        message = 'Your email settings were saved.';
      }
      db.prepare(
        `INSERT INTO notice_prefs (user_id, daily, quiet_start, quiet_end, sections, version) VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(user_id) DO UPDATE SET daily = excluded.daily, quiet_start = excluded.quiet_start, quiet_end = excluded.quiet_end, sections = excluded.sections, version = excluded.version`,
      ).run(user.id, JSON.stringify(next.daily), next.quietStart, next.quietEnd, JSON.stringify(next.sections), before.version + 1);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return { ok: true, status: 200, message };
}
