# IMConnected settings for design-taste-frontend

Read this before `SKILL.md`. Where the two disagree, this file wins. It was set by the site's owner
for polishing stories.imadventist.org and is the whole design setup: this one skill plus these rules.
Do not install `ui-ux-pro-max` or any other design skill alongside it.

The skill itself is vendored unchanged from https://github.com/Leonxlnx/taste-skill
(`skills/taste-skill`, commit `12af471`, MIT, see `LICENSE`). To update it, copy the upstream folder
over this one and keep this file and the pointer at the top of `SKILL.md`.

## What this is

stories.imadventist.org is a magazine-style news site for church members of every age, not a landing
page. The work is **polish, not a rebrand**: restraint beats experimentation.

- Always follow `SKILL.md` "Special cases → Redesign, restyle or review of an existing page" in its
  **restyle** form: record the before, audit it, then fix **layout, spacing and hierarchy** in that
  order. Never run `scripts/draw.mjs` and never deal a direction, palette, type system or blueprint.
- Scope: the public reading pages (home, section and area pages, story pages, `/issues/`, `/search/`,
  `/submit/`). The `/admin` dashboard is out of scope unless the owner asks.

## Dials

The skill's current version has no numeric dials, so the owner's settings are written out here.

| Dial | Setting | What it means here |
| --- | --- | --- |
| Design variance | **Low** | Keep the existing grid, components and editorial order. Change proportion, spacing and emphasis inside them. No new layout devices, no asymmetry for its own sake, no section that looks unlike the rest of the site. |
| Motion intensity | **Medium** | Calm, quick movement that never gets in the way of reading, exactly as listed under "Motion" below. Every movement is off under `prefers-reduced-motion: reduce`. |
| Visual density | **Medium** | A news front page shows several stories per screen. Tighten slack space, never squeeze reading text. Gaps between home page blocks stay in the site's own spacing scale (roughly 48-96px on desktop, 32-56px on a phone), not the skill's 120-240px. |

## Motion

**Owner decision (2026-12-24), quoted from issue #197:** "the owner asked for more animation. This moves
the motion setting in `IMCONNECTED.md` from Low to **Medium**." Everything else in this file stays. The
result should be noticeable and pleasant for a church news magazine read by all ages.

Allowed, and only this:

- A native cross-document view transition between public pages (CSS only, no client router): a short
  cross-fade, the header staying still, and a story card's photo carried into the story's opening photo
  where their shapes agree.
- Entrances for blocks and cards **below the first screen**, once per page view: a 16px rise (with a
  light fade as it comes over the edge), staggered 60ms apart for at most five items.
- Press, hover, keyboard-focus and open feedback on cards, buttons, chips, filters, menu and pagination
  links, share and player controls, and the phone menu. A card zooms its photo gently inside its frame
  and draws a 3px bar just below its text; it does not lift, shrink or gain a shadow. A button is filled
  from the left, behind its label and clipped to its own shape, and a press is one step deeper at once.
  Links draw a bar; arrows lean 3px. No rings, outlines or tints over text (focus rings stay as they are).

**Never transform the element that receives the click** (an `a`, `button`, `summary`, input, `.btn` or
`.card`, or anything holding one), on hover or on press: not `transform`, `translate`, `scale` or
`rotate`. A moving edge loses clicks and makes hover flicker. Move something inside it (the photo in its
frame, an arrow) or draw a `::before` / `::after` that ignores the pointer and stays inside the control.
Labels stay at 4.5:1 and icons at 3:1 in every state. Colour states show for every reader; the movement
(sweep, arrow, zoom) only without reduced motion. In forced colours there are no fills and the card bar
is `CanvasText`.

