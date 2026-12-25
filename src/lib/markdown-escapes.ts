// Backslashes in Markdown, for the places that turn a story into plain text (search and excerpts). A backslash before any
// ASCII punctuation mark means that mark; a backslash at the end of a line is a line break. The escaped marks are set
// aside first, so that taking markup away never touches them, and put back at the end.
const BASE = 0xe000;

/** Sets escaped marks aside as private-use characters (any already in the text are taken out) and ends hard breaks. */
export function setAsideEscapes(markdown: string): string {
  return markdown
    .replace(/[\ue000-\uf8ff]/g, ' ')
    .replace(/\\([!-/:-@[-`{-~])/g, (_, mark: string) => String.fromCharCode(BASE + mark.charCodeAt(0)))
    // Pairs are gone, so a backslash still before a line's end is a break.
    .replace(/\\\r?\n/g, '\n');
}

export const putBackEscapes = (text: string): string => text.replace(/[\ue000-\ue07f]/g, (c) => String.fromCharCode(c.charCodeAt(0) - BASE));
