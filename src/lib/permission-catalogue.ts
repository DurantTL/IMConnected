// The catalogue of named permissions and the built-in roles (issue #244). Pure data, no imports: permissions.ts decides
// with it, migration 059 seeds the same built-in roles into the database (scripts/test-roles.mjs checks the two agree),
// and the Roles screen (#245) shows it. An unknown permission or scope is never granted.

/**
 * How far a story or draft right reaches. 'sections' means the person's own sections (user_sections), 'group' the items of
 * the person's own conferences or groups (user_groups, issue #267).
 */
export const SCOPES = ['all', 'sections', 'own', 'group'] as const;
export type Scope = (typeof SCOPES)[number];

export const PERMISSION_GROUPS = ['Stories', 'Content', 'Newsletter and social', 'Audience', 'Site', 'People', 'Private and sensitive'] as const;
export type PermissionGroup = (typeof PERMISSION_GROUPS)[number];

export interface Permission {
  key: string;
  group: PermissionGroup;
  label: string;
  hint?: string;
  /** Takes a scope; without it the permission is on ('all') or off. */
  scoped?: boolean;
  /** The scopes a scoped permission offers, when not all of them. */
  scopes?: readonly Scope[];
  /**
   * Every role has it and it can't be removed: writing your own drafts, so everyone who signs in has a home that works.
   * The calendar and the photo library can be taken away; an older image shows them again (docs/STORAGE.md).
   */
  floor?: boolean;
  /** Administrators only: no other role or person can be given it, and a stored grant is ignored. */
  adminOnly?: boolean;
}

