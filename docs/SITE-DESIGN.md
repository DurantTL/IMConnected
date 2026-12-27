# Site design: fonts, styles and style sets (issue #282, part one)

Administrators change these at `/admin/appearance`, the same screen as the color theme (`appearance.manage`).
With nothing chosen, every public page is byte for byte what it was before.

## Choices
- **Fonts:** headlines (23) and text (13), headline weight, size, letter spacing and capitals.
- **Styles:** story cards, corners, photo shape, photo frame, section titles, dividers, top of the page, links and
  buttons, space between parts, page background.
- **Style sets:** Journal, Broadsheet, Modern, Bold, Poster, Warm, Bookish, Scrapbook. A set fills in the choices; each
  can be changed; nothing is saved until Save. "Back to today's look" fills in the defaults (the color theme stays).

## How it works
- Each choice is one `data-sd-*` attribute on `<html>` (`src/lib/site-design.ts`, the list and the rules).
  `public/site-design/site-design.css` follows them and is linked only when something is chosen. Built pages get the same
  through `theme-static.ts`. The dashboard, emails and Studio's designs are never touched.
- Storage: `site_appearance.design` (migration 091), a JSON object of only the choices that differ. Unknown values read
  as today's look, the screen names them, and saving keeps them unless replaced.
- Preview: the settings screen posts the form to `/admin/appearance/preview` (writes nothing) and shows the answer in a
  frame that runs no scripts. Without JavaScript the Preview buttons open a tab.

## Fonts
- All from this server: `public/site-design/fonts/` (woff2, Latin and Latin Extended, SIL Open Font License, licenses in
  `licenses/`). Made by `scripts/make-site-fonts.mjs` from the `@fontsource` packages; run it by hand and commit the output.
- Other scripts (Greek, Cyrillic, Korean, Arabic and so on) use the reader's own font.
- `font-display: swap`, with a local fallback sized to each font so the page barely moves.
- With no font chosen, today's two fonts still come from Google Fonts, as before. Once a font is chosen, the Google links
  are left out and everything, today's two faces included, comes from this server.

## Adding a choice
Add it to `DESIGN_FIELDS`, add its rules to `site-design.css`, set `DESIGN_CSS_VERSION` to the first 8 characters of the
file's SHA-256 (the test says what), and run `scripts/test-site-design.mjs`.

## Not here
There is no uploading of fonts and no free color picker. Home page layouts and new page parts are part two.
