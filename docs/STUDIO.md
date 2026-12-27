# Studio (issue #273)

Studio makes freeform designs for a story: words, photos, shapes and a phone screen that can be dragged, sized, turned and layered. It is a feature switch (**Studio**, `designs`), **off** at first. While it is off there is no menu item, no link in the editor, and its pages answer 404. In code and tables the word is `design`; "IMConnected Studio" is the separate newsletter app (`/api/publish`).

A design shows publicly only as a story's opening (below). Designs can also be saved as a picture or video.

## Who may do what
- Whoever may open a draft may see its designs. A hidden draft, and its designs, answer 404.
- Changing them takes **Use Studio** (`design.use`; every built-in role) and the right to edit that draft. A published or rejected draft's designs are look only. So are a writer's while the story waits for review.
- **Manage design templates** (`design.manage`; administrators and Editors) renames and deletes saved templates.

## What is stored
`designs` (migration 083) holds a draft id, name, version and the design as JSON. A story has at most 10. Saving a design never changes the draft, its version, its review state or its revisions. **Designs go with their draft row**: if the row is deleted, they are deleted with it.

`design_templates` holds a layout with its words replaced by their roles (title, summary, "Your words") and no photo. Used on a story, it is filled with that story's title, summary and first photo.

`src/lib/design-data.ts` is the only description of the data: known layer types, fonts, shapes and sizes, numbers clamped to a range, `#rrggbb` colors, at most 40 layers, 500 characters a text layer and 100 KB. It is data, never HTML. A photo is named by the draft photo's `media_key`, never an address. A design saved by a newer release is shown as far as it is understood and never written over. The same goes for one with a number past this release's range, so **a wider range needs a new `DESIGN_VERSION`**. A replaced photo's old key is turned into its new one whenever a design is read or saved.

