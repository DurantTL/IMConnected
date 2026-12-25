// The POST side of the topic and series edit screens (issue #190): one reader for both kinds, so they behave alike.
import { createTag, deleteTag, updateTag, type TagKind } from './topics';
import { readFormLimited } from './draft-http';
import { OTHER_USER, otherUser } from './page-user';
import { ERRORS } from './messages';

export interface TagPost {
  status: number;
  error: string;
  /** Set after a save or a create. */
  saved?: number;
  deleted?: boolean;
  /** Someone else saved first: the form keeps the old version, so sending it again is refused again. */
  conflict?: boolean;
  /** What was sent, kept on screen after a refusal. Never set when another person is now signed in. */
  typed: Record<string, string> | null;
}

export async function tagPost(request: Request, userId: number, kind: TagKind, id: number | null, ip: string): Promise<TagPost> {
  const form = await readFormLimited(request, 16 * 1024);
  if (!form || form === 'too_big') return { status: 400, error: ERRORS.form_unreadable, typed: null };
  const text = (name: string) => (typeof form.get(name) === 'string' ? String(form.get(name)) : '');
  // A shared computer: the page was opened by someone else, so nothing is saved and their text is not shown.
  if (otherUser(form.get('page_user'), userId)) return { status: 409, error: OTHER_USER, typed: null };
  const typed = Object.fromEntries([...form.entries()].filter((e): e is [string, string] => typeof e[1] === 'string'));
  if (id !== null && !/^\d{1,16}$/.test(text('version'))) return { status: 400, error: 'The form could not be read. Reload the page and try again.', typed };
  const r = id === null ? createTag(userId, kind, text('name'), text('description'), ip)
    : text('action') === 'delete' ? deleteTag(userId, kind, id, Number(text('version')), ip)
    : updateTag(userId, kind, id, Number(text('version')), { name: text('name'), description: text('description'), hidden: text('hidden') === '1' }, ip);
  if (r.ok) return { status: 200, error: '', typed: null, ...(id !== null && text('action') === 'delete' ? { deleted: true } : { saved: r.id }) };
  const conflict = r.reason === 'conflict';
  return {
    status: r.reason === 'invalid' ? 400 : r.reason === 'gone' ? 404 : r.reason === 'forbidden' ? 403 : 409,
    error: conflict ? 'Someone else changed this entry while you were editing, so nothing was saved. What you typed is still in the form below. Open the latest version, copy across what you want to keep, and save it there.' : r.message,
    conflict, typed,
  };
}
