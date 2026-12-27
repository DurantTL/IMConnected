# Email newsletter builder

Turned on under Features ("Email newsletter builder"); off by default. It is at `/admin/newsletters`. It is separate from
the newsletter **issues** (`/issues/`), which are unchanged; an edition may only note an issue number.

## Making an edition

1. Start an edition (for everyone, or for one group).
2. Add live stories. "Find a story" and "Stories from" look at every story on the site and the list says how many it shows.
   You can also add one by its address, or with "Copy to newsletter" on Review, Content and Published. Add text,
   headings, buttons, quotes, video links, sponsors, social links, lines and pictures. Changing a story's words here never
   changes the story.
3. Choose a look under Design; write the subject line, preview text and date line under Send.
4. Save, check the computer and phone previews and the "Before you use it" list, then "Copy the HTML" (or download it) and
   paste it into the email service.

**Nothing is sent from the site.** The HTML holds `{{unsubscribe_url}}` and `{{postal_address}}`: the email service must
fill them with its own unsubscribe link and postal address before anything goes out.

## Looks

Each look is a whole design, with a small sample of the real thing in the picker. Choosing one keeps every word and picture;
it clears the styles set on single blocks. "Keep my colors when I change the look" keeps an organization's own two colors
(words that would be hard to read in them are drawn dark or white instead), and "Use the look's colors" goes back.

- **Classic**: a white newspaper with a ruled name line, a lead story and rows, in Georgia.
- **Bright magazine**: yellow and teal blocks, rounded lettering, stories two by two.
- **Big headline**: black, white and red, heavy lettering, words before pictures.
- **Handmade**: craft paper, handwriting, taped headings and snapshots on alternating sides.
- **Poster**: dark, tall capitals, numbered full-width bands.
- **Quiet**: stone paper, fine centered lettering, a lot of room.
- **Plain letter**: typewriter letters in an airmail envelope, with a signature.

Lettering depends on what a reader's device has; each look falls back to a common font of the same kind. The looks were
checked in a browser at 600 and 390 pixels, not in Outlook or Gmail themselves: send yourself a test from the email service.

## Pictures

An edition uses its own copies of pictures (JPEG or PNG, at most 1200 pixels wide, without hidden information), in
`DATA_DIR/media/newsletters/`. They stay public while any edition mentions them, so an email already sent keeps its
pictures even when the story is later unpublished. Deleting the edition (or removing the block) closes the address, and an
unused copy is removed about a day later. A picture that was in an edition when it was marked done, copied or downloaded
stays even if the edition is changed later. To close one on purpose (someone asks for a photo to come down), remove its story
from the edition, then choose "Take down" beside it under Send, Photos kept for sent emails: its address closes within about
5 minutes and emails already sent show an empty space there. Deleting the edition closes all of them. For the next newsletter,
duplicate the edition. They are part of the backup. One person can keep 2 GB of them and everyone together 10 GB.

Without JavaScript only a JPG or PNG can be used, and it is kept at full size, as it also is after "Copy to newsletter". The
checklist says so until the edition is opened with JavaScript, which makes the proper copies; then save.

Each photo keeps its own description. For an uploaded picture, write one; the checklist asks.

When a story is unpublished, the page names the newsletter editions you may open that keep a copy of its photo, and says
when others do.

Gmail cuts an email off after 102 KB. An ordinary edition is 15 to 25 KB; about 40 stories in one edition can pass the limit in
some looks, and the checklist warns from 100 KB.

## Words from the email service

Codes such as `*|NAME|*`, `[[name]]`, `%%name%%` or `{{name}}` typed in a newsletter or in a story's title are shown with a
space inside them, so no email service fills them in.

**Studio picture** (while Studio is on): a design the person may open, in its wide shape, copied like a photo. It is listed once it
has been saved in Studio, which keeps a 1200-pixel JPEG of it. The words in the design are offered as its description. A later
change in Studio doesn't change an edition; choose the design again.

## Who can do it

The permission "Make email newsletters" (`newsletter.edit`): Administrators and Editors for every edition, Conference
communicators for their own group's. Custom roles can be given it on the Roles page.

## Not yet

Creating a draft in Mailchimp, Constant Contact and the like (#276).
