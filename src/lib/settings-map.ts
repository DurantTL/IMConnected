// Settings of the new dashboard (issue #254): the eight groups, the screens in each and the single settings the search
// finds. It decides no access: every function takes the items newMenu() already allowed, so a screen nobody may open is
// never named. A later issue that adds a settings screen adds it to adminMenu(), to one group here, to SCREENS, and its
// settings to SETTINGS. scripts/test-settings-groups.mjs fails on a menu screen in no group, a grouped screen without
// words and a dead address or #id; it can't know about a setting left out of SETTINGS. No imports of values, so tests can load it.
import type { MenuItem } from './admin-menu';
import type { Action } from './permissions';

export interface SettingsGroup { id: string; label: string; keys: string[]; personal?: boolean }

/** `keys` are adminMenu()'s. A group with nothing the person may open is left out, so an empty one is simply not there yet. */
export const SETTINGS_GROUPS: SettingsGroup[] = [
  { id: 'organization', label: 'Your organization', keys: ['organization', 'sections', 'groups', 'languages', 'navigation'] },
  { id: 'brand', label: 'Brand and style guide', keys: ['appearance', 'header-footer', 'style-guide'] },
  { id: 'people', label: 'People and roles', keys: ['editors', 'roles', 'notices', 'security'] },
  { id: 'publishing', label: 'Publishing', keys: ['publishing-rules', 'homepage', 'podcast'] },
  { id: 'features', label: 'Features', keys: ['features', 'magazine-sections', 'family-settings'] },
  { id: 'search', label: 'Google and search', keys: ['google', 'search', 'redirects'] },
  { id: 'connections', label: 'Connections', keys: ['services', 'newsletter-services', 'social-connect', 'search-console'] },
  { id: 'upkeep', label: 'Backups and upkeep', keys: ['backups', 'storage', 'audience-settings', 'site-check', 'audit'] },
  // A person's own things, apart from the organization's.
  { id: 'you', label: 'Just for you', keys: ['account', 'profile'], personal: true },
];

/** Each screen: what it is for, and the everyday words people might search for. */
export const SCREENS: Record<string, { hint: string; words: string }> = {
  'publishing-rules': { hint: 'What has to happen before readers see a story', words: 'publish rules second person approve approval required summary description alt transcript confirm ask before two editors' },
  features: { hint: 'Which parts of the site are on', words: 'turn on off switch hide disable enable modules parts announcements events public submit form listen churches schools topics series calendar newsletter issues social posts' },
  'magazine-sections': { hint: 'The sections of the print magazine', words: 'monthly print magazine sections order cover story back page' },
  'family-settings': { hint: 'Which notices families can send, and the rules for them', words: 'family notices obituary obituaries wedding anniversary birthday birth new member minimum search engines' },
  google: { hint: 'AI crawlers, sitemaps and Google Search Console', words: 'google sharing seo sitemap robots crawler ai training search console' },
  search: { hint: 'Typing mistakes, words that mean the same and searches that found nothing', words: 'reader search typo spelling synonyms first result pinned found nothing' },
  organization: { hint: 'Name, publisher, contact email and time zone', words: 'organisation site name conference church school title rename about' },
  groups: { hint: 'Who shares this site, and what you call them', words: 'conference conferences group groups region campus union edition team' },
  languages: { hint: 'Which languages stories are written in', words: 'language languages translate translation spanish french bilingual main' },
  sections: { hint: 'Names, order and categories', words: 'rename reorder retire remove hide category categories areas topics of the site' },
  navigation: { hint: 'The links at the top of the website', words: 'navigation links header nav' },
  appearance: { hint: 'Colors, fonts, styles and movement of the public site', words: 'colour colours theme look style brand font design motion animation' },
  'header-footer': { hint: 'The wording at the top and bottom of every page', words: 'footer header masthead banner wording' },
  homepage: { hint: 'What the front page shows', words: 'homepage home front page blocks order hide layout parts quote gallery links countdown giving people' },
  editors: { hint: 'Who can sign in, and what they can do', words: 'users accounts editors team disable remove delete reset two step factor 2fa pause' },
  roles: { hint: 'What each role may do', words: 'permissions rights access see the dashboard as view as' },
  notices: { hint: 'Which emails go out, to whom, and their wording', words: 'email notifications messages words template turn off on stop' },
  security: { hint: 'How people sign in', words: 'login signin sign in password passkey google microsoft safety two step factor 2fa mfa' },
  services: { hint: 'Keys for email and other services', words: 'api key secret resend amazon ses smtp microsoft gmail integration' },
  'newsletter-services': { hint: 'Make drafts in Mailchimp, Constant Contact, Brevo, Kit or Resend', words: 'newsletter mailchimp constant contact brevo kit convertkit resend broadcasts draft campaign audience list sender' },
  'social-connect': { hint: 'Post straight to a Facebook Page and Instagram', words: 'facebook instagram meta connect social accounts page app id secret disconnect' },
  'search-console': { hint: 'Read the words people search on Google', words: 'google search console connect words queries property client id secret sign in disconnect' },
  podcast: { hint: 'The feed for Apple Podcasts and Spotify', words: 'rss itunes spotify apple episodes show audio subscribe' },
  storage: { hint: 'How much room photos, audio and video take', words: 'media storage disk space full limit uploads files size' },
  'audience-settings': { hint: 'How long page view totals are kept, and deleting them', words: 'audience visitors visitor numbers views statistics analytics privacy retention months delete cookies' },
  redirects: { hint: 'Send old links to the right page', words: 'redirect redirects forward forwarding old address addresses url broken link 404 not found moved website import google search' },
  'site-check': { hint: 'Things that could trip up a reader, with a button to fix each one', words: 'problems broken links missing photo description author large photos old featured events health' },
  backups: { hint: 'Copies kept in case something is lost', words: 'backup restore google drive' },
  audit: { hint: 'What was done, and by whom', words: 'activity history log who changed' },
  'style-guide': { hint: 'How your organization looks and sounds', words: 'brand styleguide writing voice wording words names dates photos social logo colors lettering' },
  account: { hint: 'Sign-in, password and emails', words: 'me my account login signin' },
  profile: { hint: 'How your name shows on the site', words: 'me byline photo biography author name' },
};

