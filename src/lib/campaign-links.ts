// Campaign links (issue #280): the only reader and writer of audience_links. A link is a plain address of one of our own
// pages with three campaign words, so it goes on working whatever happens here; its arrivals are the visitor numbers
// with the same words. A link's name may name a person: it is never logged or audited (ids and field names only).
import { getDb } from './db';
import { audit } from './auth/audit';
import { tx } from './drafts';
import { exists, flush, forgetLinkWords, hasArrivals, seen, type Reach } from './audience';
import { can, linkReach, type Actor } from './permissions';
import { getPublicStories } from './public-stories';
import { sections } from './sections';
import { sitePathOff } from './features';
import { viewingNow } from './view-context';
import { zoneDay } from './organization';
import { LINK_MAX, NAME_MAX, cleanName, readPlace, slugTag, tagProblem, tagWith } from './campaign-link-rules';

export interface Link {
  id: number; name: string; path: string; place: string; source: string; medium: string; campaign: string;
  /** The organization's day it was made (YYYY-MM-DD). */
  since: string;
  version: number; archived: boolean; createdAt: number;
}
interface Row { id: number; name: string; path: string; place: string; source: string; medium: string; campaign: string; since: string; version: number; archived_at: number | null; created_at: number }
const COLUMNS = 'id, name, path, place, source, medium, campaign, since, version, archived_at, created_at';
const link = (r: Row): Link => ({ id: Number(r.id), name: r.name, path: r.path, place: r.place, source: r.source, medium: r.medium, campaign: r.campaign, since: r.since, version: Number(r.version), archived: r.archived_at !== null, createdAt: Number(r.created_at) });

/** Every link this person may see, newest first. */
export function listLinks(actor: Actor): Link[] {
  if (!can(actor, 'audience.links')) return [];
  const s = seen(linkReach(actor));
  return (getDb().prepare(`SELECT ${COLUMNS} FROM audience_links WHERE deleted_at IS NULL AND ${s.sql} ORDER BY created_at DESC, id DESC`).all(...s.args) as unknown as Row[]).map(link);
}

/** One link, or null when there is none this person may see. */
export function getLink(actor: Actor, id: number): Link | null {
  if (!Number.isSafeInteger(id) || id <= 0 || !can(actor, 'audience.links')) return null;
  const s = seen(linkReach(actor));
  const row = getDb().prepare(`SELECT ${COLUMNS} FROM audience_links WHERE id = ? AND deleted_at IS NULL AND ${s.sql}`).get(id, ...s.args) as unknown as Row | undefined;
  return row ? link(row) : null;
}

/** May a link to this page be made or seen with this reach? */
function within(reach: Reach, path: string): boolean {
  if (!reach) return true;
  const s = seen(reach);
  return !!getDb().prepare(`SELECT 1 FROM (SELECT ? AS path) WHERE ${s.sql}`).get(path, ...s.args);
}

/** Of these live stories, those this person may make a link to. */
export function linkableStories(actor: Actor, slugs: (string | null)[]): Set<string> {
  if (!can(actor, 'audience.links')) return new Set();
  const reach = linkReach(actor);
  return new Set(slugs.filter((slug): slug is string => !!slug && within(reach, `/stories/${slug}`)));
}

export interface Choices { home: boolean; sections: { path: string; label: string }[]; pages: { path: string; label: string }[]; stories: { path: string; label: string }[] }
/** How many of the newest stories the list holds; an older one is chosen by its address. */
export const STORY_CHOICES = 200;

/** What the form offers: live pages of this site, and for someone with sections or groups only their own stories. */
export async function pageChoices(actor: Actor): Promise<Choices> {
  const reach = linkReach(actor);
  const stories = [...await getPublicStories()]
    .sort((a, b) => b.data.date.valueOf() - a.data.date.valueOf())
    .map((s) => ({ path: `/stories/${s.id}`, label: s.data.title }))
    .filter((s) => within(reach, s.path) && !sitePathOff(s.path))
    .slice(0, STORY_CHOICES);
  if (reach) return { home: false, sections: [], pages: [], stories };
  const pages = (getDb().prepare(`SELECT live_slug AS slug, COALESCE(CASE WHEN json_valid(COALESCE(live_content, content)) THEN json_extract(COALESCE(live_content, content), '$.title') END, live_slug) AS title
    FROM pages WHERE live = 1 AND live_slug IS NOT NULL ORDER BY title`).all() as unknown as { slug: string; title: string }[]);
  return {
    home: true,
    sections: sections().map((s) => ({ path: `/${s.key}`, label: s.label })).filter((s) => !sitePathOff(s.path)),
    pages: pages.map((p) => ({ path: `/pages/${p.slug}`, label: p.title })).filter((p) => !sitePathOff(p.path)),
    stories,
  };
}

export type Saved = { ok: true; id: number } | { ok: false; status: 400 | 403 | 404 | 409; error: string; field?: 'name' | 'page' | 'place' | 'tag' };
const no = (status: 400 | 403 | 404 | 409, error: string, field?: 'name' | 'page' | 'place' | 'tag'): Saved => ({ ok: false, status, error, field });
const NOT_ALLOWED = 'You don’t have permission to do that.';
const GONE = 'That link was not found.';
const CHANGED = 'Someone else changed this link, so nothing was saved. Look at it as it is now, then try again.';

const nameProblem = (name: string): string | null => (!name ? 'Give the link a name.' : name.length > NAME_MAX ? `The name can be ${NAME_MAX} characters at most.` : null);

/** `path` null: the address given was not one of this site. */
export interface NewLink { name: string; path: string | null; place: string; tag: string }

