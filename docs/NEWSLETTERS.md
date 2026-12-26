# Email newsletter builder

Turned on under Features ("Email newsletter builder"); off by default. It is at `/admin/newsletters`. It is separate from
the newsletter **issues** (`/issues/`), which are unchanged; an edition may only note an issue number.

## Making an edition

1. Start an edition (for everyone, or for one group).
2. Add live stories from the list, by address, or with "Copy to newsletter" on Review, Content and Published. Add text,
   headings, buttons, quotes, video links, sponsors, social links, lines and pictures. Changing a story's words here never
   changes the story.
3. Choose a look under Design; write the subject line and preview text under Send.
4. Save, check the computer and phone previews and the "Before you use it" list, then "Copy the HTML" (or download it) and
   paste it into the email service.

**Nothing is sent from the site.** The HTML holds `{{unsubscribe_url}}` and `{{postal_address}}`: the email service must
fill them with its own unsubscribe link and postal address before anything goes out.

## Pictures

An edition uses its own copies of pictures (JPEG or PNG, at most 1200 pixels wide, without hidden information), in
`DATA_DIR/media/newsletters/`. They stay public while any edition mentions them, so an email already sent keeps its
pictures even when the story is later unpublished. Deleting the edition (or removing the block) closes the address, and an
unused copy is removed about a day later. They are part of the backup. Without JavaScript only a JPG or PNG can be used.

## Who can do it

The permission "Make email newsletters" (`newsletter.edit`): Administrators and Editors for every edition, Conference
communicators for their own group's. Custom roles can be given it on the Roles page.

## Not yet

Pictures made in Studio, and creating a draft in Mailchimp, Constant Contact and the like (#276).
