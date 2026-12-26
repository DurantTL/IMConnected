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
}

export const FEATURES = [
  { key: 'announcements', group: 'Stories and news', label: 'Announcements', hint: 'Short notices with a flyer.',
    hides: 'Announcements on the site and in feeds, their list, the “Announcement” choice and their choice on the public form.',
    admin: [/^\/admin\/announcements\/?$/] },
  { key: 'events', group: 'Stories and news', label: 'Events', hint: 'Items with a date and a place.',
    hides: 'Events on the site and in feeds, the home page spotlight, their list, the “Event” choice and their choice on the public form.',
    admin: [/^\/admin\/events\/?$/] },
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
  { key: 'calendar', group: 'For your team', label: 'Editorial calendar', hint: 'What publishes, what is due and what is coming.',
    hides: 'The calendar screen, its menu item and “Coming up” on Home.',
    admin: [/^\/admin\/calendar\/?$/], actions: ['calendar.view'] },
  { key: 'newsletter', group: 'Magazine and newsletter', label: 'Newsletter issues', hint: 'Past issues readers can browse, and the signup link.',
    hides: 'Issue pages and covers, “Originally published in” on stories, the newsletter signup link, the archive row on the home page and the issue screens and fields.',
    site: [/^\/issues(\/.*)?$/, /^\/media\/issues\//], admin: [/^\/admin\/issues\/?$/], actions: ['issue.manage'] },
] as const satisfies readonly FeatureEntry[];

export type FeatureKey = (typeof FEATURES)[number]['key'];
export const FEATURE_KEYS: readonly FeatureKey[] = FEATURES.map((f) => f.key);

/** The groups in the order the screen shows them. */
export const FEATURE_GROUPS = ['Stories and news', 'Magazine and newsletter', 'Serving people', 'For your team'] as const;

const isKey = (v: unknown): v is FeatureKey => typeof v === 'string' && (FEATURE_KEYS as readonly string[]).includes(v);

/** The features turned off in a stored row. Lenient: anything unreadable or unknown is "on". */
export function readFeaturesRow(config: string | null | undefined): FeatureKey[] {
  try {
    const off = (JSON.parse(config || '{}') as { off?: unknown }).off;
    return Array.isArray(off) ? FEATURE_KEYS.filter((k) => off.some((v) => v === k && isKey(v))) : [];
  } catch {
    return [];
  }
}

/** The addresses (public or dashboard) that are not there while these features are off. */
export function pathIsOff(pathname: string, off: readonly FeatureKey[], side: 'site' | 'admin'): boolean {
  if (!off.length) return false;
  const list: readonly FeatureEntry[] = FEATURES;
  if (list.some((f) => off.includes(f.key as FeatureKey) && (f[side] ?? []).some((re) => re.test(pathname)))) return true;
  // The one page two features share: gone only when it would have nothing to show.
  return side === 'site' && /^\/announcements\/?$/.test(pathname) && off.includes('announcements') && off.includes('events');
}