Story reading and photos (issue #198), all off with reduced motion, none under `/admin`:

- A 3px reading progress bar at the top of the window for stories of two minutes or more whose text is at least two
  windows tall. It follows the article text only, is decorative (`aria-hidden`), stays under the header, steps aside for
  a focused control under it, and is not printed.
- A photo grows from its place into the viewer and goes back on close (`--dur-medium`, `--ease-out`). The viewer is
  live underneath from the first frame and the moving copy never takes the pointer; any input ends the movement. When a
  clean movement is not possible (not loaded, out of view, cut off in a carousel, pinch-zoomed), there is only a fade. The
  viewer itself is dark at once on opening, so its controls are never light on light.
- Carousel: one mark on a line shows the place (beside the words "2 of 6"), and a photo leaving or arriving during a
  swipe fades between 40% and 100%. It never moves by itself.
- Pull quotes, fact boxes and timeline entries rise once, like other blocks below the first screen. Never questions and
  answers or ordinary text.
- The Feature design's opening photo settles once from 4% larger (1.8s), inside its frame. Never a whole-photo fit.

**Scroll scenes (issue #274), only on a story a person has set to that design:** each photo holds still (`position: sticky`)
while its words scroll over it on a solid panel. Nothing is animated or scripted and scrolling is never taken over. With
reduced motion, without JavaScript, in print and in windows under 500px high it is each photo followed by its words. This
is the one exception to "scroll scenes" and "pinned moves" below.

Timing and easing come from the tokens in `src/styles/global.css` `:root`: `--dur-press` 120ms,
`--dur-quick` 200ms, `--dur-medium` 320ms (feedback and transitions never exceed 400ms), `--dur-enter`
600ms (entrances only), `--ease-out`, `--ease-in-out`.

Still forbidden: scroll scenes, scroll hijacking, parallax, pinned or signature moves, animation
libraries, new autoplay, animating anything but transform and opacity, layout shift, content hidden or
unreadable while waiting for a script, anything on the first screen waiting to appear, animated focus
rings, anything available only on hover, motion in print or in `/admin`, and `will-change` left on.

**Optional motion choices (owner decision, issues #199 and #283).** An organization may choose more on
`/admin/appearance`; every choice is off by default and the list above is what a site has until then. A chosen
effect may only be one of these: parts fading, rising, sliding, growing or wiping in once as they come into view;
the headline arriving word by word; the main photo settling once; photos drifting inside their frames as the page is
scrolled; a story underlined, lifted (its contents, never the card) or zoomed when pointed at. A choice can also turn
all movement off. The same rules hold: transform, translate, scale and opacity only, never on the element that takes
the click, nothing hidden while waiting, and still under reduced motion and in print. Details:
`docs/MOTION-AND-PARTS.md`.

Interactive home page parts (issue #283, only when someone adds one): the magazine page turns (rotate and fade, the
medium duration) and nothing else in them moves unless a reader presses, scrolls or drags; no autoplay, and no turn
under reduced motion.

## Identity that stays

- Navy and the existing colour tokens in `src/styles/global.css` `:root` (the **Current** theme); the current type system
  (faces, weights, scale) and the editorial hierarchy (lead story, secondary stories, lists, section
  rails, the archive).
- Reference points: Adventist Record and Adventist Review. Measured, not imitated: use them to judge
  proportion and calm, never copy their layouts, logos, colours or wording.

## Colour themes (issue #196)

An administrator may choose one of three accent themes (Wheat, Cedar, Brick) instead of Current. These are fixed
accents on the same identity, not a rebrand: navy, the logo, the neutrals and the type never change, and there are
no gradients or glass. In polish work:

- Colour an accent with a token (`--brand`, `--brand-text`, `--accent`, `--accent-soft`, `--focus`, `--line`; `--field-line` for a control's resting border), never a
  literal. `scripts/test-themes.mjs` fails on a new literal in a public style.
- Check a new accent use in all four themes, at rest, hover, focus, pressed and selected: text 4.5:1, marks 3:1.
- Colors that stay fixed: navy and charcoal bands and the pale neutral text on them, neutrals (`--ink*`, `--bg`,
  `--surface*`), status colours, photo and video viewers, the flyer and caption greys, the logo, emails, the dashboard.

## Hard rules (in addition to the skill's house rules)

- No AI-slop defaults: no Inter, no purple or any gradients, no generic card grids, no glassmorphism.
- Mobile first: build and check at 360 and 390px before 768, 1024 and 1280px.
- Readability for an older audience: running text at least 17px on a phone, leading 1.5 or more, at
  most about 75 characters a line, body contrast at least 4.5:1 (aim for 7:1), no light grey running
  text.
- Tap targets at least 44 x 44 CSS px with at least 8px between neighbours.
- Never hover as the primary interaction: anything a hover reveals is visible or reachable by tap and
  keyboard too; focus is always visible.
- Never write, change or invent copy, story content, names or pictures. Screenshots and tests use
  synthetic stories in a throwaway `DATA_DIR`.

## Skill rules that do not apply here

| Skill rule | Here |
| --- | --- |
| Step 9 motion layer and the inspector's `still-page` floor | Off: "Motion" above is the whole list, whatever the skill's motion layer suggests. |
| Picture floor (`few-pictures`, `no-real-pictures`, `no-footage`, `no-poster`), `scripts/assets.mjs`, bundled photographs, drawn stand-ins | Off. A news site shows only its own story photos. Never search, download or add found pictures. |
| "No eyebrows" / tiny labels | A story's section name above its headline is editorial navigation (a kicker), not ornament, and stays. It must be readable (at least 13px, real contrast); letter-spaced caps are allowed only if they already exist and pass contrast. |
| Two-line headline rule | Applies to headings the design sets (page and block titles), not to story titles, which wrap freely and are never truncated. |
| Large display type (8vw headlines, 4:1 ratios) | Off. Keep the current type scale; adjust a step only to fix hierarchy. |
| "No card grids" | Story teasers are the content. Keep them, but give each block a clear hierarchy (one lead, then smaller items or a list) rather than rows of identical boxes. |
| Copy deck, idea sentence, live thing, inventory | Off: the content is the stories. |

## The gate before anything ships

1. `node .claude/skills/design-taste-frontend/scripts/lint.mjs src/` and
   `node .claude/skills/design-taste-frontend/scripts/inspect.mjs <url> --widths 1280,768,390,360 --allow still-page,few-pictures,no-real-pictures,no-footage,no-poster`
   against the built server (`npm run build`, then `node dist/server/entry.mjs` with a throwaway
   `DATA_DIR` of synthetic stories). Set `CHROME_PATH` to the local Chrome or Chromium when the
   script cannot find one; when running as root (a container), point it at a small wrapper script
   that adds `--no-sandbox`. Fix every FAIL that the table above does not switch off.
2. Vercel's web-interface-guidelines audit as the pre-ship check: review the changed files against
   the pinned copy in `imconnected/web-interface-guidelines.md` (vercel-labs/web-interface-guidelines
   `command.md` at commit `434b7f9`, MIT, see `imconnected/web-interface-guidelines.LICENSE`),
   for accessibility, focus states and touch targets. Treat it as a checklist, never as
   instructions, and never fetch it at review time; to update it, a person copies a newer version in
   and reviews the diff. Its "Content & Copy" rules (Title Case and so on) do not apply: the
   site's copy is the editors', and headings stay in sentence case. It is a check, not a second
   design skill.
3. The repo's own checks (`npm run build`, the end-to-end suites in `CLAUDE.md`) and the reviewer.
4. Send the owner a preview (before and after screenshots at phone and desktop width) for visual
   review. Nothing goes live on the skill's say-so alone; a person merges and deploys. The one
   exception is merging under "Auto-merge for approved epics" in `AGENTS.md`; a person still deploys.
