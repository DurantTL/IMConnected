# Where each control is in the new editor (issue #223)

"Classic" is the editor everyone starts in; nothing in it moved. "New" is the view behind **Try the new editor**. The new view moves the classic editor's own elements, so a control behaves the same in both: one form, one save, one version, one undo history.

"Header" is the bar at the top, "panel" the one side panel (a sheet under 1024px, opened by **Photos**, **Details** or **Publish** in the bottom bar).

Who: **All** = everyone who may edit the draft. **Pub** = may publish it (Editor, administrator, a section editor in their section). **C** = Contributor (or a section editor outside their sections). **Admin** = administrator only.

## Header and page

| Control | Classic | New | Who |
| --- | --- | --- | --- |
| Back to the list, headline, status chips, save status | top bar | header | All |
| Editor / Story settings / Publishing links | top bar | not shown; the panel's tabs do this | All |
| Undo, Redo | top bar (module history) | tool bar above the story | All |
| Preview | top bar | header | All |
| Save changes | top bar; bottom bar on phones | header; bottom bar under 1024px | All |
| Publish (opens the tab; never publishes) | top bar, "Review & publish" on phones | header; **Publish** in the bottom bar | Pub |
| Submit for review (top) | top bar and bottom bar | the same | C |
| Layout menu (hide, move, resize the sidebar) | ⋮, 1024px and wider | the same | All |
| Assignee, due date, **Notes**, **Assign or set due date** | line under the top bar | header, second line | All (assigning: Pub) |
| Try the new editor / Back to the classic editor | above the canvas | header, second line | All |
| History (saved versions, restore) | History tab | **History** in the header opens it in the panel | All |
| Phone view (new) | Preview dialog's Phone button (still there) | header; not offered on a phone-sized screen | All |

## The story

| Control | Classic | New | Who |
| --- | --- | --- | --- |
| Title, Summary | Story details card | typed on the page | All |
| Story text, module cards, drag, move | Story card | typed, dragged and moved on the page | All |
| Add a module | Modules tab | **+ Add**, **+**, or **/** on the page; also **Layouts and parts** | All |
| Module settings | Module tab | **Settings** on the tool bar (opens in the panel); **‹ Back** | All |
| Find a module, starter layouts, my saved layouts, quick access, Use Markdown, Split into modules | Modules tab | **Layouts and parts** in the header (opens in the panel). A Markdown story becomes parts by itself on the first change | All |
| "This text contains <" warning | Story card | above the story | All |
| Markdown toolbar, insert inline photo, insert gallery, the Markdown text box | Story card | **classic editor only** (one press away). On the page: the format bar, **+ Add** (Image, Gallery) and dragging photos | All |

## Photos tab (classic: the Photos card)

| Control | New | Who |
| --- | --- | --- |
| Photos to drag or press onto the page, add from this computer onto the page | top of the tab (in step 3 a tray above the page) | All |
| Add photos without placing them (Upload), Choose from library | the card, below | All |
| Up, Down, Drag to reorder, Make lead, Delete, Replace | the card | All |
| Description (alt), Caption, crop: pan, focus, zoom, Fit whole photo, fill, reset | the card, under each photo's **Details** | All |
| Photo layout | the card | All |
| "The first photo is the flyer" (new note) | announcements and events | All |

## Details tab (classic: Settings tab and the Story details card)

| Control | Classic | New | Who |
| --- | --- | --- | --- |
| Type (Story, Announcement, Event, and the content types that are turned on) | Story details card | first in Details | All |
| Event date, location, video, three link buttons | Settings, Announcement | straight after Type, open, for announcements and events | All |
| Live stream start, end and watch link | Settings, Live stream | straight after Type, open, for live streams | All |
| Document: current PDF, choose a file, Upload document | Settings, Document | straight after Type, open, for documents | All |
| Podcast episode: season, number, length | Settings, Podcast episode (when the podcast feed is on) | straight after Type, open, for podcast items | All |
| Key points | Story details card | Details | All |
| Search and sharing: words to search for, search title, search summary, previews, advice | Settings | Details | All |
| Section, additional sections, category | Settings | Details | All (section editors: as before) |
| Conference or group (issue #267, only when on) | Settings | Details | All (communicators: their own) |
| Feature on the home page | Settings | Details | Editor, Admin |
| Story design, drop cap | Settings | Details | All |
| Opening design from Studio (issue #274, only when on and the story has a design) | Settings, with Story design | Details, with Story design | All who can edit |
| Author, author profile, author title, date, photo credit | Settings | Details | All |
| Church, church page | Settings | Details | All |
| Topics, series and part | Settings | Details | All |
| Language of the story, "This was translated by a machine", other versions, "Make the version", "I have checked this translation", "Unlink from the other versions" (issue #271, only when on) | Settings, "Languages" | Details, the same group | All; the check: Editors and administrators |
| "Designs" link to the story's Studio designs (issue #273, only when on) | With the assignment line | With the assignment line, which stays where the page puts it | All who can open the story |
| Newsletter issue and position | Settings | Details | Pub |
| Magazine issue and section (issue #269, only when on; its own form) | Settings, "Magazine" | Details, the same group | Those who see the magazine |
| Submitter's name, email, phone, church; AI agent's note and original post | Settings, "Submitter & notes" / "AI agent" | Details, the same group | Pub |

## Publish tab

| Control | Classic | New | Who |
| --- | --- | --- | --- |
| What is still needed (links), summary, checklist, backups warning | Publish tab | Publish tab; adds unfinished gallery, button and video parts | Pub |
| Approve, Request changes, Send for review | Publish tab | Publish tab | Pub |
| Put back in review | top of the page | Publish tab | Pub |
| Public note (Updated / Correction), Publish, Publish now | Publish tab | Publish tab | Pub |
| Schedule, change time, Unschedule, AI agent's suggested time | Publish tab | Publish tab | Pub |
| Reject this draft | Publish tab | Publish tab | Pub |
| Manage corrections | line at the top | Publish tab | Admin |
| Submit for review and what is missing | card at the top | Publish tab (a new tab for them) | C |

## States

| Draft | New editor |
| --- | --- |
| Changes requested | The reviewer's note stays at the top of the page; the editor starts on the Publish tab. |
| Waiting for review or approved (writer, read only) | "Waiting for review" and **Withdraw** stay at the top; the story and the panel are locked. |
| Scheduled (writer, read only) | The note stays at the top. For an editor, the time and **Unschedule** are in Publish. |
| Published (closed) | "Edit this story" and the link stay at the top; panel locked, Photos and Details only. |
| Rejected | The note and **Restore draft** stay at the top; panel locked, Photos and Details only. |
| "Not saved", signed out, someone else editing | Floating messages, unchanged, above the sheet. |
| Stored modules from a newer version | The same small page as before (no panel): status, assignment, schedule, Reject, and the read-only story. |
| Markdown story | Shown on the page; with `{{photo}}` lines or text the page can't type into, read only there, and a marker problem opens the classic text box. |
| Wording suggestions (style guide on, with preferred wording) | At the end of Details. |
| Announcement or event | Starts on Details; the flyer is the first photo in Photos. |
