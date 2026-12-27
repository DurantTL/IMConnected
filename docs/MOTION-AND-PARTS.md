# Motion choices and interactive parts (issue #283)

Both are optional. Until an administrator chooses something, every public page is exactly what it was.

## Motion choices

`/admin/appearance`, under **Motion** (permission `appearance.manage`, saved with the site design: the same version
check, preview, and keeping of values a newer release saved). Five choices fill in the fields below them; each field can
also be set on its own.

| Choice | Parts arrive | Headline by words | Main photo settles | Photos drift | Pointing at a story |
| --- | --- | --- | --- | --- | --- |
| As it is today | today's 16px rise | no | feature stories only | no | photo zoom and bar |
| None | nothing moves at all | no | no | no | color change only |
| Gentle | fade | no | feature stories only | no | underline |
| Lively | rise | yes | feature stories only | no | lift |
| Cinematic | grow | yes | every main photo | yes | photo zoom |

"Story photo grows into the story" is on today and in every choice except None; it can be turned off.

How it is built:

- The fields are in `DESIGN_FIELDS` (`src/lib/site-design.ts`) with `group: 'motion'` and become `data-mo-*` attributes
  on `<html>`. A style set never changes them, and a motion choice never changes fonts or styles (`mergeGroup`).
- A page with a motion choice links `public/site-design/motion.css` and loads `public/site-design/motion.js` (plain,
  no React). Raise `MOTION_CSS_VERSION` / `MOTION_JS_VERSION` to the first 8 characters of the file's SHA-256.
- The site's own movement that a choice replaces is left out of the page: the entrance script (`site-motion.ts`) when
  "how parts come in" is chosen, the photo-growing script when it is off, and both plus the page cross-fade for None.
  Prerendered pages are edited while being sent (`designHead`).
- None also tells the site's own scripts that the reader asked for less motion.
- Only `transform`, `translate`, `scale` and `opacity` move, never the element that takes a click. Nothing is ever
  invisible: without JavaScript, when the script fails and in print the page is complete. Under
  `prefers-reduced-motion: reduce` the page is still. The dashboard never gets any of it.
- The live preview beside the screen runs no scripts and so holds still; the Preview buttons open the real page.