export async function createLink(actor: Actor, input: NewLink, ip: string): Promise<Saved> {
  if (!can(actor, 'audience.links')) return no(403, NOT_ALLOWED);
  const name = cleanName(input.name);
  const problem = nameProblem(name);
  if (problem) return no(400, problem, 'name');
  const path = input.path;
  if (!path || !(await exists(path))) return no(400, 'Choose a page of this site that readers can open now, or paste its address. Other websites can’t be used.', 'page');
  const place = readPlace(input.place);
  if (!place) return no(400, 'Choose where the link will be used.', 'place');
  const typed = String(input.tag ?? '').trim();
  const tag = typed || slugTag(name);
  const wrong = tagProblem(place, tag);
  if (wrong) return no(400, typed ? wrong : `No campaign tag could be made from the name. ${wrong} Type one under “Campaign tag”.`, 'tag');
  // What is still waiting in memory counts when a tag is asked about below.
  if (!viewingNow()) flush();
  const saved = tx((): Saved => {
    const reach = linkReach(actor);
    if (!within(reach, path)) return no(400, 'You can make links to the stories of your own sections or groups only.', 'page');
    const db = getDb();
    const { n } = db.prepare('SELECT COUNT(*) AS n FROM audience_links WHERE deleted_at IS NULL').get() as { n: number };
    if (Number(n) >= LINK_MAX) return no(409, `There are already ${LINK_MAX} links, the most there can be. Delete one you no longer need first.`);
    const words = [place.source, place.medium, tag] as const;
    const taken = db.prepare('SELECT id FROM audience_links WHERE source = ? AND medium = ? AND campaign = ?');
    const same = taken.get(...words) as { id: number } | undefined;
    // Someone who sees only their own stories is told of their own links, and otherwise one thing whatever the reason, so
    // the answer never says which tags others use, used once or counted.
    if (reach && (same || hasArrivals(...words))) {
      const own = same && getLink(actor, Number(same.id));
      return no(409, own ? `Your link “${own.name}” already has the tag “${tag}” for this kind of place. Choose a different tag.` : `The tag “${tag}” can’t be used here. Choose a different one, for example with the month or the place added.`, 'tag');
    }
    if (same) {
      return no(409, `A link with the tag “${tag}” was already made for this kind of place, perhaps one since deleted. Its printed codes still work, so choose a different tag.`, 'tag');
    }
    // A new link starts clean, so its own page and the Audience screen always give the same number.
    if (hasArrivals(...words)) {
      let n = 2;
      const free = (t: string) => !tagProblem(place, t) && !taken.get(place.source, place.medium, t) && !hasArrivals(place.source, place.medium, t);
      while (n < 100 && !free(tagWith(tag, n))) n++;
      return no(409, `The tag “${tag}” already has visits, from a link that was not made here. Choose a different tag${n < 100 ? `, such as “${tagWith(tag, n)}”` : ''}, so this link starts from nothing.`, 'tag');
    }
    const now = Date.now();
    const id = Number(db.prepare('INSERT INTO audience_links (name, path, place, source, medium, campaign, since, created_by, created_at, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(name, path, place.key, ...words, zoneDay(), actor.id, now, actor.id, now).lastInsertRowid);
    audit('audience.link_create', { userId: actor.id, target: `audience_link:${id}`, detail: { version: 1 }, ip });
    return { ok: true, id };
  });
  forgetLinkWords();
  return saved;
}

/** One version-checked change to a link the person may see. */
function change(actor: Actor, id: number, version: number, ip: string, action: string, changed: string[], write: (now: number) => void): Saved {
  return tx((): Saved => {
    if (!can(actor, 'audience.links')) return no(403, NOT_ALLOWED);
    const current = getLink(actor, id);
    if (!current) return no(404, GONE);
    if (current.version !== version) return no(409, CHANGED);
    write(Date.now());
    audit(action, { userId: actor.id, target: `audience_link:${id}`, detail: { version: version + 1, changed }, ip });
    return { ok: true, id };
  });
}

/** Only the name can change: the page and the three words are what is printed. */
export function renameLink(actor: Actor, id: number, typed: string, version: number, ip: string): Saved {
  const name = cleanName(typed);
  const problem = nameProblem(name);
  if (problem) return no(400, problem, 'name');
  return change(actor, id, version, ip, 'audience.link_rename', ['name'], (now) => {
    getDb().prepare('UPDATE audience_links SET name = ?, version = version + 1, updated_by = ?, updated_at = ? WHERE id = ?').run(name, actor.id, now, id);
  });
}

export function archiveLink(actor: Actor, id: number, archived: boolean, version: number, ip: string): Saved {
  return change(actor, id, version, ip, archived ? 'audience.link_archive' : 'audience.link_restore', ['archived'], (now) => {
    getDb().prepare('UPDATE audience_links SET archived_at = ?, version = version + 1, updated_by = ?, updated_at = ? WHERE id = ?').run(archived ? now : null, actor.id, now, id);
  });
}

export function deleteLink(actor: Actor, id: number, version: number, ip: string): Saved {
  const saved = change(actor, id, version, ip, 'audience.link_delete', [], (now) => {
    getDb().prepare("UPDATE audience_links SET name = '', path = '', deleted_at = ?, version = version + 1, updated_by = ?, updated_at = ? WHERE id = ?").run(now, actor.id, now, id);
  });
  forgetLinkWords();
  return saved;
}

/** The key two things share when their three words are the same. */
export const wordsKey = (v: { source: string; medium: string; campaign: string }): string => `${v.source}\t${v.medium}\t${v.campaign}`;
/** The links this person may see, by their three words: the Audience screen names a campaign after its link. */
export const linksByWords = (actor: Actor): Map<string, Link> => new Map(listLinks(actor).map((l) => [wordsKey(l), l]));
