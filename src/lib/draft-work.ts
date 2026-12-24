// Assignments, due dates and private notes (issue #180). All of it is work information, not content: nothing here moves
// drafts.updated_at, the review step, the last changer or the revisions, and nothing grants access. Every write is judged
// inside one transaction by permissions.ts and audited with ids only; note text never reaches the audit log or a log.
import { getDb } from './db';
import { audit } from './auth/audit';
import { tx, fail, isEditable, assignSections, type DraftStatus, type Failure } from './drafts';
import { loadActor, loadDraftItem, SECTIONS_SQL } from './draft-access';
import { can, canBeAssigned, levelLabel, type Actor, type DraftItem } from './permissions';
import { NEEDS_OWNER_SQL, isOverdue } from './work-sql';
import { validDate } from './storyfile';
import { forgetAssignedMail, sendWorkflowMail } from './workflow-mail';

export const NOTE_MAX = 2000;
export const NOTES_PER_DRAFT = 200;

export interface DraftWork {
  assigneeId: number | null;
  assigneeName: string | null;
  dueDate: string | null;
  workVersion: number;
  needsOwner: boolean;
  overdue: boolean;
  noteCount: number;
}

export function getWork(draftId: number, now = Date.now()): DraftWork | null {
  const r = getDb()
    .prepare(
      `SELECT d.status, d.assignee_id, d.due_date, d.work_version, (SELECT name FROM users u WHERE u.id = d.assignee_id) AS name,
         ${NEEDS_OWNER_SQL} AS needs_owner, (SELECT COUNT(*) FROM draft_notes n WHERE n.draft_id = d.id) AS notes
       FROM drafts d WHERE d.id = ?`,
    )
    .get(draftId) as Record<string, unknown> | undefined;
  if (!r) return null;
  const dueDate = typeof r.due_date === 'string' ? r.due_date : null;
  return {
    assigneeId: r.assignee_id == null ? null : Number(r.assignee_id),
    assigneeName: typeof r.name === 'string' ? r.name : null,
    dueDate,
    workVersion: Number(r.work_version),
    needsOwner: Number(r.needs_owner) === 1,
    overdue: isOverdue(dueDate, String(r.status), now),
    noteCount: Number(r.notes),
  };
}

const activePeople = (): (Actor & { name: string })[] =>
  getDb().prepare(`SELECT u.id, u.name, u.role, u.access, u.status, ${SECTIONS_SQL} FROM users u WHERE u.status = 'active' ORDER BY lower(u.name), u.id`).all() as unknown as (Actor & { name: string })[];

/** Who the picker offers: names and roles (never addresses), only to someone who may assign this draft. */
export function assignablePeople(viewer: Actor, draftId: number): { id: number; name: string; role: string }[] {
  const item = loadDraftItem(draftId);
  if (!can(viewer, 'draft.assign', item)) return [];
  return activePeople().filter((p) => canBeAssigned(p, item)).map((p) => ({ id: p.id, name: p.name, role: levelLabel(p) }));
}

/** The people a list's "Assigned to" menu names: those assigned to a draft the viewer may assign. */
export function assignedPeople(viewer: Actor): { id: number; name: string }[] {
  const sections = assignSections(viewer);
  if (sections && !sections.length) return [];
  return getDb()
    .prepare(
      `SELECT DISTINCT u.id, u.name FROM drafts d JOIN users u ON u.id = d.assignee_id
       ${sections ? `WHERE d.section IN (${sections.map(() => '?').join(', ')})` : ''} ORDER BY lower(u.name), u.id`,
    )
    .all(...(sections ?? [])) as { id: number; name: string }[];
}

export type WorkResult = { ok: true } | (Failure & { hidden?: boolean });

/** The actor and draft as they are now, or the refusal: a draft the person may not open reads as gone. */
function open(draftId: number, userId: number): { actor: Actor; item: DraftItem; status: DraftStatus } | (Failure & { hidden: true }) {
  const actor = loadActor(userId), item = loadDraftItem(draftId);
  if (!actor || !item || !can(actor, 'draft.view', item)) return { ...fail('invalid', 'draft_gone'), hidden: true };
  return { actor, item, status: item.status as DraftStatus };
}

/**
 * Set who is working on a draft and when it is due. `assignee` is a user id, null (nobody) or 'keep'; `due` is
 * YYYY-MM-DD, '' (none) or 'keep'. Someone who may not assign can only hand back their own assignment.
 * `expected` is the work_version the person was looking at.
 */
