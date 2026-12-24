// Pure rules for church and school entries (issue #185): the types, the states and the website. No database imports, so the
// server, the pages and the tests share them.
import { navigationHref } from './site-navigation';

/** The kinds the site itself names ("church, school or club" on the submit form and its guides). */
export const CHURCH_TYPES = { church: 'Church', school: 'School', club: 'Club' } as const;
export type ChurchType = keyof typeof CHURCH_TYPES;
export const isChurchType = (v: string): v is ChurchType => Object.hasOwn(CHURCH_TYPES, v);

/**
 * All US states: the conference is Iowa and Missouri, which are listed first, but an entry just over a border (or a school a
 * neighbouring conference shares) must be possible without breaking the list.
 */
export const HOME_STATES = ['IA', 'MO'] as const;
export const STATES: Record<string, string> = {
  IA: 'Iowa', MO: 'Missouri',
  AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware', DC: 'District of Columbia',
  FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland',
  MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey',
  NM: 'New Mexico', NY: 'New York', NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon', PA: 'Pennsylvania', RI: 'Rhode Island',
  SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VT: 'Vermont', VA: 'Virginia', WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming',
};
export const stateName = (code: string): string => STATES[code] ?? '';

/** "Sample City, Iowa", "Iowa", "Sample City" or ''. */
export const placeLine = (city: string, state: string): string => [city, stateName(state)].filter(Boolean).join(', ');

/** The longest address kept, counted as it is stored: an accented or other special character becomes several. */
export const WEBSITE_MAX = 300;
const WEBSITE_HELP = 'Use the full web address of the church or school, starting with https://, for example https://example.org/.';
const WEBSITE_LONG = `That web address is too long (accented and other special characters count as several). Use a shorter one, up to ${WEBSITE_MAX} characters, such as the home page.`;

/**
 * An entry's website: '' or an absolute HTTPS address. On top of the menu-link checks (no spaces, quotes or backslashes, no
 * user name or password, not the dashboard) it refuses a port, an IP address, a name without a dot and any internationalised
 * name, which can be made to look like another site's. The length is that of the address as stored, so saving, showing and
 * saving again all decide alike. Throws with words for the editor.
 */
export function websiteHref(value: string): string {
  const v = value.trim();
  if (!v) return '';
  if (!/^https:\/\//i.test(v)) throw new Error(WEBSITE_HELP);
  if (v.length > 2048) throw new Error(WEBSITE_LONG);
  let u: URL;
  try { u = new URL(navigationHref(v.replace(/^https:\/\//i, 'https://'))); } catch { throw new Error(WEBSITE_HELP); }
  // The host as typed, before the browser's own normalisation, must be plain letters, digits, dots and hyphens.
  const typedHost = v.slice(8).split(/[/?#]/)[0];
  if (!/^[A-Za-z0-9.-]+$/.test(typedHost) || u.port || u.username || u.password) throw new Error(WEBSITE_HELP);
  const host = u.hostname;
  if (host !== typedHost.toLowerCase() || !/^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/.test(host) || /(^|\.)xn--/.test(host)) throw new Error(WEBSITE_HELP);
  if (u.href.length > WEBSITE_MAX) throw new Error(WEBSITE_LONG);
  return u.href;
}

/** What the page shows as the link text: the host name. '' when the stored value is not one we would accept now. */
export function websiteHost(href: string): string {
  try { return href ? new URL(websiteHref(href)).hostname : ''; } catch { return ''; }
}

/** Text as compared by the /churches/ search: no accents, lower case, single spaces. */
export const searchFold = (v: string): string => v.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();
