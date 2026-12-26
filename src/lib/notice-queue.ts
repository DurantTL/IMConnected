// Sends what waited (issue #249): the daily summary after 7:00 America/Chicago, and notices held for quiet hours once
// they end. One unref'd timer started with the server (notice-start.ts), never at build or prerender. A person's rows are
// claimed in one transaction before anything is sent, so a restart or a second process never sends them twice; a message
// that may have been taken is never sent again. Everything is judged again here, and titles are read here.
import { getDb } from './db';
import { activeSql } from './actor-sql';
import { loadActor, loadDraftItem } from './draft-access';
import { can } from './permissions';
import { mailDb } from './mail/settings';
import { buildSubmissionNotice, buildSummaryEmail, buildWorkflowEmail, emailConfigured, postEmail } from './email';
import { dressed, orgAllows } from './notice-settings';
import { beforeSummary, inQuietHours, loadPrefs, sectionWanted, summaryDayFor } from './notice-prefs';
import { NOTICES, NOTICE_KEYS, isNoticeKind, type NoticeKind } from './notice-kinds';
import { forgetHeld, workflowRecipient } from './workflow-mail';

/** A row this old is dropped whatever happened to it. */
export const KEEP_MS = 7 * 24 * 3600_000;
const GAP_MS = 1000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface QueueRow { id: number; kind: string; draft_id: number; created_at: number }
interface Claim { rows: QueueRow[]; summaryDay: string | null; before: string | null }

