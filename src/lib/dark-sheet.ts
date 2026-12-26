// The dark set of the new dashboard (issue #298) as the server sends it: with the page, and to the menu's color buttons.
import darkCss from '../styles/admin-dark.css?inline';
import type { Scheme } from './actor-sql';

/** Nothing for Light; for Device it waits for the device to ask. Never for print. */
export const darkSheet = (scheme: Scheme) => (scheme === 'light' ? '' : `@media screen${scheme === 'dark' ? '' : ' and (prefers-color-scheme: dark)'} {\n${darkCss}}`);
