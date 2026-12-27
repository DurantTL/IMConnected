// Features that can be turned on or off (issue #296). Pure: no database. Adding a feature is one entry in FEATURES: its
// words and what it hides (paths and permissions). Code that hides something of its own asks featureOn(key) (features.ts).
export interface FeatureEntry {
  key: string;
  group: string;
  label: string;
  hint: string;
  /** What goes when it is off, in words, for the settings screen. */
  hides: string;
  /** Public addresses that answer the ordinary 404. */
  site?: RegExp[];
  /** Dashboard addresses that answer 404. */
  admin?: RegExp[];
  /** Permission actions nobody has (permissions.can()). */
  actions?: string[];
  /** Off until an administrator turns it on, on every site (issue #259). Without this a missing choice means on. */
  startsOff?: boolean;
}

export const FEATURES = [
  { key: 'announcements', group: 'Stories and news', label: 'Announcements', hint: 'Short notices with a flyer.',
    hides: 'Announcements on the site and in feeds, their list, the “Announcement” choice and their choice on the public form.',
    admin: [/^\/admin\/announcements\/?$/] },
  { key: 'events', group: 'Stories and news', label: 'Events', hint: 'Items with a date and a place.',
    hides: 'Events on the site and in feeds, the home page spotlight, their list, the “Event” choice and their choice on the public form.',
    admin: [/^\/admin\/events\/?$/] },
  { key: 'videos', group: 'Stories and news', label: 'Videos', hint: 'Items that are mainly one video.', startsOff: true,
    hides: 'Video items on the site, in feeds, search and lists, and the “Video” choice.' },
  { key: 'podcasts', group: 'Stories and news', label: 'Podcasts and audio', hint: 'A sermon, interview or episode.', startsOff: true,
    hides: 'Audio items on the site, in feeds, search and lists, and the “Podcast or audio” choice.' },
  { key: 'galleries', group: 'Stories and news', label: 'Photo galleries', hint: 'A set of pictures with captions.', startsOff: true,
    hides: 'Photo gallery items on the site, in feeds, search and lists, and the “Photo gallery” choice.' },
  { key: 'livestreams', group: 'Stories and news', label: 'Live streams', hint: 'A start time and a watch link.', startsOff: true,
    hides: 'Live stream items on the site, in feeds, search, lists and the calendar, and the “Live stream” choice.' },
  { key: 'documents', group: 'Stories and news', label: 'Documents', hint: 'A PDF such as a bulletin, form or report.', startsOff: true,
    hides: 'Document items on the site, in feeds, search and lists, and the “Document” choice.' },
  { key: 'podcastfeed', group: 'Stories and news', label: 'Podcast feed', hint: 'A feed Apple Podcasts and Spotify can read, made from published audio items.', startsOff: true,
    hides: 'The feed address, its settings screen and the episode numbers in the editor.' },
  { key: 'form', group: 'Stories and news', label: 'Public submission form', hint: 'Readers can send in stories.',
    hides: 'The Submit page, every link to it and new submissions. What was already sent stays.',
    site: [/^\/submit(\/.*)?$/] },
  { key: 'listen', group: 'Stories and news', label: 'Listen to this story', hint: 'Reads stories aloud in the browser.',
    hides: 'The Listen button on stories and pages.' },
  { key: 'churches', group: 'Serving people', label: 'Churches and schools', hint: 'A page for each church, school or club.',
    hides: 'The directory and its pages, the links from stories, its screens and the choice in the story editor.',
    site: [/^\/churches(\/.*)?$/, /^\/api\/churches\/?$/], admin: [/^\/admin\/churches(\/.*)?$/], actions: ['church.manage', 'church.link'] },
  { key: 'topics', group: 'Stories and news', label: 'Topics and series', hint: 'Group stories by topic or in parts.',
    hides: 'Topic and series pages, the links on stories, their screens and the choices in the story editor.',
    site: [/^\/(topics|series)(\/.*)?$/], admin: [/^\/admin\/topics(\/.*)?$/], actions: ['topic.manage'] },
  { key: 'designs', group: 'For your team', label: 'Studio', hint: 'Free designs for a story: words, photos and shapes.', startsOff: true,
    hides: 'The Studio screen and the Designs link on a story. Saved designs stay.',
    admin: [/^\/admin\/designs(\/.*)?$/], actions: ['design.use', 'design.manage'] },
  { key: 'groups', group: 'Serving people', label: 'Conferences or groups', hint: 'Tags for organizations that share one site.', startsOff: true,
    hides: 'The list of groups, their pages, the choice in the story editor, their filters, the label on stories and the Communicator role’s reach. What was tagged stays.',
    admin: [/^\/admin\/groups\/?$/], actions: ['groups.manage'] },
  { key: 'languages', group: 'Serving people', label: 'Stories in more than one language', hint: 'Versions of a story in other languages.', startsOff: true,
    hides: 'The language choice and versions in the editor, the “Read this in” links, the language pages and the Languages screen. What was chosen stays, and a machine translation still waits to be checked.',
    admin: [/^\/admin\/languages\/?$/], actions: ['language.manage'] },
  { key: 'calendar', group: 'For your team', label: 'Editorial calendar', hint: 'What publishes, what is due and what is coming.',
    hides: 'The calendar screen, its menu item and “Coming up” on Home.',
    admin: [/^\/admin\/calendar\/?$/], actions: ['calendar.view'] },
  { key: 'visitors', group: 'For your team', label: 'Visitor numbers', hint: 'Daily totals of page views, without cookies or anything about a person.', startsOff: true,
    hides: 'The small counting script on public pages, the address it reports to and the Audience screens, campaign links and Google search words included. Numbers already kept stay, and links already printed still open their pages. Google search words kept here go within about a month; the Google sign-in stays until an administrator disconnects it.',
    site: [/^\/api\/count\/?$/], admin: [/^(\/api)?\/admin\/audience(\/.*)?$/], actions: ['audience.view', 'audience.manage', 'audience.links', 'searchconsole.view', 'searchconsole.connect'] },
  { key: 'familynotices', group: 'Serving people', label: 'Family notices', hint: 'Births, weddings, anniversaries, obituaries and more, sent in by families.', startsOff: true,
    hides: 'The page families send from, the family notice pages and their photos, the dashboard screens, the home page block and the list in the magazine text. What was sent stays.',
    site: [/^\/family-notices(\/.*)?$/], admin: [/^(\/api)?\/admin\/family-notices(\/.*)?$/, /^\/admin\/magazine\/notices$/], actions: ['family.manage', 'family.settings'] },
  { key: 'magazine', group: 'Magazine and newsletter', label: 'Monthly magazine', hint: 'Plan each issue by section.', startsOff: true,
    hides: 'The magazine screen and its sections, the choice of month and section on stories, the month filter and the deadlines on the calendar. What was planned stays.',
    admin: [/^(\/api)?\/admin\/magazine(\/.*)?$/], actions: ['magazine.view', 'magazine.manage'] },
  { key: 'newsletters', group: 'Magazine and newsletter', label: 'Email newsletter builder', hint: 'Build an email edition from live stories and copy it into an email service.', startsOff: true,
    hides: 'The Email newsletters screen and the Copy to newsletter links. Saved editions and their pictures stay.',
    admin: [/^(\/api)?\/admin\/newsletters(\/.*)?$/, /^\/admin\/newsletter-services(\/.*)?$/], actions: ['newsletter.edit', 'newsletter.draft', 'newsletter.connect'] },
  { key: 'social', group: 'Magazine and newsletter', label: 'Social posts', hint: 'Picture sets and words for social networks. Posted by hand, or straight to a connected Facebook Page and Instagram.', startsOff: true,
    hides: 'The Social screen, its menu item and the planned posts on the calendar. Saved posts stay.',
    admin: [/^(\/api)?\/admin\/social(\/.*)?$/], actions: ['social.edit', 'social.post', 'social.connect'] },
  { key: 'newsletter', group: 'Magazine and newsletter', label: 'Newsletter issues', hint: 'Past issues readers can browse, and the signup link.',
    hides: 'Issue pages and covers, “Originally published in” on stories, the newsletter signup link, the archive row on the home page and the issue screens and fields.',
    site: [/^\/issues(\/.*)?$/, /^\/media\/issues\//], admin: [/^\/admin\/issues\/?$/], actions: ['issue.manage'] },
] as const satisfies readonly FeatureEntry[];

export type FeatureKey = (typeof FEATURES)[number]['key'];
export const FEATURE_KEYS: readonly FeatureKey[] = FEATURES.map((f) => f.key);

/** The groups in the order the screen shows them. */
export const FEATURE_GROUPS = ['Stories and news', 'Magazine and newsletter', 'Serving people', 'For your team'] as const;

const isKey = (v: unknown): v is FeatureKey => typeof v === 'string' && (FEATURE_KEYS as readonly string[]).includes(v);

/** The features that are off until somebody turns them on. */
export const STARTS_OFF: readonly FeatureKey[] = (FEATURES as readonly FeatureEntry[]).filter((f) => f.startsOff).map((f) => f.key as FeatureKey);

/**
 * The features turned off in a stored row. A row lists what was turned off (`off`) and, of the features that start off,
 * what was turned on (`on`). Lenient: with nothing saved or nothing readable, only those that start off are off.
 */
export function readFeaturesRow(config: string | null | undefined): FeatureKey[] {
  let off: unknown, on: unknown;
  try {
    ({ off, on } = JSON.parse(config || '{}') as { off?: unknown; on?: unknown });
  } catch {
    return [...STARTS_OFF];
  }
  const has = (list: unknown, k: FeatureKey) => Array.isArray(list) && list.some((v) => v === k && isKey(v));
  return FEATURE_KEYS.filter((k) => has(off, k) || (STARTS_OFF.includes(k) && !has(on, k)));
}

/** The addresses (public or dashboard) that are not there while these features are off. */
export function pathIsOff(pathname: string, off: readonly FeatureKey[], side: 'site' | 'admin'): boolean {
  if (!off.length) return false;
  const list: readonly FeatureEntry[] = FEATURES;
  if (list.some((f) => off.includes(f.key as FeatureKey) && (f[side] ?? []).some((re) => re.test(pathname)))) return true;
  // The one page two features share: gone only when it would have nothing to show.
  return side === 'site' && /^\/announcements\/?$/.test(pathname) && off.includes('announcements') && off.includes('events');
}