/** Take what is due for one person, or null. Only one process can take a row. */
function claim(userId: number, now: number): Claim | null {
  const db = getDb();
  db.exec('BEGIN IMMEDIATE');
  try {
    const prefs = loadPrefs(userId);
    let out: Claim | null = null;
    if (!inQuietHours(prefs, now)) {
      const day = summaryDayFor(now);
      const waiting = db.prepare('SELECT id, kind, draft_id, created_at FROM notice_queue WHERE user_id = ? AND claimed_at IS NULL ORDER BY id').all(userId) as unknown as QueueRow[];
      // A daily kind goes in the summary; anything else only waited for quiet hours to end.
      const daily = (r: QueueRow) => prefs.daily.includes(r.kind as NoticeKind);
      const rows = waiting.filter((r) => !daily(r) || (prefs.summaryDay !== day && beforeSummary(r.created_at, day)));
      if (rows.length) {
        const mark = db.prepare('UPDATE notice_queue SET claimed_at = ? WHERE id = ?');
        for (const r of rows) mark.run(now, r.id);
        const summary = rows.some(daily);
        if (summary) db.prepare('UPDATE notice_prefs SET summary_day = ? WHERE user_id = ?').run(day, userId);
        out = { rows, summaryDay: summary ? day : null, before: prefs.summaryDay };
      }
    }
    db.exec('COMMIT');
    return out;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

const done = (rows: QueueRow[]): void => {
  const drop = getDb().prepare('DELETE FROM notice_queue WHERE id = ?');
  for (const r of rows) drop.run(r.id);
};

/** Nothing was taken (the hourly limit, or a certain refusal): put them back. A newer waiting copy of the same notice replaces the old one. */
function release(userId: number, taken: Claim): void {
  const db = getDb();
  const back = db.prepare('UPDATE OR IGNORE notice_queue SET claimed_at = NULL WHERE id = ?');
  for (const r of taken.rows) if (Number(back.run(r.id).changes) !== 1) done([r]);
  if (taken.summaryDay) db.prepare('UPDATE notice_prefs SET summary_day = ? WHERE user_id = ?').run(taken.before, userId);
}

interface Due { kind: NoticeKind; draftId: number; to: string; title: string }

/** Should this person still get this notice now? Their address and the draft's title if so. */
function judge(userId: number, kind: NoticeKind, draftId: number): Due | null {
  const db = getDb();
  // Set up: active, with a second factor.
  const user = db
    .prepare(
      `SELECT u.email, u.notify_submissions FROM users u WHERE u.id = ? AND ${activeSql('u')}
         AND (EXISTS (SELECT 1 FROM totp_credentials t WHERE t.user_id = u.id AND t.confirmed_at IS NOT NULL)
              OR EXISTS (SELECT 1 FROM passkeys k WHERE k.user_id = u.id))`,
    )
    .get(userId) as { email: string; notify_submissions: number } | undefined;
  if (!user) return null;
  if (kind === 'review' || kind === 'changes' || kind === 'approved' || kind === 'assigned') {
    const who = workflowRecipient(kind, draftId, userId, 0); // the person who acted was never queued
    return who && { kind, draftId, to: who.to, title: who.title };
  }
  if (kind !== 'submission' || user.notify_submissions !== 1) return null;
  const actor = loadActor(userId), item = loadDraftItem(draftId);
  if (!actor || !item || !can(actor, 'submission.notify') || !can(actor, 'draft.view', item)) return null;
  if (!orgAllows(kind, actor.role === 'admin' ? 'admin' : actor.roleId) || !sectionWanted(userId, kind, item.section)) return null;
  const d = db.prepare("SELECT title FROM drafts WHERE id = ? AND status IN ('new', 'in_review')").get(draftId) as { title: string } | undefined;
  return d ? { kind, draftId, to: user.email, title: d.title } : null;
}

/** The message a single held notice would have been, had it gone right away. */
function single(n: Due, link: string) {
  if (n.kind !== 'submission') return dressed(n.kind, buildWorkflowEmail(n.kind as 'review', n.title, link));
  const d = getDb().prepare("SELECT church, source, CASE WHEN json_valid(announcement) THEN json_extract(announcement, '$.kind') END AS what FROM drafts WHERE id = ?").get(n.draftId) as
    | { church: string; source: string; what: string | null }
    | undefined;
  const what = d?.what === 'announcement' || d?.what === 'event' ? d.what : 'story';
  return dressed('submission', buildSubmissionNotice(n.title, d?.church ?? '', link, d?.source === 'agent', what));
}

/** The one message for what was claimed, judged now; null when nothing is left to say. Sends nothing. */
function messageFor(userId: number, taken: Claim, env: NodeJS.ProcessEnv) {
  const due = taken.rows.flatMap((r) => (isNoticeKind(r.kind) ? judge(userId, r.kind, r.draft_id) ?? [] : []));
  // What is no longer true was never told, so if it becomes true again it is news.
  for (const r of taken.rows) if (!due.some((n) => n.kind === r.kind && n.draftId === r.draft_id)) forgetHeld(r.kind, r.draft_id, userId);
  if (!due.length) return null;
  const site = (env.SITE_URL || 'https://stories.imadventist.org').replace(/\/+$/, '');
  const link = (id: number) => `${site}/admin/drafts/${id}`;
  const mail =
    due.length === 1 && !taken.summaryDay
      ? single(due[0], link(due[0].draftId))
      : dressed('summary', buildSummaryEmail(
          NOTICE_KEYS.map((k) => ({ name: NOTICES[k].name, lines: due.filter((n) => n.kind === k).map((n) => ({ title: n.title, link: link(n.draftId) })) })),
          !!taken.summaryDay,
          `${site}/admin/my-work`,
        ));
  return { to: due[0].to, ...mail };
}

/** Waits between tries after the service certainly took nothing; after the last one the rows are dropped. */
const RETRY_MIN = [10, 60, 180];
const tries = new Map<number, { count: number; next: number }>();
/** At the hourly limit nobody is tried again before this. */
let roomAt = 0;
const minutes = (n: number, env: NodeJS.ProcessEnv): number => n * (Number(env.NOTICE_RETRY_MINUTE_MS) || 60_000);

type Sent = 'nothing' | 'tried' | 'limited';
async function sendFor(userId: number, taken: Claim, env: NodeJS.ProcessEnv): Promise<Sent> {
  let message: ReturnType<typeof messageFor>;
  try {
    message = messageFor(userId, taken, env);
  } catch (err) {
    release(userId, taken); // nothing was tried, so it is looked at again next time
    throw err;
  }
  if (!message) {
    done(taken.rows);
    tries.delete(userId);
    return 'nothing';
  }
  const res = await postEmail({ purpose: 'editorial', ...message }, env);
  if (!res.sent) console.error(`[notices] held email to user ${userId} was not sent: ${res.reason}`);
  if (!res.sent && res.limited) {
    release(userId, taken);
    roomAt = Date.now() + minutes(10, env);
    return 'limited';
  }
  const count = tries.get(userId)?.count ?? 0;
  if (!res.sent && res.refused && count < RETRY_MIN.length) {
    release(userId, taken);
    tries.set(userId, { count: count + 1, next: Date.now() + minutes(RETRY_MIN[count], env) });
  } else {
    done(taken.rows);
    tries.delete(userId);
  }
  return 'tried';
}

let running = false;

/** One wake of the timer. Never throws. */
export async function noticeTick(env = process.env): Promise<void> {
  if (running) return;
  running = true;
  try {
    if (!mailDb()) return;
    const db = getDb();
    db.prepare('DELETE FROM notice_queue WHERE created_at < ?').run(Date.now() - KEEP_MS);
    if (!emailConfigured(env) || Date.now() < roomAt) return;
    const people = db.prepare('SELECT DISTINCT user_id FROM notice_queue WHERE claimed_at IS NULL ORDER BY user_id').all() as { user_id: number }[];
    for (const { user_id: userId } of people) {
      try {
        if (Date.now() < (tries.get(userId)?.next ?? 0)) continue;
        const taken = claim(userId, Date.now());
        const out = taken ? await sendFor(userId, taken, env) : 'nothing';
        if (out === 'limited') break;
        if (out === 'tried') await sleep(GAP_MS);
      } catch {
        console.error(`[notices] held email to user ${userId} failed unexpectedly`);
      }
    }
  } catch (err) {
    console.error('[notices] check failed:', err instanceof Error ? err.message.slice(0, 200) : 'unknown error');
  } finally {
    running = false;
  }
}

let timer: ReturnType<typeof setInterval> | undefined;

export function ensureNoticeTimer(env = process.env): void {
  if (timer) return;
  const n = Number(env.NOTICE_CHECK_MS);
  timer = setInterval(() => void noticeTick(env), Number.isFinite(n) && n >= 100 ? n : 60_000);
  timer.unref?.();
  void noticeTick(env);
}