export const PERMISSIONS: readonly Permission[] = [
  { key: 'stories.write', group: 'Stories', label: 'Write their own drafts', hint: 'They can edit their work until it is sent for review', floor: true },
  { key: 'stories.edit', group: 'Stories', label: 'Edit other people’s drafts', scoped: true },
  { key: 'stories.publish', group: 'Stories', label: 'Publish, schedule and take down', hint: 'Also review, approve and assign', scoped: true },
  { key: 'stories.reject', group: 'Stories', label: 'Reject drafts', scoped: true },
  { key: 'stories.feature', group: 'Stories', label: 'Choose featured stories', hint: 'The big story at the top of the site', scoped: true },
  { key: 'correction.remove', group: 'Stories', label: 'Remove a published correction' },
  { key: 'notes.moderate', group: 'Stories', label: 'Delete anyone’s internal notes' },
  { key: 'calendar.view', group: 'Content', label: 'Calendar' },
  { key: 'media.use', group: 'Content', label: 'Photo library', hint: 'Look at, choose and upload photos' },
  { key: 'media.manage', group: 'Content', label: 'Manage the photo library', hint: 'Edit details and delete' },
  { key: 'author.manage', group: 'Content', label: 'Manage authors' },
  { key: 'author.link', group: 'Content', label: 'Link existing stories to authors' },
  { key: 'church.manage', group: 'Content', label: 'Manage churches and schools' },
  { key: 'church.link', group: 'Content', label: 'Link existing stories to churches' },
  { key: 'topic.manage', group: 'Content', label: 'Manage topics and series' },
  { key: 'translation.check', group: 'Content', label: 'Check machine translations', hint: 'Say that a translation made by a machine has been read, so it can be published' },
  { key: 'stories.issue', group: 'Newsletter and social', label: 'Put stories in a newsletter issue', scoped: true },
  { key: 'issue.manage', group: 'Newsletter and social', label: 'Newsletter issues' },
  { key: 'newsletter.edit', group: 'Newsletter and social', label: 'Make email newsletters', hint: 'Build editions from live stories. Nothing is sent from here', scoped: true, scopes: ['all', 'group'] },
  { key: 'newsletter.draft', group: 'Newsletter and social', label: 'Make drafts in a newsletter service', hint: 'Sends an edition to the connected service as a draft. Sending it is done there, by a person', scoped: true, scopes: ['all', 'group'] },
  { key: 'social.edit', group: 'Newsletter and social', label: 'Make social posts', hint: 'Picture sets and words from live stories', scoped: true, scopes: ['all', 'group'] },
  { key: 'social.post', group: 'Newsletter and social', label: 'Post to social accounts', hint: 'Put a post on the connected Facebook Page and Instagram, now or at a set time. Needs “Make social posts” too', scoped: true, scopes: ['all', 'group'] },
  { key: 'design.use', group: 'Content', label: 'Use Studio', hint: 'Make designs for a story they may edit, and save layouts as templates' },
  { key: 'design.manage', group: 'Content', label: 'Manage design templates', hint: 'Rename and delete the saved templates' },
  { key: 'family.manage', group: 'Content', label: 'Family notices', hint: 'Read, approve and take down notices sent by families. Who sent one is shown only to those who may also see contact details' },
  { key: 'family.settings', group: 'Site', label: 'Family notice settings', hint: 'Which notices families can send, the youngest age and fewest years, and search engines', adminOnly: true },
  { key: 'magazine.view', group: 'Newsletter and social', label: 'See the magazine', hint: 'What is in each month’s issue. Anyone who edits other people’s stories sees it already' },
  { key: 'magazine.manage', group: 'Newsletter and social', label: 'Plan the magazine', hint: 'Themes, deadlines, sections and order' },
  { key: 'page.manage', group: 'Site', label: 'Pages such as About' },
  { key: 'audience.view', group: 'Audience', label: 'Visitor numbers', hint: 'Page views of the public site. With sections or groups: the stories of those only', scoped: true, scopes: ['all', 'sections', 'group'] },
  { key: 'audience.links', group: 'Audience', label: 'Campaign links', hint: 'Named links and QR codes, and what each brought. Needs “Visitor numbers”. With sections or groups: links to their stories only', scoped: true, scopes: ['all', 'sections', 'group'] },
  { key: 'audience.manage', group: 'Audience', label: 'Visitor numbers settings', hint: 'How long the numbers are kept, and deleting them', adminOnly: true },
  { key: 'searchconsole.view', group: 'Audience', label: 'Google search words', hint: 'The words people searched on Google, from Search Console, for the whole site. Needs “Visitor numbers” for everything' },
  { key: 'searchconsole.connect', group: 'Private and sensitive', label: 'Connect Google Search Console', hint: 'The Google app’s details, the sign-in and which website property is read', adminOnly: true },
  { key: 'navigation.manage', group: 'Site', label: 'Website menu' },
  { key: 'sections.manage', group: 'Site', label: 'Sections and categories' },
  { key: 'groups.manage', group: 'Site', label: 'Conferences and groups', hint: 'The list of groups that share this site, and what one is called' },
  { key: 'language.manage', group: 'Site', label: 'Languages', hint: 'The site’s main language and the others stories may be written in' },
  { key: 'homepage.manage', group: 'Site', label: 'Home page layout' },
  { key: 'chrome.manage', group: 'Site', label: 'Header and footer' },
  { key: 'appearance.manage', group: 'Site', label: 'Appearance' },
  { key: 'backups.manage', group: 'Site', label: 'Backups' },
  { key: 'redirects.manage', group: 'Site', label: 'Old links', hint: 'Send old addresses to the right page, and see which addresses people could not find' },
  { key: 'sitecheck.view', group: 'Site', label: 'Site check', hint: 'A list of things to fix on the live site. Each person sees only what they can fix' },
  { key: 'storage.view', group: 'Site', label: 'Media storage', hint: 'How much room photos, audio and video take', adminOnly: true },
  { key: 'guide.manage', group: 'Site', label: 'Style guide', hint: 'Turns the style guide on, writes it and its preferred wording, and may give it a public link. Everyone who signs in can read it while it is on', adminOnly: true },
  { key: 'podcast.manage', group: 'Site', label: 'Podcast feed', hint: 'The show’s title, picture and public contact address in the podcast feed', adminOnly: true },
  { key: 'organization.manage', group: 'Site', label: 'Organization details', hint: 'The site’s name, publisher, contact email and time zone. The contact email receives replies to the site’s messages', adminOnly: true },
  { key: 'features.manage', group: 'Site', label: 'Features', hint: 'Which parts of the site are on: announcements, events, the public form and so on', adminOnly: true },
  { key: 'search.manage', group: 'Site', label: 'Reader search', hint: 'How readers’ searches work, and the list of searches that found nothing' },
  { key: 'google.manage', group: 'Site', label: 'Google and sharing', hint: 'Which AI crawlers may read the public site, and the sitemaps' },
  { key: 'publishing.manage', group: 'Site', label: 'Publishing rules', hint: 'What has to happen before readers see a story, such as a second person approving it', adminOnly: true },
  { key: 'editors.view', group: 'People', label: 'See who edits' },
  { key: 'people.manage', group: 'People', label: 'Invite people and change roles' },
  { key: 'roles.manage', group: 'People', label: 'Roles' },
  { key: 'contact.view', group: 'Private and sensitive', label: 'See submitters’ contact details', hint: 'Email, phone and notes from the public form and the AI agent', scoped: true },
  { key: 'security.manage', group: 'Private and sensitive', label: 'Sign-in and security', hint: 'How people sign in, how long they stay signed in and who may be invited. It decides who can get in', adminOnly: true },
  { key: 'newsletter.connect', group: 'Private and sensitive', label: 'Connect newsletter services', hint: 'Their keys, and which audience and sender editions are drafted with', adminOnly: true },
  { key: 'social.connect', group: 'Private and sensitive', label: 'Connect social accounts', hint: 'The Meta app’s keys, and which Facebook Page and Instagram account posts go to', adminOnly: true },
  { key: 'services.manage', group: 'Private and sensitive', label: 'Connections', hint: 'Keys for email and other services. Whoever sets the email service can read every message the site sends, sign-in invitations included', adminOnly: true },
  { key: 'notices.manage', group: 'Site', label: 'Email notices', hint: 'Which emails are sent, to which roles, and their wording, invitations included', adminOnly: true },
  { key: 'activity.view', group: 'Private and sensitive', label: 'Activity log' },
];