/** `feature`: the single setting is part of one (features-rules.ts) and goes with it (issue #296). */
export interface Setting { screen: string; label: string; href: string; words: string; need?: Action; feature?: string }
const s = (screen: string, label: string, href: string, words: string, need?: Action, feature?: string): Setting => ({ screen, label, href, words, need, feature });

/** Single settings. `screen` ties each to that screen's permission; `need` when part of a screen needs more. */
export const SETTINGS: Setting[] = [
  s('google', 'AI crawlers', '/admin/google#google-ai', 'robots training chatgpt claude gemini block'),
  s('google', 'Sitemaps', '/admin/google#google-sitemaps', 'sitemap news list of pages'),
  s('google', 'Google Search Console', '/admin/google#google-console', 'submit sitemap verify site'),
  s('search', 'Forgive typing mistakes', '/admin/search#search-typo', 'typo spelling correct readers'),
  s('search', 'Words that mean the same', '/admin/search#search-words', 'synonyms same meaning'),
  s('search', 'Show a story first', '/admin/search#search-first', 'pin chosen first result word'),
  s('search', 'Searches that found nothing', '/admin/search#search-nothing', 'log missed no results privacy'),
  s('organization', 'Site name', '/admin/organization#org-name', 'title brand rename website'),
  s('organization', 'Tagline', '/admin/organization#org-tagline', 'slogan motto home page'),
  s('organization', 'Description', '/admin/organization#org-description', 'about search engines summary'),
  s('organization', 'Publisher', '/admin/organization#org-publisher', 'conference organisation organization footer'),
  s('organization', 'Publisher web address', '/admin/organization#org-publisherUrl', 'website link url'),
  s('organization', 'Contact email', '/admin/organization#org-contactEmail', 'address reply write to us'),
  s('organization', 'Time zone', '/admin/organization#org-timeZone', 'timezone clock central eastern schedule dates'),
  s('organization', 'What a place is called', '/admin/organization#org-placeOne', 'church churches school campus wording label'),
  s('groups', 'What you call one', '/admin/groups', 'conference region campus edition word rename'),
  s('languages', 'Main language of the site', '/admin/languages#lang-main', 'english spanish default translation'),
  s('organization', 'Area served', '/admin/organization#org-areaServed', 'region territory states where count line edition'),
  s('organization', 'What the organization is called', '/admin/organization#org-orgWord', 'conference union school magazine wording'),
  s('publishing-rules', 'A second person must approve', '/admin/publishing-rules#rule-secondPerson', 'two people review own work approval'),
  s('publishing-rules', 'Required before publishing', '/admin/publishing-rules#rule-summary', 'summary alt description photo transcript recording mandatory'),
  s('publishing-rules', 'Ask before publishing', '/admin/publishing-rules#rule-ask', 'confirm twice confirmation'),
  s('sections', 'Add a section', '/admin/sections/new', 'new section create'),
  s('navigation', 'Newsletter signup link', '/admin/navigation#newsletter-signup', 'subscribe sign up email list', undefined, 'newsletter'),
  s('appearance', 'Color theme', '/admin/appearance', 'colour colours palette wheat cedar brick accent'),
  s('appearance', 'Fonts', '/admin/appearance', 'headline text lettering typeface serif size capitals'),
  s('appearance', 'Style sets and page styles', '/admin/appearance', 'design card corners photo frame header divider spacing background buttons'),
  s('appearance', 'Motion', '/admin/appearance', 'animation movement still calm gentle lively cinematic moving photos'),
  s('appearance', 'Section accent colors', '/admin/appearance#accents-note', 'colour colours labels'),
  s('style-guide', 'Use a style guide', '/admin/style-guide#sg-on', 'turn on off brand', 'guide.manage'),
  s('style-guide', 'Public link to the style guide', '/admin/style-guide#sg-public', 'share anyone designers volunteers', 'guide.manage'),
  s('style-guide', 'Writing voice and rules', '/admin/style-guide#sg-voice', 'voice tone names titles dates numbers photos social logo ai', 'guide.manage'),
  s('style-guide', 'Preferred wording', '/admin/style-guide#sg-words', 'write this instead of words terms suggestions spelling', 'guide.manage'),
  s('header-footer', 'Footer wording and links', '/admin/header-footer', 'footer bottom of every page copyright get involved statement'),
  s('header-footer', 'Contact email on the site', '/admin/header-footer', 'footer contact address'),
  s('header-footer', 'Top line and masthead note beside the logo', '/admin/header-footer', 'logo header banner tagline'),
  s('homepage', 'Front page design', '/admin/homepage#design-help', 'homepage newspaper cover classic mosaic full screen print issue headline half top stories layout'),
  s('homepage', 'Home page parts', '/admin/homepage#design-help', 'homepage add quote verse quick links photo text gallery questions faq countdown donate giving button people interactive poll quiz slider magazine map before after timeline'),
  s('homepage', 'Event spotlight on the home page', '/admin/homepage#block-spotlight', 'homepage events show hide', undefined, 'events'),
  s('homepage', 'Featured story on the home page', '/admin/homepage#block-featured', 'homepage feature show hide'),
  s('editors', 'Invite someone', '/admin/editors#inv-name', 'add new person user editor invitation', 'people.manage'),
  s('roles', 'Make a new role', '/admin/roles#rl-new', 'custom role create permissions'),
  s('notices', 'Invitation and security emails', '/admin/notices#ntc-security', 'sign in invite backup warning'),
  s('notices', 'Emails to editors', '/admin/notices#ntc-editorial', 'review approved changes assigned submitted notification'),
  s('notices', 'Emails to people who sent stories', '/admin/notices#ntc-people', 'thank you confirm submitter'),
  s('security', 'Session length: how long a sign-in lasts', '/admin/security#sec-lifetimeDays', 'how long am i signed in stay signin session timeout expire again'),
  s('security', 'Sign out when not used', '/admin/security#sec-idleHours', 'session idle timeout inactive logout signout log'),
  s('security', 'Ask for the second step again', '/admin/security#sec-freshMinutes', 'two step factor 2fa mfa sensitive changes code'),
  s('security', 'Who may be invited', '/admin/security#sec-domains', 'allowed email domains'),
  s('security', 'Sign everyone out', '/admin/security', 'log out logout signout all sessions'),
  s('services', 'Reply-to address', '/admin/services/email#mail-settings', 'reply to replyto answers email'),
  s('services', 'Sender name and address', '/admin/services/email#mail-settings', 'from email sender'),
  s('services', 'Which email service sends', '/admin/services/email#mail-service', 'provider backup email resend smtp'),
  s('services', 'Most messages an hour', '/admin/services/email#mail-limit', 'email limit hourly rate'),
  s('services', 'Send a test email', '/admin/services/email#mail-test', 'try check email'),
  s('audience-settings', 'How long visitor numbers are kept', '/admin/audience/settings#au-keep', 'retention months remove old'),
  s('audience-settings', 'Delete all visitor numbers', '/admin/audience/settings#au-delete', 'erase clear remove statistics'),
  s('newsletter-services', 'Connect a newsletter service', '/admin/newsletter-services#nls-connect', 'mailchimp constant contact brevo kit resend api key'),
  s('newsletter-services', 'Newsletter audience and sender', '/admin/newsletter-services#nls-choose', 'list segment from address default group'),
  s('social-connect', 'Connect Facebook and Instagram', '/admin/social/connect#smc-app-h', 'meta app id secret login'),
  s('search-console', 'Connect Google Search Console', '/admin/audience/search/connect', 'search words sign in google app client id secret property disconnect'),
  s('redirects', 'Add a forward', '/admin/redirects#add', 'redirect old address new page'),
  s('redirects', 'Import forwards from a file', '/admin/redirects#import', 'csv upload wordpress old website redirect'),
  s('redirects', 'Missed addresses', '/admin/redirects#missed', 'not found 404 broken links people followed'),
  s('redirects', 'Try an address', '/admin/redirects#try', 'test check redirect'),
  s('backups', 'Whether backups are on', '/admin/backups#backup-state', 'last backup status'),
  s('account', 'Password', '/admin/account#password', 'my change set new reset'),
  s('account', 'Dark mode', '/admin/account#appearance', 'light dark theme night appearance device screen'),
  s('account', 'Recovery codes', '/admin/account#rc', 'lost phone authenticator two step factor 2fa mfa'),
  s('account', 'Passkeys', '/admin/account#pk', 'fingerprint face security key'),
  s('account', 'Your devices', '/admin/account#sess', 'sessions signed in sign out signout logout log'),
  s('account', 'My email notifications', '/admin/account#nt', 'emails daily summary only my sections turn off on stop'),
  s('account', 'Quiet hours', '/admin/account#quiet_start', 'do not disturb night email pause'),
];

