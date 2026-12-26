// Search over live pages (issue #189). There are few pages, so their public copies are matched in memory with the same word
// rules and escaped snippets as stories. Each page's words are prepared once and reused until it changes. The story index
// (migration 013) is not touched and cannot be held up by a page.
import { getDb } from './db';
import { cleanField, foldedWords, matchesWords, plainText, snippetHtml, titleScore } from './search';
import { highlightWords, pageMatches, type Segment } from './search-words';
import { readContent } from './pages';
import { preparedPages, type PreparedPage } from './page-search-cache';

export interface PageHit { slug: string; url: string; title: string; /** Escaped text; the only markup is <mark>. */ snippet: string }
export const MAX_PAGE_HITS = 5;

/** The live pages' prepared entries. One small query per search says which of the kept ones are still right. */
function prepared(): PreparedPage[] {
  const db = getDb();
  const rows = db.prepare("SELECT id, live_slug || '|' || published_at || '|' || updated_at || '|' || length(live_content) AS key, live_slug AS slug FROM pages WHERE live = 1 ORDER BY id").all() as { id: number; key: string; slug: string }[];
  const live = new Set(rows.map((r) => r.id));
  for (const id of preparedPages.keys()) if (!live.has(id)) preparedPages.delete(id);
  return rows.flatMap((row) => {
    const kept = preparedPages.get(row.id);
    if (kept?.key === row.key) return [kept];
    const stored = db.prepare('SELECT live_content FROM pages WHERE id = ? AND live = 1').get(row.id) as { live_content: string } | undefined;
    if (!stored) return [];
    const content = readContent(stored.live_content);
    const title = cleanField(content.title);
    const description = cleanField(content.description);
    const body = plainText(content.body);
    const entry = { key: row.key, slug: row.slug, title, description, body, words: [...new Set(foldedWords(`${title} ${description} ${body}`))], titleWords: foldedWords(title) };
    preparedPages.set(row.id, entry);
    return [entry];
  });
}

/** `parts`: the words with what means the same (issue #262). Pages with the typed words themselves come first. */
export function searchPages(terms: string[], parts: Segment[] = terms.map((t) => ({ words: [t], alternatives: [] }))): PageHit[] {
  try {
    const words = highlightWords(terms, parts);
    return prepared()
      .filter((p) => pageMatches(terms, parts, p.words))
      .map((p) => ({ p, exact: Number(matchesWords(terms, p.words)), score: titleScore(terms, p.titleWords) }))
      .sort((a, b) => b.exact - a.exact || b.score - a.score || a.p.title.localeCompare(b.p.title))
      .slice(0, MAX_PAGE_HITS)
      // Snippets only for the pages that are shown.
      .map(({ p }) => ({ slug: p.slug, url: `/pages/${p.slug}/`, title: p.title, snippet: snippetHtml(p.body || p.description, words) }));
  } catch (err) {
    console.error('[search] could not search pages:', err instanceof Error ? err.message.slice(0, 200) : 'unknown error');
    return [];
  }
}
