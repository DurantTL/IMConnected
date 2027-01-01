// The dashboard's menu (issues #138, #244, #245): one function, used by the menu itself (layouts/Admin.astro) and by the
// Roles screen's "What their menu shows", so the two can never say different things. It asks permissions.ts; it decides
// nothing of its own.
import { inPlaceWords } from './organization';
import { groupSettings } from './groups';
import { readGuide } from './style-guide-store';
import { featureOn } from './features';
import { can, mayReview, type Actor } from './permissions';
import { SETTINGS_GROUPS } from './settings-map';

export interface MenuItem { key: string; href: string; label: string }
export interface MenuGroup { label: string; items: MenuItem[] }

export function adminMenu(actor: Actor | null | undefined): MenuGroup[] {
  const when = (allowed: boolean, key: string, href: string, label: string): MenuItem[] => (allowed ? [{ key, href, label }] : []);
  const may = (action: string) => can(actor, action);
  // Issue #260: those who write the guide reach its settings; everyone else reads it, while it is on.
  const guide = may('guide.manage') ? '/admin/style-guide' : readGuide().on && actor ? '/admin/style-guide/read' : '';
  return [
    { label: 'Stories', items: [
      { key: 'my-work', href: '/admin/my-work', label: 'My work' },
      ...when(may('calendar.view'), 'calendar', '/admin/calendar', 'Calendar'),
      { key: 'drafts', href: '/admin', label: 'Stories' },
      ...when(featureOn('announcements'), 'announcements', '/admin/announcements', 'Announcements'),
      ...when(featureOn('events'), 'events', '/admin/events', 'Events'),
      ...when(may('family.manage'), 'family-notices', '/admin/family-notices', 'Family notices'),
      ...when(may('story.list'), 'published', '/admin/published', 'Published'),
      ...when(may('author.manage'), 'authors', '/admin/authors', 'Authors'),
      ...when(may('church.manage'), 'churches', '/admin/churches', inPlaceWords('Churches & schools')),
      ...when(may('topic.manage'), 'topics', '/admin/topics', 'Topics & series'),
      ...when(may('media.use'), 'media', '/admin/media', 'Photo library'),
      ...when(may('design.use'), 'designs', '/admin/designs', 'Studio'),
      ...when(may('audience.view'), 'audience', '/admin/audience', 'Audience'),
    ] },
    { label: may('newsletter.edit') || may('social.edit') ? 'Newsletter and social' : 'Newsletter', items: [
      ...when(may('magazine.view'), 'magazine', '/admin/magazine', 'Magazine'),
      ...when(may('newsletter.edit'), 'newsletters', '/admin/newsletters', 'Email newsletters'),
      ...when(may('social.edit'), 'social', '/admin/social', 'Social'),
      ...when(may('issue.manage'), 'issues', '/admin/issues', 'Newsletter issues'),
    ] },
    { label: 'Site', items: [
      ...when(may('page.manage'), 'pages', '/admin/pages', 'Pages'),
      ...when(may('navigation.manage'), 'navigation', '/admin/navigation', 'Website menu'),
      ...when(may('organization.manage'), 'organization', '/admin/organization', 'Organization'),
      ...when(may('features.manage'), 'features', '/admin/features', 'Features'),
      ...when(may('search.manage'), 'search', '/admin/search', 'Reader search'),
      ...when(may('google.manage'), 'google', '/admin/google', 'Google and sharing'),
      ...when(may('publishing.manage'), 'publishing-rules', '/admin/publishing-rules', 'Publishing rules'),
      ...when(may('sections.manage'), 'sections', '/admin/sections', 'Sections'),
      ...when(may('groups.manage'), 'groups', '/admin/groups', may('groups.manage') ? groupSettings().plural : ''),
      ...when(may('language.manage'), 'languages', '/admin/languages', 'Languages'),
      ...when(may('magazine.manage'), 'magazine-sections', '/admin/magazine/sections', 'Magazine sections'),
      ...when(may('family.settings'), 'family-settings', '/admin/family-notices/settings', 'Family notice settings'),
      ...when(may('homepage.manage'), 'homepage', '/admin/homepage', 'Home page layout'),
      ...when(may('redirects.manage'), 'redirects', '/admin/redirects', 'Old links'),
      ...when(may('sitecheck.view'), 'site-check', '/admin/site-check', 'Site check'),
      ...when(may('backups.manage'), 'backups', '/admin/backups', 'Backups'),
      ...when(may('podcast.manage') && featureOn('podcastfeed'), 'podcast', '/admin/podcast', 'Podcast feed'),
      ...when(may('storage.view'), 'storage', '/admin/storage', 'Media storage'),
      ...when(may('audience.manage'), 'audience-settings', '/admin/audience/settings', 'Visitor numbers'),
      ...when(may('searchconsole.connect'), 'search-console', '/admin/audience/search/connect', 'Search Console'),
      ...when(may('chrome.manage'), 'header-footer', '/admin/header-footer', 'Header and footer'),
      ...when(may('appearance.manage'), 'appearance', '/admin/appearance', 'Appearance'),
      ...when(!!guide, 'style-guide', guide, 'Style guide'),
      ...when(may('security.manage'), 'security', '/admin/security', 'Sign-in and security'),
      ...when(may('services.manage'), 'services', '/admin/services', 'Connections'),
      ...when(may('newsletter.connect'), 'newsletter-services', '/admin/newsletter-services', 'Newsletter services'),
      ...when(may('social.connect'), 'social-connect', '/admin/social/connect', 'Connected accounts'),
      ...when(may('notices.manage'), 'notices', '/admin/notices', 'Email notices'),
      ...when(may('editors.view') || may('people.manage'), 'editors', '/admin/editors', 'People'),
      ...when(may('roles.manage'), 'roles', '/admin/roles', 'Roles'),
      ...when(may('activity.view'), 'audit', '/admin/audit', 'Audit log'),
      { key: 'account', href: '/admin/account', label: 'My account' },
    ] },
  ].filter((g) => g.items.length);
}

