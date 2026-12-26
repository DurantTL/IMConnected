# Studio (issue #273)

Studio makes freeform designs for a story: words, photos, shapes and a phone screen that can be dragged, sized, turned and layered. It is a feature switch (**Studio**, `designs`), **off** at first. While it is off there is no menu item, no link in the editor, and its pages answer 404. In code and tables the word is `design`; "IMConnected Studio" is the separate newsletter app (`/api/publish`).

Nothing public shows a design yet, and nothing exports one (issue #274).

## Who may do what
- Whoever may open a draft may see its designs. A hidden draft, and its designs, answer 404.
- Changing them takes **Use Studio** (`design.use`; every built-in role) and the right to edit that draft. A published or rejected draft's designs are look only. So are a writer's while the story waits for review.
- **Manage design templates** (`design.manage`; administrators and Editors) renames and deletes saved templates.

## What is stored
`designs` (migration 083) holds a draft id, name, version and the design as JSON. A story has at most 10. Saving a design never changes the draft, its version, its review state or its revisions. **Designs go with their draft row**: if the row is deleted, they are deleted with it.

`design_templates` holds a layout with its words replaced by their roles (title, summary, "Your words") and no photo. Used on a story, it is filled with that story's title, summary and first photo.

`src/lib/design-data.ts` is the only description of the data: known layer types, fonts, shapes and sizes, numbers clamped to a range, `#rrggbb` colors, at most 40 layers, 500 characters a text layer and 100 KB. It is data, never HTML. A photo is named by the draft photo's `media_key`, never an address. A design saved by a newer release is shown as far as it is understood and never written over. The same goes for one with a number past this release's range, so **a wider range needs a new `DESIGN_VERSION`**. A replaced photo's old key is turned into its new one whenever a design is read or saved.

`src/lib/design-render.ts` is the one renderer (server preview and editor; issue #274 should use it too). Places are in percent and text sizes in `cqw`.

The lists draw each design with the photos themselves: eight designs a page, photos asked for only near the screen (`lazy` in the renderer's context), and one fetch for a photo several designs use. Small stored thumbnails come with issue #274; until then don't put more designs on one page.

## Fonts
Eleven OFL families, latin, about 300 KB, in `src/assets/design-fonts/` with their licences. They are served by this site and loaded only on Studio's pages.

## Editor
`/admin/designs` (list), `/admin/designs/<id>`, `/admin/designs/templates`. Without JavaScript the page shows the design and a plain form (its Save template saves the design in the same step). With it, a slim bar (story, name, undo, redo, Save), the sizes, the design as large as the window can show whole, and one panel of about 290px with the tabs Add, Ideas, Layers and Settings; choosing a layer brings Settings forward. The panel follows the page only while all of it fits in the window (one scroll). Under 1024px the design is on top and stays in view, at most half the window high. With JavaScript: drag, size and turn by mouse or finger; Tab to a layer, arrows move (Shift for bigger steps), Delete, Escape, Ctrl+Z / Ctrl+Shift+Z, Ctrl+S; Escape during a drag puts the layer back. The handles are for a pointer only (Width and Turn are fields). Nothing saves on its own. Sending a save again after its answer was lost is a success: a conflict whose stored name and data equal what was sent is that save.

The line under the design says which words are hard to read. `src/scripts/design/legible.ts` paints the page as the renderer does, blends included; words over a phone screen, over other words or over a photo that is still loading can't be judged and it says so. **A new kind of layer or background must be painted there too, or marked as unknown.** "Fix it" tries plain color, a block behind the words, then black or white words, and keeps the first that reads well.

Rolling back to the release before: it ignores the two tables and the two permissions. Test: `scripts/test-designs.mjs`.
