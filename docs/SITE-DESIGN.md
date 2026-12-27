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
There is no uploading of fonts and no free color picker. Interactive layouts and motion are issue #283.

# Home page layouts and page parts (issue #282, part two)

Both are on `/admin/homepage` (`homepage.manage`), staged and saved with the rest of the home page layout. With nothing
new chosen the home page is byte for byte what it was.

## Front page designs
Classic, Newspaper, Magazine cover, and five more: **Photo mosaic**, **Full-screen photo**, **News and print issue** (the
latest issue's cover beside the news, or its number in large lettering when it has none), **Big headline** and **Half and
half**. All show the same stories; only the Top stories block changes. A headline is never laid over a flyer (it is shown
whole) or where there is no photo, and words over a photo sit on a solid navy panel.

## Page parts
Quote or verse, quick links, photo and text, gallery, questions and answers, countdown to the next published event,
button, and people (visible author profiles with a published story). Up to 12. Plain text only; a limit is refused with a
message, never cut. A part with nothing to show is left off the page.

- **Photos** come from the photo library, stored as their SHA-256 with a description. They are served by
  `/home-media/<sha256>`, only while a shown part of the saved layout uses them and the library still offers them, without
  hidden information. A photo a part uses can't be deleted from the library.
- **Countdown:** days are counted on the America/Chicago calendar when the page is made. A cached page can be up to about
  ten minutes behind just after midnight.

## Code
`src/lib/homepage-parts.ts` (types, limits, checks), `homepage-data.ts` (what a render looks up),
`src/components/HomePart.astro`, `AdminHomePartFields.astro`, `public/site-design/home.css` (linked only when a newer
design or a part is shown; raise `HOME_CSS_VERSION` when it changes). Test: `ONLY=home,layouts` of
`scripts/test-site-design.mjs`.
