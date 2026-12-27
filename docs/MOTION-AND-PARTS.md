# Motion choices and interactive parts (issue #283)

Both are optional. Until an administrator chooses something, every public page is what it was, except for one script: the
site's own entrance script (`src/scripts/site-motion.ts`), which now holds a block still while it is pressed. The suites
that compare pages byte for byte leave out exactly that script (`scripts/without-entrance-script.mjs`) and nothing else.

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
- **A press always counts.** At `pointerdown` a moving block stops where it is (its time is set again after `pause()`,
  which alone takes hold a frame later) and goes on after the click. Only focus from the keyboard ends an entrance at once.
- **Headline by words** only fades: each word is an inline `span`, so lines, height and width never change. Titles in
  languages without spaces are left alone. The words go back to plain text by unwrapping, never by swapping nodes, and
  not while a pointer is down or something in the title is selected.
- Gentle fades only what is just coming over the edge of the screen; what is already well in view is never dimmed.
- The live preview beside the screen runs no scripts and so holds still; the Preview buttons open the real page.

## Parts a reader can use

Seven page parts, added like the others under **Home page → Add a part → Interactive** (permission `homepage.manage`).
Nothing appears until someone adds one. They are on the home page only, like all page parts.

| Part | Without JavaScript | With it |
| --- | --- | --- |
| Story slider (newest stories with a photo, up to 10) | a row to scroll | Previous, Next, arrow keys, "Stories 8 to 10 of 10" |
| Page-turn magazine (latest issue, or 2 to 8 library photos) | a row of pages | one page on a phone, two from 700px; buttons, arrow keys, swipe |
| Story map (by the church page's state, or by group) | the tiles and every list | choose a place, its stories beside the map |
| Before and after photo | both photos | a slider over one frame |
| Timeline | steps side by side for 3 to 6 short entries, else two columns; one column on a phone | the same |
| Reader poll | a form that posts to `/api/poll` | results in place |
| Bible quiz | questions, answers in "Show the answer" | one question at a time and a score |

Nothing moves by itself, so none has a pause button. The map is a tile map (`src/lib/state-tiles.ts`): every state is one
tile in its place beside its neighbors, darker for more stories, always with the count. No borders are drawn or claimed and
no map service is asked. States without stories around them are small and pale; groups are a plain row of tiles. A map of
the whole country moves sideways in its own frame on a phone, so tiles stay large enough to press.

- The slider leaves out stories already in the featured panel or the top stories while at least four others remain.
- A story in several languages is there once (for the map, once in each place). Saved crops are used and flyers are whole.
- A magazine of library photos that are all hidden is left out; it never becomes the latest issue.
- Next to each other, two polls or quizzes share a row on a wide screen. Alone, the question is left and the answers right. A part with too little to show (one story for the slider, one photo for a comparison)
is left off the page.

**Why no React.** The owner's decision allows it for these parts, but each is complete in the server's HTML and the
script only adds sliding, turning and answering. `public/site-design/parts.js` (about 13 KB, 4 KB compressed, no dependency) does that,
is linked only on a home page that shows such a part, and sets every part up at once, so nothing jumps when a reader gets there. Its styles are
`parts.css`. Change either and update the matching version in `src/lib/interactive-parts.ts`.

## Poll data

`poll_votes` (migration `093_poll_votes.sql`) holds `part_key`, `poll` (a hash of the question and answers), `choice`
and `votes`. No name, address, cookie or time of a vote is stored. So changing the wording starts a new count, and
putting the old wording back shows the old count.

- `POST /api/poll` (`part`, `poll`, `choice`): the poll must be on the saved, shown layout; 409 for an old wording or a
  closed poll; same-origin only; at most 40 tries in 10 minutes from one connection (the addresses of an IPv6 /64
  network are one) and 3,000 counted votes in all, each with its own message (`src/lib/poll-limits.ts`, kept in memory).
- `GET /api/poll?part=` returns the totals, never cached. The page shows them after voting or once the poll is closed;
  they are not secret.
- One vote per browser is a mark in that browser's `localStorage`: how often the poll had been reset when it voted
  (`poll_resets`, one number for each part), so after a reset it is asked again. It can be cleared; the editor says so.
- A vote never clears the page cache. An open poll's page carries no totals.
- **Reset the votes** (two presses) deletes the counts and is audited `poll.reset` with the part's key only. It works for
  hidden polls too and is refused when the layout was saved since the page was opened.
- Saving a layout without a poll deletes that poll's votes. The editor says so, with the number, before Save.
- The optional last day is an America/Chicago day; the poll is open through it.

The quiz sends and stores nothing.

## Parts kept from a newer release

A layout can hold parts this release does not know, or more than 12. They are kept by every save and not shown. The
editor says how many. "Restore default layout" says they will be removed, and the next Save removes them.