export function setWork(draftId: number, userId: number, expected: number, assignee: number | null | 'keep', due: string | 'keep', ip: string): WorkResult {
  // Set only when the assignee really changes to someone: not for a date, a kept name, a refusal or handing back.
  let newAssignee: number | null = null, handedBack = false;
  const result = tx((): WorkResult => {
    const at = open(draftId, userId);
    if ('ok' in at) return at;
    const cur = getDb().prepare('SELECT assignee_id, due_date, work_version FROM drafts WHERE id = ?').get(draftId) as { assignee_id: number | null; due_date: string | null; work_version: number };
    const mayAssign = can(at.actor, 'draft.assign', at.item);
    const handBack = assignee === null && due === 'keep' && cur.assignee_id === userId;
    if (!mayAssign && !handBack) return fail('forbidden', 'not_allowed');
    if (!isEditable({ status: at.status })) return fail('locked', 'closed');
    if (cur.work_version !== expected) return fail('conflict', 'work_conflict');
    const nextAssignee = assignee === 'keep' ? cur.assignee_id : assignee;
    if (assignee !== 'keep' && assignee !== null && assignee !== cur.assignee_id && !canBeAssigned(loadActor(assignee), at.item)) return fail('invalid', 'assignee_bad');
    let nextDue = cur.due_date;
    if (due !== 'keep') {
      if (due && !(/^20\d{2}-\d{2}-\d{2}$/.test(due) && validDate(due))) return fail('invalid', 'due_bad');
      nextDue = due || null;
    }
    const moved = nextAssignee !== cur.assignee_id, dated = nextDue !== cur.due_date;
    if (!moved && !dated) return { ok: true };
    const now = Date.now();
    getDb().prepare('UPDATE drafts SET assignee_id = ?, due_date = ?, work_version = work_version + 1 WHERE id = ?').run(nextAssignee, nextDue, draftId);
    if (moved) {
      getDb().prepare('UPDATE drafts SET assigned_by = ?, assigned_at = ? WHERE id = ?').run(nextAssignee === null ? null : userId, nextAssignee === null ? null : now, draftId);
      audit(nextAssignee === null ? 'draft.unassign' : 'draft.assign', { userId, target: `draft:${draftId}`, detail: { assignee: nextAssignee ?? cur.assignee_id }, ip });
    }
    if (dated) audit('draft.due', { userId, target: `draft:${draftId}`, detail: { due: nextDue }, ip });
    if (moved) newAssignee = nextAssignee;
    handedBack = moved && cur.assignee_id === userId; // they gave it up themselves
    return { ok: true };
  });
  // Issue #181: only after the commit, never awaited, never able to fail the action.
  if (result.ok && handedBack) forgetAssignedMail(draftId, userId);
  if (result.ok && newAssignee !== null) sendWorkflowMail('assigned', draftId, userId, newAssignee);
  return result;
}

/** Plain text as stored: line breaks kept (as \n), other control characters removed, ends trimmed. */
export const cleanNote = (value: string): string =>
  // eslint-disable-next-line no-control-regex
  value.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim();

export function addNote(draftId: number, userId: number, value: string, ip: string): WorkResult {
  const body = cleanNote(value);
  return tx((): WorkResult => {
    const at = open(draftId, userId);
    if ('ok' in at) return at;
    if (!can(at.actor, 'draft.note', at.item)) return fail('forbidden', 'not_allowed');
    if (!isEditable({ status: at.status })) return fail('locked', 'note_closed');
    if (!body) return fail('invalid', 'note_required');
    if (body.length > NOTE_MAX) return fail('invalid', 'note_long');
    const count = Number((getDb().prepare('SELECT COUNT(*) AS c FROM draft_notes WHERE draft_id = ?').get(draftId) as { c: number }).c);
    if (count >= NOTES_PER_DRAFT) return fail('invalid', 'note_limit');
    const id = Number(getDb().prepare('INSERT INTO draft_notes (draft_id, author_id, body, created_at) VALUES (?, ?, ?, ?)').run(draftId, userId, body, Date.now()).lastInsertRowid);
    audit('draft.note_add', { userId, target: `draft:${draftId}`, detail: { note: id }, ip });
    return { ok: true };
  });
}

/** The note's author, or an administrator, on a draft they can open. */
export const mayDeleteNote = (actor: Actor, authorId: number | null): boolean => actor.role === 'admin' || authorId === actor.id;

export function deleteNote(draftId: number, userId: number, noteId: number, ip: string): WorkResult {
  return tx((): WorkResult => {
    const at = open(draftId, userId);
    if ('ok' in at) return at;
    const note = getDb().prepare('SELECT author_id FROM draft_notes WHERE id = ? AND draft_id = ?').get(noteId, draftId) as { author_id: number | null } | undefined;
    if (!note) return fail('invalid', 'note_gone');
    if (!mayDeleteNote(at.actor, note.author_id)) return fail('forbidden', 'not_allowed');
    getDb().prepare('DELETE FROM draft_notes WHERE id = ?').run(noteId);
    audit('draft.note_delete', { userId, target: `draft:${draftId}`, detail: { note: noteId }, ip });
    return { ok: true };
  });
}

export interface DraftNote { id: number; authorId: number | null; authorName: string | null; body: string; createdAt: number }

export const listNotes = (draftId: number): DraftNote[] =>
  getDb()
    .prepare('SELECT n.id, n.author_id AS authorId, u.name AS authorName, n.body, n.created_at AS createdAt FROM draft_notes n LEFT JOIN users u ON u.id = n.author_id WHERE n.draft_id = ? ORDER BY n.created_at, n.id')
    .all(draftId) as unknown as DraftNote[];
