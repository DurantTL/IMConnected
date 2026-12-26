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

`src/lib/design-data.ts` is the only description of the data: known layer types, fonts, shapes and sizes, numbers clamped to a range, `#rrggbb` colors, at most 40 layers, 500 characters a text layer and 100 KB. It is data, never HTML. A photo is named by the draft photo's `media_key`, never an address. A design saved by a newer release is shown as far as it is understood and never written over.

`src/lib/design-render.ts` is the one renderer (server preview and editor; issue #274 should use it too). Places are in percent and text sizes in `cqw`.

## Fonts
Eleven OFL families, latin, about 300 KB, in `src/assets/design-fonts/` with their licences. They are served by this site and loaded only on Studio's pages.

## Editor
`/admin/designs` (list), `/admin/designs/<id>`, `/admin/designs/templates`. Without JavaScript the page shows the design and a plain form. With it: drag, size and turn by mouse or finger; Tab to a layer, arrows move (Shift for bigger steps), Delete, Escape, Ctrl+Z / Ctrl+Shift+Z, Ctrl+S. Nothing saves on its own.

Rolling back to the release before: it ignores the two tables and the two permissions. Test: `scripts/test-designs.mjs`.
