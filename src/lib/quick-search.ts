// Quick search (issue #253): one function for the dialog's JSON route and the plain page /admin/find. It decides no
// access of its own: stories come from the Content list's scoped queries, screens from newMenu(), settings from
// findSettings() and actions from what "New" offers. Stories carry a title, a type and a status, nothing else.
import { featuresOff, kindOffNote, kindOn } from './features';
import { findContent, contentHref, parseContentFilter, type ContentRow } from './content-list';
import { newMenu } from './admin-menu';
import { newStarts } from './new-start';
import { findSettings, matcher, SEARCH_MAX } from './settings-map';
import { can, mayOpenInRoleView, type Actor } from './permissions';
import { KIND_LABEL } from './draft-list-ui';
import { siteUrl } from './draft-http';

export { SEARCH_MAX };
export const PER_KIND = 8;

export interface Result { label: string; href?: string; note?: string; kind?: string }
export interface ResultGroup { id: 'stories' | 'screens' | 'settings' | 'actions'; label: string; items: Result[] }

const SCREEN_WORDS: Record<string, string> = {
  home: 'start next draft coming up', review: 'check publish approve queue waiting', content: 'stories announcements events drafts published list rejected',
  calendar: 'schedule dates due month', photos: 'library pictures images upload', newsletter: 'issues magazine email cover', social: 'facebook instagram threads linkedin post carousel caption',
  settings: 'all settings', audience: 'visitor numbers views statistics traffic readers campaigns spreadsheet', 'audience-search': 'search console words queries close to the top of google page one clicks position property', 'audience-links': 'qr code poster bulletin campaign link utm short address print arrivals', 'my-work': 'assigned due my drafts waiting', pages: 'about contact', authors: 'byline writer profile',
  churches: 'school club', topics: 'series tags', help: 'guides how tour questions',
};

const status = (r: ContentRow): string =>
  !r.open ? (r.slug === null && r.draftStatus === 'rejected' ? 'Rejected' : 'Published')
    : r.publishAt !== null ? 'Scheduled' : r.review === 'submitted' ? 'Needs review' : 'Draft';

export function quickSearch(actor: Actor, query: string, viewing = false): { q: string; groups: ResultGroup[]; more: string | null } {
  const q = query.slice(0, SEARCH_MAX).trim();
  const match = matcher(q);
  const found = q ? findContent(q, actor, PER_KIND) : { rows: [], more: false };
  const base = siteUrl();
  const stories: Result[] = found.rows.map((r) => ({
    label: r.title || 'Untitled story',
    href: r.draftId !== null && (r.open || r.slug === null) ? `/admin/drafts/${r.draftId}`
      // A hidden live item (issue #296) has no page to open: the Content list is where it can be found.
      : kindOn(r.kind) ? `${base}/stories/${r.slug}/` : contentHref({ ...parseContentFilter(new URLSearchParams({ q: r.title })), page: 1 }),
    note: `${KIND_LABEL[r.kind]}${kindOffNote(r.kind)}, ${status(r)}`,
  }));
  const menu = newMenu(actor);
  const screenList = [
    ...menu.filter((g) => g.key !== 'settings').flatMap((g) => [{ key: g.key as string, label: g.label, href: g.href }, ...g.items]),
    ...menu.filter((g) => g.key === 'settings').map((g) => ({ key: g.key as string, label: g.label, href: g.href })),
    ...(can(actor, 'audience.links') ? [{ key: 'audience-links', label: 'Campaign links', href: '/admin/audience/links' }] : []),
    ...(can(actor, 'searchconsole.view') ? [{ key: 'audience-search', label: 'Google search', href: '/admin/audience/search' }] : []),
    { key: 'help', label: 'Help', href: '/admin/help' },
  ];
  const screens: (Result & { rank: number })[] = [];
  for (const s of screenList) {
    const rank = match?.(s.label, SCREEN_WORDS[s.key] ?? '') ?? null;
    if (rank !== null) screens.push({ label: s.label, href: s.href, rank });
  }
  const allowed = menu.find((g) => g.key === 'settings')?.items ?? [];
  const settings: Result[] = findSettings(q, allowed, (action) => can(actor, action), featuresOff()).map((f) => ({ label: f.label, href: f.href, note: f.where }));
  // The read-only view of a role can start nothing, and some places don't open in it.
  const actions: Result[] = viewing ? [] : newStarts(actor).filter((s) => match && match(s.search, s.words) !== null).map((s) => ({ label: s.search, href: s.href, kind: s.kind }));
  const open = (r: Result) => !viewing || !r.href?.startsWith('/admin') || mayOpenInRoleView(r.href.split(/[?#]/)[0]);
  const groups: ResultGroup[] = [
    { id: 'stories' as const, label: 'Stories', items: stories },
    { id: 'screens' as const, label: 'Screens', items: screens.sort((a, b) => b.rank - a.rank).map(({ label, href }) => ({ label, href })) },
    { id: 'settings' as const, label: 'Settings', items: settings },
    { id: 'actions' as const, label: 'Actions', items: actions },
  ].map((g) => ({ ...g, items: g.items.filter(open).slice(0, PER_KIND) })).filter((g) => g.items.length);
  return { q, groups, more: found.more ? contentHref({ ...parseContentFilter(new URLSearchParams({ q })), page: 1 }) : null };
}