`src/lib/design-render.ts` is the one renderer (server preview and editor; issue #274 should use it too). Places are in percent and text sizes in `cqw`.

The lists show a design's small stored copy (below). A design without one, saved without JavaScript or changed since, is drawn with the photos themselves: eight designs a page, photos asked for only near the screen (`lazy`), and one fetch for a photo several designs use.

## Fonts
Eleven OFL families, latin, about 300 KB, in `src/assets/design-fonts/` with their licences. They are served by this site and loaded only on Studio's pages.

## Editor
`/admin/designs` (list), `/admin/designs/<id>`, `/admin/designs/templates`. Without JavaScript the page shows the design and a plain form (its Save template saves the design in the same step). With it, a slim bar (story, name, undo, redo, Save), the sizes, the design as large as the window can show whole, and one panel of about 290px with the tabs Add, Ideas, Layers and Settings; choosing a layer brings Settings forward. The panel follows the page only while all of it fits in the window (one scroll). Under 1024px the design is on top and stays in view, at most half the window high. With JavaScript: drag, size and turn by mouse or finger; Tab to a layer, arrows move (Shift for bigger steps), Delete, Escape, Ctrl+Z / Ctrl+Shift+Z, Ctrl+S; Escape during a drag puts the layer back. The handles are for a pointer only (Width and Turn are fields). Nothing saves on its own. Sending a save again after its answer was lost is a success: a conflict whose stored name and data equal what was sent is that save.

The line under the design says which words are hard to read. `src/scripts/design/legible.ts` paints the page as the renderer does, blends included; words over a phone screen, over other words or over a photo that is still loading can't be judged and it says so. **A new kind of layer or background must be painted there too, or marked as unknown.** "Fix it" tries plain color, a block behind the words, then black or white words, and keeps the first that reads well.

## A design as a story's opening (issue #274)
Chosen on the draft (classic editor, Settings, "Story design"; the new editor's Details tab; or "Use as this story's opening" in Studio) by anyone who may edit it. Stored as `drafts.opening_design` (NULL keeps what the story has, 0 is the ordinary opening). Announcements and events never have one.

What readers see is a **snapshot** (`stories.opening`, migration 085) taken when a person publishes from the dashboard (scheduled publishing included): the design and the story photo addresses it uses. Studio edits show only after "Publish changes". Studio's `/api/publish`, the agent, import, adoption and bulk edit leave it as it is. A photo in the snapshot that is no longer on the story means the ordinary opening. So do **words that are no longer the story's**: the snapshot keeps the title and summary it was published with, and when a title or summary block (or any block that said them) no longer matches the story, `oldWords()` in `src/lib/opening.ts` gives readers the ordinary opening, however the correction was made. The editor (Settings and beside Publish), the publish screen and the review screen say so before publishing and lead to the design, where “Use the story’s words in the design” puts it right. A story design of Feature falls back to Standard under an opening; Photo essay and Scroll scenes use the story's other photos. With the Studio feature off, a published opening stays, and the editor still offers the ordinary opening.

`src/lib/opening.ts` draws it: one set of elements with the Website places, and the Phone places under 620px by a container query, so nothing is said twice. When a layer's words are the story's title it is the page's `h1`; otherwise the ordinary heading stays. The same goes for the summary. Only the fonts the design uses are declared on that page.

**Changing or deleting the design that opens a draft's story is a change of that draft** (`openingEdited()` in `src/lib/opening-store.ts`, called by every writer of designs, in the same transaction): version, `updated_by`, a revision, the review and second-person rules, and so what stops a schedule. A new writer of `designs` must call it. An open tab of the story gets the ordinary conflict, which says it was changed in Studio. Any other design changes nothing. A deleted design means the ordinary opening at the next publish.

**Words are never smaller than 15px (0.9375rem; the title 1.25rem) and follow the reader's text size.** Where that doesn't fit the room a block has, the block leaves the design and stands under it as ordinary text; when it is the title, the whole design steps aside for the ordinary heading and photos. The widths are worked out in `renderOpening()` as container queries in rem. That same ordinary form (`.opening-ordinary`) is what prints; the design never does. The photo credit is said once, under the opening.

## Scroll scenes
A story design (`scrollScenes`) beside Standard, Feature and Photo essay: each photo stays while its share of the words moves over it on a solid panel in the page's colors. It is still (whole photo, then words) with reduced motion, without JavaScript, in print and in short windows. While it moves, every photo fills the screen at every width, cut around its saved focal point (unless it is set to be shown whole), with “See the whole photo” on it and some of it beside the words. The site’s header scrolls away on public pages, so a photo is held at the very top of the window. `src/lib/scenes.ts` shares the text out; `src/styles/scroll-scenes.css`. Releases before this read it as Standard.

## Save as a picture or video
In the design editor. Made in the browser (`src/scripts/design/picture.ts`, `video.ts`, `save-as.ts`); nothing is uploaded. PNG at full size for each of the five sizes; a six second video (MP4 where the browser can record H.264, otherwise WebM, said in the dialog), with the parts arriving gently or still. A video stops, and says so, when its page goes to the background: a browser slows such a page down.

The picture is **drawn on a canvas**, not made from SVG (Safari's engine leaves photos out of that and says nothing). `picture.ts` lets the browser lay out the renderer's own markup out of sight, reads where each box and each line of words is, and paints it, so shapes, places and line breaks have one source. **A new kind of layer, mask, blend or style must be painted there too.** Photos are decoded one at a time at about the size needed, checked for being really there, and released; anything that can't be drawn is said on the page and nothing is saved. `scripts/test-design-pictures.mjs` compares the pictures with the editor pixel by pixel; `OTHER_BROWSERS=webkit,firefox` (with their Playwright builds) adds those two.

## Small copies
Saving in the editor also sends a WebP of the Website size, at most 640px wide and 300 KB, cleaned like any photo, kept in `design_thumbs` and served to signed-in people who may see the draft at `/admin/designs/<id>?thumb=<version>`. It goes with its design, and is not used once the design's version or its photos change, or, with a phone screen, the story's title, summary or first photo. Deleting or replacing a photo deletes the small copies that show it (triggers in migration 085). The page sends what it drew from (`pageMark()`), so a copy of older words or photos is refused. `designPicture(id)` in `src/lib/design-store.ts` returns the current one (the caller checks who may see it).

Rolling back to the release before Studio: it ignores the tables and the two permissions. Rolling back past #274: stories show their ordinary opening, scroll scenes read as Standard, and both return after updating, except that a story published or a draft saved there is Standard from then on (docs/STORAGE.md). Tests: `scripts/test-designs.mjs`, `scripts/test-design-pictures.mjs`, `scripts/test-story-openings.mjs`.
