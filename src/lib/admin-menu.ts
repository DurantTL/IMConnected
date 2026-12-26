// The dashboard's menu (issues #138, #244, #245): one function, used by the menu itself (layouts/Admin.astro) and by the
// Roles screen's "What their menu shows", so the two can never say different things. It asks permissions.ts; it decides
// nothing of its own.
import { can, type Actor } from './permissions';

export interface MenuItem { key: string; href: string; label: string }
export interface MenuGroup { label: string; items: MenuItem[] }

export function adminMenu(actor: Actor | null | undefined): MenuGroup[] {
  const when = (allowed: boolean, key: string, href: string, label: string): MenuItem[] => (allowed ? [{ key, href, label }] : []);
  const may = (action: string) => can(actor, action);
  return [
    { label: 'Stories', items: [
      { key: 'my-work', href: '/admin/my-work', label: 'My work' },
      ...when(may('calendar.view'), 'calendar', '/admin/calendar', 'Calendar'),
      { key: 'drafts', href: '/admin', label: 'Stories' },
      { key: 'announcements', href: '/admin/announcements', label: 'Announcements' },
      { key: 'events', href: '/admin/events', label: 'Events' },
      ...when(may('story.list'), 'published', '/admin/published', 'Published'),
      ...when(may('author.manage'), 'authors', '/admin/authors', 'Authors'),
      ...when(may('church.manage'), 'churches', '/admin/churches', 'Churches & schools'),
      ...when(may('topic.manage'), 'topics', '/admin/topics', 'Topics & series'),
      ...when(may('media.use'), 'media', '/admin/media', 'Photo library'),
    ] },
    { label: 'Newsletter', items: when(may('issue.manage'), 'issues', '/admin/issues', 'Newsletter issues') },
    { label: 'Site', items: [
      ...when(may('page.manage'), 'pages', '/admin/pages', 'Pages'),
      ...when(may('navigation.manage'), 'navigation', '/admin/navigation', 'Website menu'),
      ...when(may('sections.manage'), 'sections', '/admin/sections', 'Sections'),
      ...when(may('homepage.manage'), 'homepage', '/admin/homepage', 'Home page layout'),
      ...when(may('backups.manage'), 'backups', '/admin/backups', 'Backups'),
      ...when(may('chrome.manage'), 'header-footer', '/admin/header-footer', 'Header and footer'),
      ...when(may('appearance.manage'), 'appearance', '/admin/appearance', 'Appearance'),
      ...when(may('security.manage'), 'security', '/admin/security', 'Sign-in and security'),
      ...when(may('services.manage'), 'services', '/admin/services', 'Connections'),
      ...when(may('notices.manage'), 'notices', '/admin/notices', 'Email notices'),
      ...when(may('editors.view') || may('people.manage'), 'editors', '/admin/editors', 'People'),
      ...when(may('roles.manage'), 'roles', '/admin/roles', 'Roles'),
      ...when(may('activity.view'), 'audit', '/admin/audit', 'Audit log'),
      { key: 'account', href: '/admin/account', label: 'My account' },
    ] },
  ].filter((g) => g.items.length);
}
