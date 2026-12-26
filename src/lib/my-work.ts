// The My work page (issue #180): four groups for one person, each draft in the first group that fits, all scoped in SQL.
// The groups themselves are workWhere() in drafts.ts, so the page, its badge and the "See all" lists cannot disagree.
import { getDb } from './db';
import { listDraftsPage, badgeWhere, scopeSql, toCheckWhere, assignSections, WORK_GROUPS, type DraftListPage, type WorkGroup } from './drafts';
import { draftScope, type Actor } from './permissions';

/** The badge: changes requested from me plus assigned to me, each draft once. */
export function countMyWork(actor: Actor): number {
  const own = scopeSql(draftScope(actor));
  const w = badgeWhere(actor);
  const where = [w.sql, own.sql].filter(Boolean).join(' AND ');
  return Number((getDb().prepare(`SELECT COUNT(*) AS c FROM drafts d WHERE ${where}`).get(...w.args, ...own.args) as { c: number }).c);
}

/** The groups this person can have: "waiting for my review" only for someone who may publish somewhere. */
export function myWorkGroups(actor: Actor): WorkGroup[] {
  const sections = assignSections(actor);
  return WORK_GROUPS.filter((g) => g !== 'review' || sections === null || sections.length > 0);
}

export const listWork = (actor: Actor, group: WorkGroup, now = Date.now()): DraftListPage =>
  listDraftsPage({ work: group, kind: 'all', status: 'open', sort: 'due' }, draftScope(actor), actor, now);

/** How many drafts are waiting for this person's review (issue #250): the total of the list the Review menu item opens. */
export function countToCheck(actor: Actor): number {
  const own = scopeSql(draftScope(actor));
  const w = toCheckWhere(actor);
  const where = [w.sql, own.sql].filter(Boolean).join(' AND ');
  return Number((getDb().prepare(`SELECT COUNT(*) AS c FROM drafts d WHERE ${where}`).get(...w.args, ...own.args) as { c: number }).c);
}