const BY_KEY = new Map(PERMISSIONS.map((p) => [p.key, p]));
export const permission = (key: unknown): Permission | undefined => (typeof key === 'string' ? BY_KEY.get(key) : undefined);
export const FLOOR: readonly string[] = PERMISSIONS.filter((p) => p.floor).map((p) => p.key);
/** May this permission be held at this scope? A permission without a scope is only ever 'all'. */
export const validScope = (key: string, scope: unknown): scope is Scope => {
  const p = permission(key);
  return !!p && (p.scoped ? ((p.scopes ?? SCOPES) as readonly unknown[]).includes(scope) : scope === 'all');
};

/** May anyone but an administrator hold it? */
export const grantable = (key: string): boolean => !!permission(key) && !permission(key)!.adminOnly;

export type Grant = readonly [permission: string, scope: string];

export const BUILTIN_ROLE_IDS = ['admin', 'editor', 'section', 'contributor', 'communicator'] as const;
export type BuiltinRoleId = (typeof BUILTIN_ROLE_IDS)[number];

const at = (scope: Scope, ...keys: string[]): Grant[] => keys.map((k) => [k, permission(k)?.scoped ? scope : 'all'] as const);
const CONTRIBUTOR: Grant[] = at('all', ...FLOOR, 'calendar.view', 'media.use', 'design.use');
const STORY_RIGHTS = ['stories.edit', 'stories.publish', 'stories.reject', 'stories.issue', 'contact.view'];

/** The built-in roles: the four fixed levels of before (migration 059 seeds the same rows) and the Communicator (077). */
export const BUILTIN_ROLES: Readonly<Record<BuiltinRoleId, { name: string; grants: readonly Grant[] }>> = {
  admin: { name: 'Administrator', grants: at('all', ...PERMISSIONS.map((p) => p.key)) },
  editor: { name: 'Editor', grants: [...CONTRIBUTOR, ...at('all', ...STORY_RIGHTS, 'stories.feature', 'media.manage', 'author.manage', 'church.manage', 'topic.manage', 'page.manage', 'design.manage', 'editors.view', 'translation.check', 'magazine.view', 'magazine.manage', 'sitecheck.view', 'family.manage', 'newsletter.edit', 'audience.view', 'newsletter.draft', 'social.edit', 'social.post', 'audience.links', 'searchconsole.view')] },
  section: { name: 'Section editor', grants: [...CONTRIBUTOR, ...at('sections', ...STORY_RIGHTS, 'audience.view', 'audience.links')] },
  contributor: { name: 'Contributor', grants: CONTRIBUTOR },
  communicator: { name: 'Conference communicator', grants: [...CONTRIBUTOR, ...at('group', ...STORY_RIGHTS, 'newsletter.edit', 'audience.view', 'newsletter.draft', 'audience.links', 'social.edit')] },
};

const all = (...keys: string[]): Grant[] => keys.map((k) => [k, 'all'] as const);
const bySections = (...keys: string[]): Grant[] => keys.map((k) => [k, 'sections'] as const);

/**
 * What an OLDER image grants for each stored users.access value. Written out, not derived: it describes releases that
 * already exist, so a permission added later never belongs here.
 */
export const OLDER_IMAGE_GRANTS: Readonly<Record<'full' | 'section', readonly Grant[]>> = {
  full: all('stories.write', 'calendar.view', 'media.use', 'stories.edit', 'stories.publish', 'stories.reject', 'stories.issue', 'contact.view', 'stories.feature', 'media.manage', 'author.manage', 'church.manage', 'topic.manage', 'page.manage', 'editors.view'),
  section: [...all('stories.write', 'calendar.view', 'media.use'), ...bySections('stories.edit', 'stories.publish', 'stories.reject', 'stories.issue', 'contact.view')],
};

/** The value to store in users.access for someone holding these: the highest level an older image may read them as. */
export function olderAccessFor(grants: readonly Grant[]): 'full' | 'section' | 'contributor' {
  const held = new Set(grants.map(([k, s]) => `${k} ${s}`));
  const covers = (need: readonly Grant[]) => need.every(([k, s]) => held.has(`${k} all`) || held.has(`${k} ${s}`));
  return covers(OLDER_IMAGE_GRANTS.full) ? 'full' : covers(OLDER_IMAGE_GRANTS.section) ? 'section' : 'contributor';
}
