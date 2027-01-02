# Email newsletter builder

Turned on under Features ("Email newsletter builder"); off by default. It is at `/admin/newsletters`. It is separate from
the newsletter **issues** (`/issues/`), which are unchanged; an edition may only note an issue number.

## Making an edition

1. Start an edition (for everyone, or for one group).
2. Add live stories. "Find a story" and "Stories from" look at every story on the site and the list says how many it shows.
   You can also add one by its address, or with "Copy to newsletter" on Review and Published, or under "More" on Content. Add text,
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

## Newsletter services: a draft in Mailchimp and the like

The site can hand an edition to the service that sends your newsletter as a **draft**. It never sends or schedules
anything, and never reads or keeps your subscribers: you open the draft in the service, check it and send it there. You
can still use "Copy the HTML" instead, with these or any other service.

### Connecting (administrators, once)

Open **Newsletter services** (`/admin/newsletter-services`). Keys are stored encrypted and never shown again; saving or
removing one asks for your sign-in code or passkey again. Anything can instead be set in the server's environment, which
wins over the screen (the names are in brackets).

- **Mailchimp** (`MAILCHIMP_API_KEY`): in Mailchimp open your profile, Extras, API keys, and make a key. It ends with
  your data center, such as `-us21`. The audience in Mailchimp needs its postal address filled in, and the sending domain
  verified.
- **Constant Contact** (`CONSTANTCONTACT_CLIENT_ID`, `CONSTANTCONTACT_CLIENT_SECRET`):
  1. At the Constant Contact developer portal, make an application that uses the server (authorization code) flow with
     rotating refresh tokens.
  2. Copy the redirect address shown on the screen here into the application, exactly. It is your site's address followed
     by `/admin/newsletter-services/constant-contact/callback`.
  3. Save the API key and client secret here, then choose "Connect to Constant Contact" and sign in.
  Verify the sender address in Constant Contact. If the sign-in ends (a long gap or a revoked access), connect again.
- **Brevo** (`BREVO_API_KEY`, `BREVO_POSTAL_ADDRESS`): in Brevo open SMTP & API, API keys. Verify a sender. Brevo has no
  field for your postal address, so enter it here.
- **Kit** (`KIT_API_KEY`): in Kit open Settings, Developer, and make a version 4 API key. The sender is a sending address of
  the account. Kit adds your address from the account.
- **Resend Broadcasts** (`RESEND_BROADCASTS_API_KEY`, `RESEND_BROADCASTS_FROM`, `RESEND_BROADCASTS_POSTAL_ADDRESS`):
  make an API key with full access, verify your domain, and enter the sender (`Name <news@example.org>`) and your postal
  address here. This key is separate from the one used for the site's own emails.

Then choose "Check the connection".

A new key, or a new sign-in, for the **same** account changes nothing else. If it opens **another** account, or a service
is disconnected, the choices made for it are marked "Choose again" and its drafts can no longer be updated from here:
another account may use the same numbers for other people's lists and emails. Resend gives no way to tell two accounts
apart, so after any new Resend key you choose again.

**Amazon SES, Microsoft 365 and Google** can send the site's own notices, but not a newsletter from here: they have no
draft to hand over and no unsubscribe handling for one, and their rules are against bulk mail sent this way. Use "Copy the
HTML" with a newsletter service instead.

### Choosing

Under "Choose", pick the service, the audience and the sender by name, as the default for every edition and, with
conferences on, for a conference that uses something else. An audience or sender that is later removed in the service is
said, and nothing is changed until you choose another. The same goes for one that has another name now: no draft is made
until an administrator has looked and chosen again.

### Making a draft

Under Send, "Create a draft in <service>" saves the edition, checks it (a subject line, at least one block, working
links), shows the audience and sender and asks once. After that the page shows who made the draft, when, and a link to
open it. "Update the draft" replaces the same draft with the saved edition (changes made to it in the service are lost);
"Make a new one" makes another. A draft already sent or scheduled is never changed, nor one whose name in the service no longer ends with the edition's
reference, so leave that part of the name there. If the choice, the edition or your rights change after you were asked,
nothing is made and the page says why. An update that stops half way is called "partly updated": press "Update the draft"
again. The unsubscribe link and postal
address become that service's own fields; Constant Contact adds its own footer with both, so look for its unsubscribe link before
you send. Constant Contact may not take an email over about 150 KB; the page warns you before.

If the service does not answer clearly, the draft may or may not exist. The site never tries again by itself: it looks for
the draft by the edition's reference (`IMC-` and eight characters, at the end of the draft's name), or asks you to look in
the service and say so before making another. A site that is not on a public `https` address is told its pictures will
not show in the email.

Who can do it: "Connect newsletter services" (`newsletter.connect`) is administrators only. "Make drafts in a newsletter service"
(`newsletter.draft`) is for Administrators and Editors for every edition and Conference communicators for their own
group's.

### Not checked against the real services

The connections follow each service's published documentation and are tested against a stand-in. Nobody has yet made a
draft in a real account. The first time, with each service:

1. Open the draft in the service and check the sender and the audience (in Kit, "everyone" sends to all subscribers).
2. Check that the postal address and the unsubscribe link show. **An email without an unsubscribe link must never go
   out.** For Constant Contact do this every time: its documentation does not say for certain that it adds its own link to
   an email made this way.
3. In Kit, check that there are not two footers, the edition's and Kit's own. If there are, remove one there.
4. Send yourself a test from the service, and open the unsubscribe link in it, before you send to everyone.