// ---------- the new dashboard's menu (issue #250) ----------
// The same destinations, grouped. Every permission question is answered by adminMenu() above, so the two menus and what
// "See the dashboard as this role" shows can't disagree; only Review is added, for people who can review.

export type NewKey = 'home' | 'review' | 'content' | 'website' | 'calendar' | 'photos' | 'designs' | 'magazine' | 'newsletter' | 'audience' | 'settings';
export interface NewGroup { key: NewKey; label: string; href: string; items: MenuItem[] }

/** The Review screen (issue #252): what is waiting for this person, oldest first. */
export const REVIEW_HREF = '/admin/review';

// The new dashboard's one list (issue #251) stands for the four current ones, which keep their addresses and still
// highlight Content when opened.
const CONTENT_ITEMS = ['pages', 'family-notices', 'authors', 'churches', 'topics'];
const CONTENT_KEYS = ['content', 'drafts', 'announcements', 'events', 'published', ...CONTENT_ITEMS];

export function newMenu(actor: Actor | null | undefined): NewGroup[] {
  const all = new Map(adminMenu(actor).flatMap((g) => g.items).map((i) => [i.key, i]));
  if (can(actor, 'profile.edit')) all.set('profile', { key: 'profile', href: '/admin/profile', label: 'My profile' });
  // The Website screen (#351) is in the new menu only; the current dashboard is unchanged.
  // It opens on the first of its tabs (Home page, Menu, Colors) the person may use.
  const website = ([['homepage.manage', '/admin/website'], ['navigation.manage', '/admin/website/menu'], ['appearance.manage', '/admin/website/colors']] as const).find(([permission]) => can(actor, permission));
  if (website) all.set('website', { key: 'website', href: website[1], label: 'Website' });
  const pick = (keys: string[]) => keys.flatMap((k) => (all.has(k) ? [all.get(k)!] : []));
  /** A group that is one screen: there when that screen is. */
  const single = (key: NewKey, label: string, item: string): NewGroup[] => pick([item]).map((i) => ({ key, label, href: i.href, items: [] }));
  const settings = pick(SETTINGS_GROUPS.flatMap((g) => g.keys));
  // Email editions (issue #275) and newsletter issues share one group; with one of them it is just that screen.
  const mail = pick(['newsletters', 'social', 'issues']);
  return [
    { key: 'home' as const, label: 'Home', href: '/admin/home', items: pick(['my-work']) },
    ...(mayReview(actor) ? [{ key: 'review' as const, label: 'Review', href: REVIEW_HREF, items: [] }] : []),
    { key: 'content' as const, label: 'Content', href: '/admin/content', items: pick(CONTENT_ITEMS) },
    ...single('calendar', 'Calendar', 'calendar'),
    ...single('website', 'Website', 'website'),
    ...single('photos', 'Photos', 'media'),
    ...single('designs', 'Studio', 'designs'),
    ...single('magazine', 'Magazine', 'magazine'),
    ...(mail.length ? [{ key: 'newsletter' as const, label: mail.length === 1 && mail[0].key === 'social' ? 'Social' : 'Newsletter', href: mail[0].href, items: mail.length > 1 ? mail : [] }] : []),
    ...single('audience', 'Audience', 'audience'),
    ...(settings.length ? [{ key: 'settings' as const, label: 'Settings', href: '/admin/settings', items: settings }] : []),
  ];
}

/** Which group a page's `current` key (layouts/Admin.astro) belongs to. */
export function newGroupOf(current: string | undefined, reviewing: boolean): NewKey | undefined {
  // Search and Help (issue #253) belong to no group of the menu.
  if (!current || current === 'find' || current === 'help') return undefined;
  if (current === 'review' || (reviewing && current === 'drafts')) return 'review';
  if (current === 'home' || current === 'my-work') return 'home';
  if (CONTENT_KEYS.includes(current)) return 'content';
  if (current === 'website') return 'website';
  if (current === 'media') return 'photos';
  if (current === 'designs') return 'designs';
  if (current === 'issues' || current === 'newsletters' || current === 'social') return 'newsletter';
  if (current === 'magazine') return 'magazine';
  if (current === 'calendar') return 'calendar';
  if (current === 'audience') return 'audience';
  return 'settings';
}
