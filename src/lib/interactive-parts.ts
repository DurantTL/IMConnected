// The two files an interactive part needs (issue #283), linked only on a home page that shows one. No React: each part is
// complete in the server's HTML and the script is a few kilobytes of plain DOM code.
import { INTERACTIVE_TYPES } from './homepage-parts.ts';

/** Raise when public/site-design/parts.css or parts.js changes (the test holds them together). */
export const PARTS_CSS_VERSION = '255c9e53';
export const PARTS_JS_VERSION = '992b6fc2';
export const needsParts = (parts: ReadonlyMap<string, { part: { type: string } }>): boolean => [...parts.values()].some((s) => INTERACTIVE_TYPES.includes(s.part.type));
