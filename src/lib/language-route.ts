// The page for one language (issue #271): /language/<code>/ and its later pages, listing every live story in that
// language. The section routes answer it (/language/ is read as a section address nobody has), as they do the group
// pages. A code that is not canonical, a language with no live story and an empty page get the same uncached 404.
import { asUnavailable, getPublicStories } from './public-stories';
import { addressFree } from './sections';
import { LANGUAGE_SLUG } from './language-live';
import { languageBySlug, type Language } from './languages';
import { languagesOn, mainLanguage } from './translations';
import { PAGE_SIZE, pageCount } from './pagination';
import type { PublicStory } from './stories';

export const languagePagesOn = (): boolean => languagesOn() && addressFree(LANGUAGE_SLUG);
/** Is this section address the language pages'? Only asked when no section has it. */
export const isLanguageAddress = (first: string | undefined): boolean => first === LANGUAGE_SLUG && languagePagesOn();

export interface LanguageView { language: Language; stories: PublicStory[]; page: number; pages: number }

export async function languagePage(slug: string | undefined, n: number): Promise<LanguageView | Response> {
  const notFound = () => new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });
  const language = languageBySlug(slug);
  if (!language) return notFound();
  try {
    const all = await getPublicStories();
    const main = mainLanguage();
    const list = all.filter((s) => (s.data.lang ?? main) === language.code);
    const pages = pageCount(list.length);
    if (!list.length || n > pages) return notFound();
    return { language, stories: list.slice((n - 1) * PAGE_SIZE, n * PAGE_SIZE), page: n, pages };
  } catch (err) {
    return asUnavailable(err);
  }
}