export interface ShownGroup { id: string; label: string; personal: boolean; items: MenuItem[] }

/** The groups holding something in `allowed` (newMenu()'s settings items), in order. */
export function settingsGroups(allowed: MenuItem[]): ShownGroup[] {
  const by = new Map(allowed.map((i) => [i.key, i]));
  return SETTINGS_GROUPS.map((g) => ({ id: g.id, label: g.label, personal: !!g.personal, items: g.keys.flatMap((k) => (by.has(k) ? [by.get(k)!] : [])) })).filter((g) => g.items.length);
}

export interface Found { label: string; href: string; where: string }
export const SEARCH_MAX = 100;
const SKIP = new Set(['a', 'an', 'the', 'of', 'to', 'for', 'my']);
const words = (v: string): string[] => v.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/\be-mail/g, 'email').match(/[\p{L}\p{N}]+/gu) ?? [];

/**
 * The matching of every search here (settings, quick search, Help): every word typed must start a word of the entry's
 * name or of its everyday words. Returns null when nothing was asked; the rank is how many words are in the name itself.
 */
export function matcher(query: string): ((name: string, rest: string) => number | null) | null {
  const all = words(query.slice(0, SEARCH_MAX));
  const asked = (all.some((w) => !SKIP.has(w)) ? all.filter((w) => !SKIP.has(w)) : all).slice(0, 8);
  if (!asked.length) return null;
  const has = (hay: string[], w: string) => hay.some((h) => h.startsWith(w));
  return (name, rest) => {
    const n = words(name), r = words(rest);
    return asked.every((w) => has(n, w) || has(r, w)) ? asked.filter((w) => has(n, w)).length : null;
  };
}

/** Every word typed must start a word of the entry. Matches in the name itself come first. */
export function findSettings(query: string, allowed: MenuItem[], may: (action: Action) => boolean, off: readonly string[] = []): Found[] {
  const match = matcher(query);
  if (!match) return [];
  const out: (Found & { rank: number })[] = [];
  for (const g of settingsGroups(allowed)) {
    for (const item of g.items) {
      const screen = SCREENS[item.key];
      const entries = [
        { label: item.label, href: item.href, words: `${screen?.hint ?? ''} ${screen?.words ?? ''} ${g.label}`, where: g.label },
        ...SETTINGS.filter((e) => e.screen === item.key && (!e.need || may(e.need)) && !(e.feature && off.includes(e.feature))).map((e) => ({ label: e.label, href: e.href, words: e.words, where: g.label === item.label ? g.label : `${g.label}, ${item.label}` })),
      ];
      for (const e of entries) {
        const rank = match(e.label, e.words);
        if (rank !== null) out.push({ label: e.label, href: e.href, where: e.where, rank });
      }
    }
  }
  return out.sort((a, b) => b.rank - a.rank).map(({ label, href, where }) => ({ label, href, where }));
}
