// The parts of a Markdown story that Review draws one by one, so a part can be typed into where it stands (issue #346).
// Pure: the page and its script split the text the same way, and joining the parts with a blank line gives it back exactly.

/**
 * The text in its parts, or null when a part would not mean the same by itself (code, an indented continuation, a link
 * written out elsewhere) or there are too many: the story is then drawn whole and changed in the text box.
 */
export function reviewParts(body: string): string[] | null {
  const text = body.replace(/\r\n?/g, '\n');
  if (/```|~~~|^(?: {2,}|\t)\S|^ {0,3}\[[^\]\n]+\]:/m.test(text)) return null;
  const parts = text.split('\n\n');
  return parts.length <= 300 ? parts : null;
}
