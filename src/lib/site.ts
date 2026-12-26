// Central site settings. Edit names, sections and links here.

/**
 * The DEFAULT organization details (issue #255). An administrator can change them at /admin/organization, so nothing may
 * read these directly: ask `src/lib/organization.ts` for the current ones (scripts/test-organization.mjs fails on a new
 * file that reads them, or that names the time zone itself).
 */
export const SITE = {
  name: 'IMConnected',
  tagline: 'Stories of faith in action across Iowa and Missouri',
  publisher: 'Iowa-Missouri Conference of Seventh-day Adventists',
  publisherUrl: 'https://imsda.org',
  contactEmail: 'communication@imsda.org',
  description:
    'News, features and stories from the churches, schools and ministries of the Iowa-Missouri Conference of Seventh-day Adventists.',
  /** Days, "today", schedules and shown times follow this zone. Stored moments never change. */
  timeZone: 'America/Chicago',
  /** What one place, and several, are called in labels. */
  placeOne: 'Church',
  placeMany: 'Churches',
  /** Where the organization's readers are, for the site's own sentences. May be saved empty (issue #301). */
  areaServed: 'Iowa and Missouri',
  /** What the site's own sentences call the organization: "union", "school" (issue #301). */
  orgWord: 'conference',
};

/** The four sections the site is built with. Their keys never change and they cannot be retired. */
export type BuiltInSectionKey = 'news' | 'features' | 'youth' | 'kids';
/** Any section: administrators add more (issue #188), so a key from outside is just text. */
export type SectionKey = string;

export interface Area {
  key: string;
  label: string;
  /** Not offered for new stories (issue #187). Stories that have it keep it and its pages. */
  hidden?: boolean;
}

export interface Section {
  key: SectionKey;
  label: string;
  /** Short label used in the nav and on cards */
  short: string;
  blurb: string;
  /** Sub-areas (shown as filter chips and their own pages) */
  areas?: Area[];
  /** Can the public submit to this section? */
  submittable: boolean;
  /** Added by an administrator (issue #188). Absent for the four the site is built with. */
  added?: boolean;
  /** Added sections only: every story in it has a category. For the built-in ones this follows the defaults. */
  areaRequired?: boolean;
}

/**
 * The DEFAULT definitions (issue #187). An administrator can change the wording, order and categories at /admin/sections,
 * so nothing may read these directly: ask `src/lib/sections.ts` for the current ones (scripts/test-sections.mjs fails on
 * a new file that reads them). Section keys never change.
 */
export const DEFAULT_SECTIONS: readonly Section[] = [
  {
    key: 'news',
    label: 'News',
    short: 'News',
    blurb: 'What’s happening in our conference, churches, schools and camp.',
    areas: [
      { key: 'conference', label: 'Conference' },
      { key: 'churches', label: 'Churches' },
      { key: 'schools', label: 'Schools' },
      { key: 'camp', label: 'Camp' },
    ],
    submittable: true,
  },
  {
    key: 'features',
    label: 'Features',
    short: 'Features',
    blurb: 'Longer stories, testimonies and regular voices from across the conference.',
    submittable: true,
  },
  {
    key: 'youth',
    label: 'Youth & Pathfinders',
    short: 'Youth',
    blurb: 'Youth ministry, Pathfinders and Adventurers in action.',
    areas: [
      { key: 'youth', label: 'Youth' },
      { key: 'pathfinders', label: 'Pathfinders' },
      { key: 'adventurers', label: 'Adventurers' },
    ],
    submittable: true,
  },
  {
    key: 'kids',
    label: 'Kids',
    short: 'Kids',
    blurb: 'Stories, activities and Bible lessons for younger readers.',
    submittable: true,
  },
];

/** Issue #136: the Columns section was merged into Features. Older clients, saved forms and archive files that still say "columns" are read as "features". */
export const LEGACY_SECTION_KEYS: Record<string, SectionKey> = { columns: 'features' };
/** The fixed aliases only. A client's or a story's key goes through currentSectionKey() in sections.ts, which also knows retired ones. */
export function canonicalSectionKey<T>(value: T): T | SectionKey {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(LEGACY_SECTION_KEYS, value) ? LEGACY_SECTION_KEYS[value] : value;
}

/** The same path under the section's new key (/columns/page/2/ -> /features/page/2/), or null when the first segment is not a retired section. */
export function legacySectionPath(pathname: string): string | null {
  const m = /^\/([^/]+)(\/.*)?$/.exec(pathname);
  return m && Object.prototype.hasOwnProperty.call(LEGACY_SECTION_KEYS, m[1]) ? `/${LEGACY_SECTION_KEYS[m[1]]}${m[2] ?? '/'}` : null;
}

/** The section keys, fixed in code. This is the default order; the order shown comes from `sections()`. */
export const SECTION_KEYS = DEFAULT_SECTIONS.map((s) => s.key) as [BuiltInSectionKey, ...BuiltInSectionKey[]];

export const belongsToSection = (story: { section: string; additionalSections?: string[] }, section: string) =>
  story.section === section || !!story.additionalSections?.includes(section);

/**
 * The added sections of a draft row (issue #188): its own list, or, when it was made by a release that does not have the
 * column, its story's. `draft` is the table's name or alias, from fixed SQL only.
 */
export const draftExtraSql = (draft: string) => `COALESCE(${draft}.extra_sections, (SELECT linked.extra_sections FROM stories linked WHERE linked.slug = ${draft}.slug), '[]')`;

/** Aliases come only from fixed SQL in this repository; the two values (the same key twice) are always bound parameters. */
export const sectionMembershipSql = (prefix = '', extra = `${prefix}extra_sections`) =>
  `(${prefix}section = ? OR ? IN (SELECT value FROM json_each(${prefix}additional_sections) UNION ALL SELECT value FROM json_each(${extra})))`;

export function formatDate(d: Date): string {
  return d.toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

// Issue #96: /<section>/page/<n>/ is a list page, so no area may be called "page" (it could never be reached).
if (DEFAULT_SECTIONS.some((s) => s.areas?.some((a) => a.key === 'page'))) throw new Error('An area may not be called "page": it is reserved for paging.');
