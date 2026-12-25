// The prepared search entries of the live pages (issue #189), kept in memory by page id. Publish and unpublish clear them;
// `key` also catches a change made by another process. Separate from page-search.ts so pages.ts can clear it without a cycle.
export interface PreparedPage { key: string; slug: string; title: string; description: string; body: string; words: string[]; titleWords: string[] }
export const preparedPages = new Map<number, PreparedPage>();
export const clearPageSearch = (): void => preparedPages.clear();
