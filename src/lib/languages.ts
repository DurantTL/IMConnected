// The languages a story can be written in (issue #271): a fixed list, pure and import-free (also used in the browser).
// All of them are written left to right; a right-to-left language would need layout work first and is not offered.

export interface Language {
  /** The value stored and put in lang="..." (BCP 47). */
  code: string;
  /** Its name in English, for the dashboard. */
  english: string;
  /** Its own name, for readers. */
  own: string;
  /** For og:locale. */
  locale: string;
}

export const LANGUAGES: readonly Language[] = [
  { code: 'en', english: 'English', own: 'English', locale: 'en_US' },
  { code: 'es', english: 'Spanish', own: 'Español', locale: 'es_ES' },
  { code: 'fr', english: 'French', own: 'Français', locale: 'fr_FR' },
  { code: 'pt', english: 'Portuguese', own: 'Português', locale: 'pt_BR' },
  { code: 'ht', english: 'Haitian Creole', own: 'Kreyòl ayisyen', locale: 'ht_HT' },
  { code: 'de', english: 'German', own: 'Deutsch', locale: 'de_DE' },
  { code: 'it', english: 'Italian', own: 'Italiano', locale: 'it_IT' },
  { code: 'nl', english: 'Dutch', own: 'Nederlands', locale: 'nl_NL' },
  { code: 'ro', english: 'Romanian', own: 'Română', locale: 'ro_RO' },
  { code: 'pl', english: 'Polish', own: 'Polski', locale: 'pl_PL' },
  { code: 'uk', english: 'Ukrainian', own: 'Українська', locale: 'uk_UA' },
  { code: 'ru', english: 'Russian', own: 'Русский', locale: 'ru_RU' },
  { code: 'ko', english: 'Korean', own: '한국어', locale: 'ko_KR' },
  { code: 'zh-Hans', english: 'Chinese (Simplified)', own: '简体中文', locale: 'zh_CN' },
  { code: 'zh-Hant', english: 'Chinese (Traditional)', own: '繁體中文', locale: 'zh_TW' },
  { code: 'ja', english: 'Japanese', own: '日本語', locale: 'ja_JP' },
  { code: 'vi', english: 'Vietnamese', own: 'Tiếng Việt', locale: 'vi_VN' },
  { code: 'tl', english: 'Tagalog', own: 'Tagalog', locale: 'tl_PH' },
  { code: 'sw', english: 'Swahili', own: 'Kiswahili', locale: 'sw_KE' },
  { code: 'rw', english: 'Kinyarwanda', own: 'Ikinyarwanda', locale: 'rw_RW' },
];

export const DEFAULT_MAIN = 'en';

export const findLanguage = (code: unknown): Language | undefined => (typeof code === 'string' ? LANGUAGES.find((l) => l.code === code) : undefined);
export const isLanguageCode = (code: unknown): code is string => findLanguage(code) !== undefined;
/** The name for the dashboard; an unknown code (a newer release's) is shown as written. */
export const languageName = (code: string): string => findLanguage(code)?.english ?? code;
/** The name a reader of that language knows it by. */
export const ownName = (code: string): string => findLanguage(code)?.own ?? code;

/** The address part of a language's page: /language/<slug>/. */
export const languageSlug = (code: string): string => code.toLowerCase();
export const languageBySlug = (slug: unknown): Language | undefined => (typeof slug === 'string' ? LANGUAGES.find((l) => languageSlug(l.code) === slug) : undefined);
export const languagePath = (code: string): string => `/language/${languageSlug(code)}/`;
