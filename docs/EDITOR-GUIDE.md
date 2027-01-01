# Editor dashboard guide

Everything an editor or administrator does at `/admin`. Sign-in details are in [SIGN-IN.md](SIGN-IN.md).

## Roles

| Role | Can do |
| --- | --- |
| **Administrator** | Everything, including accounts, the audit log, backups and the site settings. |
| **Editor** | All drafts and published stories: edit, publish, schedule, reject, unpublish, bulk actions. |
| **Section editor** | The same, without Featured, for drafts and stories whose **primary** section is one of theirs; Contributor rights on drafts they started in other sections. |
| **Contributor** | Start a story, announcement or event; edit, preview, add photos to and restore revisions of the drafts they started; choose from and add to the [photo library](#photo-library); manage My account. |

A Contributor (for example a church, school or club leader) cannot publish, schedule, reject, unpublish, set **Featured** or a newsletter issue, use bulk actions, or open anyone else's drafts, photos or revisions, and never sees submitter contact details, AI agent notes or internal reject notes. Their lists, counts and search cover only their own drafts, and they get no emails about new submissions. A draft of theirs is read only while it waits for review or is approved ([How review works](#how-review-works)) or an editor has it scheduled, and once it has been published they no longer see it. An administrator sets the role when inviting or under **People, Manage, Change role or sections**; it applies on that person's next click. A schedule set by someone who later becomes a Contributor does not run: the draft shows why, and an editor schedules it again.

### Section editors

An administrator picks **Section editor** and ticks at least one section, when inviting or later under **People, Manage, Change role or sections**. Sections can be changed at any time and apply on the person's next click; the dashboard says which sections they hold.

- They review, edit, publish, schedule, reject and unpublish items whose primary section is theirs, on their own, with no final approval. They see submitter contact details and notes on those drafts only, and get new-submission emails only for them.
- Being listed in their section only as an additional section gives no access.
- Moving a draft to another primary section needs both sections to be theirs. A draft they started themselves may move anywhere, but they can publish it only when it is in one of their sections; while someone has it scheduled, it can move only between their sections.
- They add and remove only their own additional sections; other sections already set are kept.
- They cannot set or clear **Featured**. Once a story has been published, their publish keeps the story's own Featured setting, even if it has since been taken off the site; if the draft says otherwise, the Publish tab and the result say so, and an Editor makes the change (publish the draft, or Published, Edit fields). Only a story published for the first time uses the draft's setting. An Editor who changes Featured on the draft of a story that is off the site changes the story at once; on a live story the change waits until it is published.
- If they lose a section, what they scheduled there stops, and the draft says why.
- A scheduled publish also stops if the last person to change the draft could not publish it where it is now, for example an Editor who has since been made a Contributor. Review the draft and schedule it again. A disabled account alone does not stop it.
- If no section is left (for example, a section was retired), they have Contributor rights only.

**Before rolling back** to an older version of the site, disable every Contributor and Section editor account (People, Manage, Disable). An older version may not know the role and would treat them as full Editors.

## Conferences or groups

For a union or another organization that runs one site for several conferences. It is off until an administrator turns on **Conferences or groups** under **Features**. Turned off, nothing about it shows anywhere, and what was tagged is kept.

Under **Settings, Your organization** (or the menu item named after your word), set **What you call one** (Conference, Region, Campus and so on) and its plural, then use **Add one**. The list starts empty. A name can change and the order can change at any time. One that is in use can be **retired** (it is no longer offered and gives nobody any rights, but stays on what has it); only an unused one can be removed.

- Each story, event and announcement may belong to one. Choose it in the editor under **Story settings, Section and placement**, or for many at once with **Edit fields**. The lists, Review and the calendar can be filtered by it. Readers see its name as a small label beside the section.
- **Conference communicator** (the role uses your word) does for their own conference's items what a Section editor does for a section: review, edit, publish, schedule, reject and unpublish, with submitter contact details for those items only. Tick at least one conference on their entry under **People**. Sections make no difference to them.
- Items with no conference are not theirs, except their own unpublished drafts. A draft they start is put in their conference when they have only one.
- Moving an item to another conference needs rights in both, and takes back an approval.
- Public submissions arrive with no conference, so an Editor gives them one. The AI agent may set it on its own drafts. IMConnected Studio does not set it and leaves it as it is.
- While the feature is off, or their conference is retired, they have Contributor rights only.
- Retiring a conference, or using it again, changes what its people may do. Someone who keeps this list without being an administrator can't do it for their own conference, or for one whose people hold more than they do.

### Their pages on the site

Each one with at least one published story has a page, `/groups/<name>/`, with what is coming up first and then everything else, and `/groups/` lists them all. The addresses start with `/groups/` whatever word you use. A retired one keeps its page while it has stories. Press **View page** on the screen above to see one. The name on a story leads there. Cards show the name as text.

Nothing in the menu leads to these pages until you add one under **Website menu**, such as `/groups/`. A link to a page with no stories yet is not shown to visitors.

To let readers narrow a section to one conference, tick **Let readers filter section pages** and press **Save**. It is off until you do.

## Stories in more than one language

Off until an administrator turns on **Languages** under **Features**. Then choose the site's main language and the others under **Settings, Your organization, Languages**. Menus, buttons and emails are not translated.

In a story's editor, **Languages** says what language it is in and shows its other versions. To translate one, choose a language under **Make a version in** and press **Make the version**: you get a copy to translate, publish it as usual, and readers of either story see **Read this in**. A translation made by a machine (tick **This was translated by a machine**; the AI agent's translations are marked for you) cannot be published until an editor presses **I have checked this translation**. [More](LANGUAGES.md).

## Roles and People

The four roles above come with the site. An administrator, or anyone given **Roles**, can also make their own at **People, Roles** (`/admin/roles`).

- **Add a role** starts with what a Contributor has. **Copy**, **Rename** and **Delete role** are on the role itself. The built-in roles can't be renamed or deleted. Deleting a role first shows who will become a Contributor.
- Tick what the role may do. For drafts and stories, the menu chooses how far it reaches: **Everything**, **Their sections** or **Only their own**. **What their menu shows** and **What they can do** change as you choose (without JavaScript, press **Preview** or save).
- Administrator always has every permission and can't be edited. **Connections** (keys for email and other services) is for administrators only.
- You can only give or take away what you hold yourself. A refusal names the permissions you are missing.
- **See the dashboard as this role** shows the menu and pages as that role would see them. It is read only: nothing can be saved there, and you never see anything you couldn't open yourself (so a role that does more than you do shows only the part you share). Pick sections for a role that works in sections. Every page says so and has **Stop seeing as**. It also ends after 30 minutes and when you sign out. Some screens, such as previews, the page editor, the new story editor and bulk actions, don't open in this view. A tab left open from this view can't save anything after it ends: open the page again.

On **People**:

- Search by name and filter by role, account state, section and two-step sign-in. Each person shows their role, sections, extras, sign-in methods, two-step status and last sign-in.
- **Change several people at once:** tick people, choose a role (or keep each one's) and sections, and confirm. Each person is checked and recorded separately, and the page lists what happened to each. At most 50.
- **Extras** (under **Manage**) give one person a permission their role lacks, or take one away, with an optional last day (it ends at midnight Central Time after that day).
- A person can be given sections when their role works in sections or an extra of theirs does.
- You can manage only people who hold nothing you don't hold yourself. Note that a Contributor holds Calendar and Photo library.
- Changes need your second step, as before.

## Signing in and your devices

**My account** shows where you are signed in ("Your devices") and your last 20 sign-ins. Sign out any device you don't recognize, then change your password.

Administrators have two more tools. **Sign-in and security** chooses the ways to sign in, how long a sign-in lasts, which email domains may be invited, and can sign everyone out; [SIGN-IN.md](SIGN-IN.md) explains each. On **People**, "Sign out everywhere" signs one person out, and "Pause account" stops someone signing in until a date (for leave, say). A pause ends by itself. If a paused person had work assigned or a publish scheduled, give it to someone else: a publish that comes due during the pause does not run, then or later.

## Sections and categories

Administrators change these at **Site, Sections** (`/admin/sections`). Nothing changes on the website until you choose **Review changes**, read the list, and choose **Save these changes**.

- **What you can change:** each section's name, short name (used in the home page's section list), description, the order, whether the public can submit to it, and its categories.
- **Adding a section.** **Add a section** asks for its name, description, web address (left empty, it is made from the name), categories, whether every story needs one, and whether the public can submit to it. The next screen shows what will be made; change the address there if you like, then **Add this section**. The address is fixed from then on. There can be at most 12 sections.
- **A new section works at once:** its page, the editor, home page rails, the submit form, search, feeds, section editors and the AI agent. With no stories yet its page says so, and the home page does not offer it. A website menu you have saved does not change: add the link at **Website menu**. A saved menu holds 12 links. With more sections than fit, **Restore default menu** keeps the four original sections and as many added ones as there is room for, and names the ones left out; until a menu is saved, the public site shows them all. It has the ordinary label color, even with section accents on. Without JavaScript the public submit form offers only the four original sections.
- **Retiring a section** (**Retire this section**, on sections you added). Choose the section that takes its place and **Show what will move**: the stories and drafts, saved versions in History, scheduled publishes (and any that will stop), home page rails, section editors, menu links and categories. Where the new section needs a category, choose one for each old one. If anything changes before you confirm, you are shown the list again. **It cannot be undone**, and the address is never used again.
- After retiring: old addresses lead to the replacement, and anything still sending the old section (an old browser tab, Studio, the agent, an old draft version) is filed under it. Stories keep their dates and places. **Section editors are not given the replacement**; add it at **People** for anyone who should have it. News, Features, Youth & Pathfinders and Kids can be renamed but not retired.
- **What never changes:** web addresses. News stays at `/news/` whatever you call it. A new category gets its address from its name when first saved, and keeps it through later renames.
- **Categories** are hidden, never removed. A hidden category is not offered for new stories; stories that already have it keep it, keep their page, and can still be edited. News and Youth stories always have a category, so each needs at least one that is not hidden. A category you add to Features or Kids is optional. For a section you add, you decide when you make it.
- **At least one section** must stay open to the public. A closed section disappears from the submit form; editors can still use it.
- **What does not follow:** a website menu you have saved keeps its own wording and order (change it at **Website menu**). Built-in headings such as "All news" switch to plain wording once a section is renamed.
- If someone else saved while you were typing, you are told and nothing is saved; what you typed stays on the page.
- The submit page is built ahead of time. With JavaScript it picks up your changes as it loads and keeps what the person has typed. Without JavaScript it shows the original names, and the server explains if a choice is no longer offered.

## Organization details

Administrators set who the site belongs to at **Organization** (Settings, then Your organization): the site name, tagline, description, publisher and its web address, contact email, time zone, what you call a place (for example "Church" and "Churches", or "School" and "Schools"), the area you serve, and what your organization is called. Saving changes the public site and the dashboard straight away.

- Words you have written yourself on **Header and footer** or in the **Website menu** stay as they are. Wording that was never changed follows the new name.
- **Time zone** decides what day it is (events, the home page, due dates, the calendar) and the clock times shown. A scheduled publish still happens at the same moment, so its clock time looks different. Dates of events, stories and due dates do not move. Quiet hours and the daily summary follow the new zone.
- **What a place is called** changes labels only. Web addresses such as `/churches/` stay the same.
- **Area served** (at first "Iowa and Missouri") is used in the home page's count line, on the search and announcements pages and as the header's edition label. Leave it empty to name no area. The tagline and description are separate boxes above.
- **What the organization is called** (at first "conference") is what the site's own sentences call you, such as "union", "school" or "magazine". It never changes text a person typed.
- Section and category names, such as the News category "Conference", are changed at **Sections**. A section description follows your word for the organization until you write your own there.
- A sender or reply address set on the server still wins over the contact email.
- The logo picture and the site icon are not changed here.

## Style guide

Optional, and off until an administrator turns it on at **Style guide** (Settings, then Brand and style guide).

- **What is in it.** The colors and lettering the site uses now, each with its measured contrast and plain advice, which fill themselves in; and written parts for logo use, voice, names and titles, dates and numbers, photos and social media. Each starts with a short suggestion you can change. Write plain text: a blank line starts a paragraph, and lines starting with "- " or "1. " make a list. An empty box is left out.
- **Who sees it.** While it is on, everyone who signs in can read it (**Open the style guide**), print it, or **Save a copy**: one file that opens in any browser. "Anyone with the link can read the guide" also shows it at `/style-guide/`, without the wording list. Nothing links to that page by itself, and search engines are asked not to list it.
- **Preferred wording.** Lines of "Write this / Instead of", with an optional reason. While you edit a draft (either editor, or Review), **Wording suggestions** lists the words found: under the story in the classic editor, under Details in the new editor, beside the checks in Review. **Show** takes you to the word. **Replace** changes that one word, and undo works; in Review, press **Save words** afterwards. Where changing it by itself is not safe (a story built from parts in Review, for example) there is only Show. Nothing is ever changed or blocked on its own. Words inside links, quotations and the names of people and churches that have a page are left alone.
- **Your AI agent** can read the voice, names, dates, photo and wording rules while the guide is on. It can't change them.

## Features: turning parts on or off

Administrators open **Features** (Settings, or the Site menu) and untick what the site does not need: announcements, events, the public submission form, Listen, churches and schools, topics and series, the editorial calendar and newsletter issues. Press **Save**; it applies at once.

- **Off hides it everywhere:** its pages (they show "page not found"), links, menu items, dashboard screens, editor fields and help. **Nothing is deleted.** Tick it again and everything comes back as it was.
- With announcements or events off, those items leave the site. They stay in **Content** and **Published**, marked "(turned off)". You can still unpublish or reject them, but not edit or publish them. A scheduled one stops and is listed under "Needs your attention"; schedule it again after turning the type back on.
- With the public form off, nobody can send anything in through the website.
- Links to a hidden part that you typed into the text of a story or page are not changed; they lead to "page not found" until you turn it on.

## Videos, podcasts, photo galleries and live streams

An administrator turns each of these on under **Features**. They start off, so nothing changes until then. After that they are in the **New** list and in the **Type** control at the top of a story's details. An item has one type; choosing another one removes the event details (you are asked first).

- **Video:** add the video with the **Video** module (a YouTube or Vimeo link, or a short uploaded clip). It is shown under the headline.
- **Podcast or audio:** add the recording with the **Audio** module (upload it or link to it). It is shown under the headline.
- **Photo gallery:** upload at least two photos and write a caption under each. They are shown large, in their order, and each can be opened full size.
- **Live stream:** fill in the **Start time** (the organization's time) and the **Watch link** from YouTube or Vimeo; an **End time** is optional. Before it starts the page says when it begins. After that the same page has the player: “Live now” until the end time, then the recording. With no end time it only says when the stream began, because the site can’t know whether it is still going on. Nothing loads from the video site until a reader presses play. It is also on the Calendar.

- **Document:** a PDF such as a bulletin, a form or a report. Give it a title and a summary, then choose the file under **Settings**, **Document** and press **Upload document** (up to 15 MB, 150 MB a day each, 2 GB in all). A main photo, if you add one, is its cover. Readers see the size and can **Open** or **Download** it. No story text is needed. Uploading again replaces the file; the site keeps the old one until you publish the change, and the old address then stops working.

  **Read the PDF before you publish it.** The site removes the file's author, program and date details. It cannot remove what is on the pages, comments and the names on them, filled-in form boxes, bookmarks, or earlier versions of pages saved inside the file. If any of that should stay private, print the document to a new PDF first. A PDF with a password, scripts or attached files is refused, and so is one whose details can't be removed safely; printing it to a new PDF usually fixes this.

An item without its media can't be published, and the message says where to add it. Lists, **Content** and **Published** can be filtered by type. Turning a type off hides its items everywhere and deletes nothing.

## Podcast feed

A podcast feed is an address that Apple Podcasts, Spotify and other apps follow. It is off until an administrator turns on **Podcast feed** and **Podcast or audio** under **Features** and fills in **Podcast feed** (Settings, or the Site menu): show title, description, a square picture (JPEG or PNG, 1400 to 3000 pixels), language, category, contact name and email, and whether the show has explicit content. **The contact name and email become public** in the feed, and podcast services use the address to check who owns the show, so use an office address. Until everything is filled in, the screen says what is missing and the feed address shows "Not found".

The feed lists published **Podcast or audio** items with an **uploaded** recording (a link to a recording elsewhere is not included), the first recording of each item. On the item, **Settings**, **Podcast episode** has the season, episode number and length. The length is measured for you where possible; type it (minutes:seconds) if it is not.

Once the screen says the feed is open, copy its address into Apple Podcasts Connect and Spotify for Creators. That is a one-time step a person does at each service. Editing an episode does not make it new to listeners. Unpublishing it removes it from the feed and stops its file.

## Search: helping readers find stories

Administrators (and anyone whose role has **Reader search**) open it at **Settings, Google and search** (`/admin/search`).

- **Forgive typing mistakes** (on at first). Readers' words are always searched as typed first. Only when that finds nothing, a likely word from the published stories is tried, and the search page says "Showing results for “garden” instead of “gardn”" with a link to search the exact words. Words from drafts and unpublished stories are never suggested.
- **Words that mean the same.** List 2 to 10 words or short phrases (up to 4 words and 40 characters each), for example `kids, children`. Searching one also finds the others; stories with the reader's own word come first. Up to 100 groups.
- **Show a story first.** Choose the words and a story on the site. When a reader searches exactly those words, that story leads the results. While the story is off the site it is left out. Up to 100.
- **Keep searches that found nothing** (off at first). Only the words, how many times, and the first and last day are kept, for up to 90 days and 500 different searches; nothing about who searched. Anything that looks like an email address, phone number, long number or web address is never kept, nor are searches over 60 characters or 6 words. Readers may still type someone's name, so look through the list now and then. From a row you can add a same-meaning word or a story to show first, remove it, or remove the whole list. Turning it off keeps what is there.
- **Try it** searches as a reader would. Nothing you try is kept.

On the public search page, readers can also choose one section.

## Google and sharing

**For one story.** Open it and find **Search and sharing** under the Settings tab (in the new editor, under Details). Everything there is optional.

- **Words people would search for** is a private note for your team. Readers never see it. The advice below uses it.
- **Title in search results** and **Summary in search results** replace the headline and summary in search results and shared links. Left empty, the headline and summary are used.
- The two previews show roughly how it may look. Google and other sites decide what they show.
- **Search check** is advice only. It never stops you publishing and cannot promise a place in search results.

**For the whole site: Settings, Google and sharing.** Administrators have this screen, and can give it to another role.

- Choose whether AI companies may use public pages to train their models, and whether AI search tools may find the site. Both are written into `robots.txt`, which is a request that well-behaved crawlers follow, not a lock.
- The site keeps two lists of its pages for search engines: `/sitemap.xml` (everything public) and `/news-sitemap.xml` (stories first published in the last two days). Only what readers can see is listed.
- A person with access to your Google account can give the sitemap to Google Search Console. The steps are on the screen. The site never sends anything to Google itself.

## Publishing rules

Administrators can set rules under **Settings, Publishing, Publishing rules**. All are off until you turn them on. Unpublishing and rejecting are never held back.

- **A second person must approve.** Nobody can publish or schedule a draft that only they changed since it was last on the site. Another person who may publish it presses **Approve** first, and the approval ends when the words or photos change. A form, agent or Studio story that you publish without changing it needs no one else: you are the second person. Administrators are not exempt. If someone else scheduled your draft and you change it afterwards, it won't publish until they approve it again. Studio can't publish directly while this is on, and live stories can't be bulk edited. Two things it doesn't cover: the text of a public correction, and words someone sends in through the public form and then publishes themselves.
- **Required before publishing:** a summary, a description for every photo (pictures written in the text too), a transcript for every recording and uploaded video (silent loops don't need one). Announcements and events can be left out of the summary rule. An author is always required.
- **Ask before publishing:** Publish shows what will happen and asks once more.

What is missing shows on the editor's Publish tab, in Review and in bulk lists. A scheduled story that no longer meets a rule is not published: it says why on Home and on the story. The second-person rule needs two people who can publish; if only one is left, an administrator can turn it off.

## Old links: forwarding old addresses

Administrators open **Old links** (Settings, **Google and search**, or the Site menu) to send an old address to a new one, so links in old newsletters, bulletins and search results still work. A custom role can also be given **Old links**.

- **A page that exists is always shown.** A forward only works where a reader would otherwise see "We couldn't find that page". If you forward an address that has a page, it is saved and waits.
- **Add a forward:** put the **Old address** (the part after the site's name, such as `/camp-2024`) and the **New address** (a page here, or a full `https://` address). Choose **Permanent** (the page has moved for good) or **Temporary**. Readers may keep a forward for up to five minutes after you change it.
- **A whole folder:** `/old-news/*` covers every address inside `/old-news/` (not `/old-news` itself). Send them all to one page, or to `/news/*` to keep the rest of each address. A single address wins over a folder, and the longest folder wins.
- Capital letters and a slash at the end make no difference. What follows `?` is carried along to pages on this site, not to other sites.
- One step only: you can't forward to an address that is forwarded or that sends readers on. Use the final address. (An import checks the other forwards and moved sections, but not a page or topic that has itself moved.)
- **Try an address** says what a reader who is not signed in would get.
- **Import from a file:** a CSV with the columns `old,new` (a third column may say `permanent` or `temporary`), or one "old new" pair per line, at most 1 MB and 5,000 rows. You see what will be added, changed, skipped and refused, then confirm. **Download the list (CSV)** gives the whole list back. At most 10,000 forwards.
- **Missed addresses** is off until you press **Start keeping them**. It keeps only the address, how often and the first and last day (never who asked), at most 500 for 90 days, and leaves out robots' probes and anything that looks like an email address, a phone number or a personal code (most of them; a short one can slip through). **Forward it** fills in the form.
- Forwards never apply to the dashboard, the APIs or files.

## Site check: things to fix

**Site check** (Settings, **Backups and upkeep**, or the Site menu) lists what could trip up a reader on the live site, with a button beside each line. Administrators and Editors have it; a custom role can be given it. You see only what you can fix yourself.

- It lists **photos with no description**, **stories with no author**, **past events still featured**, **broken links** inside this site (in stories, pages, the website menu, header and footer), **large photos** (over 3 MB) and, for those who manage backups, **backups that are off or failing**.
- **Open** takes you to the place to fix it. For a story it opens an editable draft: fix it and publish, and the line leaves the list.
- **Forward it** (for those who have Old links) sends the broken address somewhere else instead.
- Links to other websites are not checked. The list is made again when something on the site changes, and every minute. Drafts are not checked, and neither is the size of photos on simple pages.

## Appearance: color themes

Administrators only, under **Site → Appearance**.

- **Color theme.** *Current* (teal and mint, the default), *Wheat* (a warm, muted gold), *Cedar* (deep evergreen and sage) or *Brick* (soft red clay). A theme changes accents only: links, buttons, labels, soft backgrounds and lines. Navy, the logo, the typefaces and this dashboard stay the same. There is no color picker, so text stays readable.
- **Section accents.** Off by default. When on, each section's labels and section page get their own color (News blue, Features plum, Youth & Pathfinders rust, Kids green), the same under every theme. The section's name is always written out too.
- **Preview** opens the home page, or a story you choose, in a new tab with your unsaved choice. Only you see it.
- **Save appearance** changes the public site from the next page view (a reader's browser may keep a page for a few minutes). If someone else saved first, nothing is saved and you are shown their choice.

Printed pages stay black on white. Emails to editors and submitters keep their own colors.

## Movement on the public site

Pages cross-fade, a story card's photo can grow into the story, sections rise gently as you scroll, and buttons and cards respond to touch. There is nothing for editors to set. Readers who turn on "reduce motion" on their device see none of it, and printed pages are not affected. A flyer or a very differently shaped photo simply cross-fades.

On a story page: a thin line at the top of the window shows how far through the text the reader is (longer stories only); a photo grows from its place when opened and goes back when closed; the carousel shows the reader's place with a mark beside "2 of 6" and never moves by itself; pull quotes, fact boxes and timeline entries rise into place the first time they are scrolled to; and the Feature design's opening photo settles once. There is nothing to set for any of these, and none of them shows in the dashboard's previews, with "reduce motion", or on paper.

## The new dashboard (you can try it)

At the bottom of the menu, choose **Try the new dashboard**. It is your own choice: nobody else's screen changes, and it follows your account to your phone. **Back to the current dashboard** is in the same place. Nothing about your drafts or what you may do changes either way.

- **Home** shows what needs you first (a scheduled publish that failed, changes asked for), the next draft to check (the one waiting longest), what is scheduled in the next 7 days, upcoming events, your unfinished drafts and My work.
- **The menu** is Home, Review, Content, Calendar, Photos, Newsletter and Settings. You see only what you can open. **Review** shows what is waiting for you, one draft at a time (below); **Content** is one list of everything (below). **Settings** is one page listing the settings screens you may open.
- **New** starts a story, announcement or event, and leads to Pages and the photo library if you may use them.
- **On a phone or tablet**, or in a zoomed-in window, there is a bar along the bottom: Home, Review, New, Content and More. More holds the whole menu. If you don't review, Photos or Calendar takes Review's place. In the story editor the bar is a small row at the top, so it never covers your text.

### Content: one list of everything

Stories, announcements and events, drafts and published, are in one list, one line each. A published story with an edit not yet published is one line, marked **Published, with changes waiting**. You see what you could see in the Drafts and Published lists before, and nothing more.

- **The two rows of tabs** choose the type (All, Stories, Announcements, Events) and the status (All, Needs review, Drafts, Scheduled, Published, Rejected). Each shows how many there are. All leaves out rejected drafts; they have their own tab.
- **Search** looks in titles, churches, authors and text. **Filters** opens section, category, issue, year, source, assigned, due date, featured, sort order and page size. **Clear** puts them back.
- **Each line** has one button: **Review**, **Continue**, **Edit** (a published story) or **View**.
- **Ticking** several lines and choosing an action takes you to the same confirmation page as before. Where the ticked lines are a mix, each button says how many it fits (for example "Publish drafts (2 of 3)"), and the next page names what was left out.

The Drafts, Announcements, Events and Published lists are still at their old addresses.

### Review: one draft after another

**Review** (also **Start reviewing** on Home) shows the draft that has waited longest, with the rest in a list beside it. On a phone, **Queue** shows that list.

- **Fix words here:** type on the headline, the summary and the story itself (paragraphs and headings with a dashed edge), and describe any photo that needs it. **Save words** saves them. Lists, quotes and photo lines are changed under **Change the words as text**. Stories built from modules, and photos, section and author, are changed in the full editor (**Open the full editor**).
- **Before publishing** lists what is missing, in plain words. Each line takes you to it.
- **Publishing takes two presses:** **Publish**, then **Yes, publish now**. What you typed is saved first. For a story already on the site this publishes without a note; to add **Updated** or **Correction**, use the full editor.
- **Schedule**, **Ask for changes** (with a note), **Approve** and **Reject** work as in the editor. After one, the next draft opens and a line says what happened, with a link. **Skip** moves on and does nothing.
- **Undo** is offered only after scheduling (it removes the publish time). A rejected draft is restored from its own page. Nothing else can be taken back from here.
- **If someone else is on the same draft**, their name shows. If they save or finish it first, nothing of theirs is overwritten: you are told who it was, and what you typed is shown so you can copy it.

### Search and Help

**Search** (at the top, also in **More** on a phone, or Ctrl+K, Command+K on a Mac) finds stories, announcements and events, screens, settings and things to start. Type a few words; the arrow keys move through the results, Enter opens the first and Escape closes. It shows only what you can open, and only titles. In the story and page editors, Ctrl+K inside the words still adds a link.

**Help** (beside Search) has short guides in plain words. Search them, or read the one for the screen you are on, which comes first. **Take me there** goes to the right screen. **Show me around** is a short tour of the menu, New, Review, Content and Help. It starts only when you press it, and Escape or **Skip the tour** ends it.

**Dark mode.** On the new dashboard you can choose Device (follows your phone or computer; this is what you have until you choose), Light or Dark, under your name at the bottom of the menu or in **My account**. The choice is yours alone and follows your account. The story you are writing, previews and photos keep the website's own light colors.

## How review works

Each open draft has a review step, shown at the top of the editor and in the lists:

| Step | What it means |
| --- | --- |
| **Draft** | Someone is still writing it. |
| **Waiting for review** | It has been sent to the editors. New submissions from the public form and the AI agent start here. |
| **Changes requested** | An editor sent it back with a note about what to fix. |
| **Approved** | An editor has checked this exact version. It is **not** published yet. |

**If you write drafts (Contributor, or a section editor outside your sections):**

1. Write your draft, then press **Submit for review** and confirm. If something is missing (a title, your name, the text), the page lists it. Your work is saved either way.
2. While it is waiting or approved you can read it but not change it. To fix something, press **Withdraw from review**, edit, and submit again. You cannot withdraw a draft that an editor has scheduled.
3. Before you submit, the draft lists anything still missing.
4. If an editor asks for changes, their note is at the top of the draft. Make the changes and press **Submit again for review**.

**If you publish (Editor, Administrator, section editor in your sections):**

- Open the **Publish** tab. **Approve** records that you checked the draft. **Request changes** sends it back with your note (required). Requesting changes on a scheduled draft also removes the schedule.
- A draft from the public form or the AI agent has no writer who can resubmit it: after **Request changes**, edit it yourself, then publish it or **Put back in review**. On your own draft, **Send for review** asks a colleague to look.
- A story the AI agent reopens waits for review; one you reopen starts as Draft.
- Approving is optional. You can always edit and publish directly, and your edits keep the step. Approving never publishes or schedules.
- Moving an approved draft to another section, or a change by someone who cannot publish it, returns it to **Waiting for review**.
- To see what is waiting, use **Review step** above the drafts list.

## Photo library

**Unpublishing closes a story's photos too.** Within 5 minutes their web addresses stop opening for readers, including from older newsletters. Copies that people, browsers or email services already saved can last longer: unpublishing cannot take those back. Editors still see them in the dashboard, and publishing again brings them back at the same addresses.

**Hidden details are removed from photos.** A phone photo often records where it was taken. IMConnected removes that, and the other hidden details, from every photo. The picture itself is not changed. One exception: some phones add an extra layer that makes a photo brighter on HDR screens (an "HDR gain map"). It is removed too, so on those screens the photo looks less bright than on the phone. If a photo is refused because the details could not be removed, open it, save a new copy, and add that.

**Photo library** in the menu shows the photos of published stories and the photos people have added to the library, so a picture can be used again without finding the file.

- **What is listed.** Photos of stories that are on the site, and library uploads (less any that have been [stopped](#stop-offering-a-photo)). Photos in drafts, in submissions from the public, in unpublished stories and newsletter covers are never listed. When a story is unpublished its photos leave the library, unless another published story uses them or they were uploaded to it. A photo used by several stories appears once; **Details** lists the stories.
- **Finding one.** Search looks in the description, caption, photo credit and story title. You can show only uploads or only photos from published stories, find photos missing a description, and sort by newest, oldest or most used.
- **Using one in a story.** Open the story and press **Choose from library** under Photos (what you have typed is saved first), then **Add this photo**. The story gets its own copy with the library's description and caption, so check that they fit this story. The photo credit is copied only when the story has none; if it already has a different one, the editor tells you the library's so you can add it. Crop and focus start at the default. Changing the copy never changes the library or another story. The usual limits apply (6 photos, 10 MB each).
- **Adding a photo.** **Add a photo to the library**: one picture at a time, with a description (needed) and, if you like, a credit and caption. Everyone who can sign in to the dashboard can see it; the public cannot until it is used in a published story. Adding a picture that was already uploaded changes nothing. If it is one a published story shows, it is now kept in the library: the story’s words are shown while it is published, and afterwards only the words you typed. Pictures over 30,000 pixels on a side or 400 megapixels are refused. Each person can add up to 50 photos a day and 2 GB in all, and the whole library holds 10 GB.
- **Changing details** (Editors and administrators): under **Details**. They are the starting words for the next story that uses the photo; published stories and drafts do not change.
- **Deleting** (Editors and administrators): only a photo that was uploaded to the library and that no story (on the site or not) and no draft holding a library copy uses. You are asked to confirm, and it cannot be undone. When something does use it, **Details** lists it with links. Photos that belong to published stories are not deleted here.

### Stop offering a photo

Editors and administrators can press **Stop offering this photo** under **Details**, and confirm. It works while the photo is on a published story, and **Offer again** undoes it.

- The photo disappears from the library and from **Choose from library** for everyone else, and nobody can add it to the library again (they are told an editor removed it). Editors and administrators find it under **Show: Hidden photos**.
- **Hiding does not unpublish anything.** Published stories still show the photo.
- **Drafts that already hold a copy keep it**, and can publish it.
- Uploading the same picture straight into a story is a separate copy and is not stopped; a different copy of a picture (resized, re-saved or cropped) is a different file and is not recognised.

#### If someone withdraws consent for a photo

**Do steps 1 and 2 before you unpublish the story.** Once no published story shows the photo, the library may no longer list it, and then it can't be blocked here.

1. Open **Photo library**, find the photo (search the description, caption or story title) and open **Details**.
2. Press **Stop offering this photo** and confirm.
3. Under **Where it is used**, open each published story. Remove or replace the photo (**Edit this story**, then publish the changes), or unpublish the story.
4. Open each story and draft listed there and delete or replace the photo, so it cannot be published again from them. An unpublished story stays listed under **Where it is used** even after that. That is fine: the photo is blocked and no longer in its draft.
5. Check for resized or re-saved versions of the same picture and do the same for each.
6. If it was uploaded to the library and nothing is listed any more, **Delete from the library** removes the file; it stays blocked.
7. **These steps do not erase the picture file a published story made.** Once no live story shows it, unpublishing closes its web address within 5 minutes (copies already saved can last longer). A photo only *replaced* on a story that is still published keeps its old address (a sent newsletter may use it): unpublish the story if that must close. The file may also be in older nightly backups and in copies people or email services already saved. If it must be erased, tell an administrator.

## Authors

**Authors** in the menu (Editors and administrators) gives a regular writer a page listing their stories. A profile is **not an account**: making one gives nobody a sign-in, and no email address is ever shown.

- **Only the name is needed.** Title, short bio (plain text) and photo are optional. A photo needs a description. It is shown whole, never cropped, and location and camera details are removed from the file. For a volunteer or a young person, add only what they (or a parent) have agreed to.
- **Nothing is public** until you tick **Show this profile to readers** *and* a live story links to it. Then the name, title, bio, photo, its description and the linked stories are public at `/authors/<address>/`. Untick the box to hide it again: the page and photo disappear and bylines become plain text.
- **In the story editor** (Settings, Byline and date), start typing the author and choose a suggestion, or pick from **Author profile**. The name you type is what readers see. The byline links only when it is exactly the profile's name (or one of its **other names**). A suggestion button replaces what you typed with the profile's name; the menu fills only an empty box, so a byline naming two people stays as typed (and does not link). Choose **No profile (name only)** to remove a link. Anyone who may edit a story can choose a visible profile.
- **Other names** are not listed anywhere, but **a story signed with one links to this profile, so readers can tell it is the same person**. Don't add a pen name or initials that should stay private. The same is true of an old name you keep after renaming.
- **Saving at the same time:** if someone else saved the profile first, yours is refused and your text stays in the form. Open the latest version in the new tab and make the change there.
- **Renaming:** the address stays the same. Stories signed with the old name stop linking unless you tick **keep linking stories signed "..."** (same person) or add the old name under **Other names**. Tick **Make a new web address** only if the old address must stop working: you get a new one even if the name did not change (it may end in a number), and the old one is never reused.
- **Link existing stories** (administrators): shows which live stories are signed with exactly that name, and which are skipped and why. Nothing changes until you press **Link the ticked stories**, at most 50 at a time. It never changes a story's text, name, date or order. **Undo** takes back one step, but leaves (and counts) any story changed since that step or with an open draft. If two profiles share a name, nothing is ticked: tick only that person's stories.
- A profile that any story or draft uses can be hidden but not deleted.

### My profile (everyone)

**My profile** (under your name in the menu, and on **My account**) is the public profile about you: your name as it appears on stories, a title, a short bio, a photo and its description. It is separate from your sign-in name and password.

- **If you are a Contributor or Section editor**, **Send for approval** puts your change in a queue. Readers keep seeing the approved version until an Editor or administrator approves it. The page shows what readers see now and how your change will look. You can change what you sent or **Withdraw** it.
- **If it is sent back**, you see the editor's note. What you sent is kept, the photo too: change what needs changing and send it again, or discard it. A new photo is kept for 30 days from the day it was sent back, and the editor may remove an unsuitable one; the page tells you if either happened.
- **If your sign-in has ended** when you press Send, the page stays with what you typed and a link to sign in again in a new tab. Text you have not sent is kept in that browser tab until you send it, withdraw, or sign out.
- **If you have no profile yet**, filling in the form asks for one. It stays hidden until approved.
- **Changing your name:** a story links to your profile only when it is signed with exactly your profile's name. Stories signed the old way stop linking until an editor keeps the old name.
- **Editors and administrators** save their own profile at once. A new one is hidden unless you tick **Show this profile to readers**.

### Connecting logins and approving changes (Editors and administrators)

- On a profile under **Authors**, **Connect a login** lets that person see it (even while hidden) and propose changes. One login has one profile and one profile one login. Readers never see the connection. **Disconnect** keeps the profile as it is (answer a waiting change first).
- **Waiting for approval** at the top of **Authors** (the menu shows how many) lists changes to review. Compare **Public now** with **After approval**, then **Approve**, or write a short note and **Send back** (tick **Also remove the photo they sent** only for a picture that should not be kept). **Check this name** appears when a name looks like another profile's, mixes alphabets or holds characters you can't see; the person is not told. Only what the person changed is applied, so an edit you made meanwhile is not undone. The page says how many stories would stop or start linking if the name changes, and lets you keep the old name.
- A request whose name another profile already uses is not given a profile automatically: connect it to the existing one, or approve it as a separate person.
- If something changed since you opened the page, nothing is done; open the latest version.
- Disabling an account leaves the profile and its waiting change. No emails are sent about any of this.

## Churches and schools

**Churches & schools** in the menu (Editors and administrators) gives a church, school or club a page with its stories and upcoming events. The list starts empty: add only what you know is right.

- **Add** a name and a type. City, state and website are optional; the website must be the full `https://` address and is shown as its host name.
- **Nothing is public** until you tick **Show this entry to readers** and a live story links to it. Then `/churches/<address>/` shows the name, type, city, state, website and linked stories, with **Coming up** events first. Untick the box to hide it: the page goes and the church on each story becomes plain text. A visible entry's name is also suggested on the public submit form, even before it has a story.
- **In the story editor** (Settings, Church), start typing and choose a suggestion, or pick from **Church page**. The church you type is what readers see, and it links only when it is exactly the entry's name or one of its **other names**. A suggestion button replaces what you typed; the menu fills only an empty box. **No church page** removes a link. Anyone who may edit a story can choose a visible entry. If you choose a church page or an author profile and it cannot be set, the editor says **Your choice of church page was not saved. Ask an Editor to set it.** (or **author profile**), and the menu shows what is stored; the rest of your changes are saved. Publish or Submit for review pressed at that moment stops so you see it first: press it again to go on.
- **Submissions** never link by themselves. When the church a submitter typed matches an entry, the editor says so; choose it if it is the right one. The submitter's own church in the contact details is private and is never used for this.
- **Renaming** and **saving at the same time** work as for authors: keep the old name if stories typed that way should still link; a refused save keeps your text.
- **Link existing stories** (administrators): lists live stories whose church is typed exactly as one of the names, and those skipped and why. Nothing changes until you press **Link the ticked stories** (at most 50 at a time). It never changes a story's text, church, date or order. **Undo** takes back one step, leaving and counting stories changed since. If two entries share a name, nothing is ticked.
- An entry that any story or draft uses can be hidden but not deleted.
- **The list of all churches** is at `/churches/`, grouped by state, with a search. It is not in the website menu. To add it, an administrator opens **Website menu** (`/admin/navigation`), adds a link to `/churches/` and saves. Do that once some entries are public.

## Topics and story series

A **topic** connects stories across sections. A **story series** links the parts of one longer story. Both lists start empty and are kept short: **Topics & series** in the menu (`/admin/topics`, Editors and administrators).

- **Add** a name and, if you like, a sentence or two of description. A name that differs from another only by capital letters or spaces is refused. The web address is made from the first name and never changes, even when you rename.
- **In the story editor** (Settings, **Topics and series**, shown once the lists have entries), tick up to five topics, or choose a series and a part number from 1 to 99. Leave the number blank and the next one is used. Anyone who may edit a story can choose from the list; only Editors and administrators can change the list. The change reaches readers when the story is published.
- **Readers** see the topics as links on the story and, for a series, **Part 2 of 4** with links to the parts before and after. Only parts that are on the site are counted, in part-number order, so an unpublished part never leaves a gap. If two parts share a number the earlier date comes first, and the editor warns you.
- **Pages** at `/topics/<address>/` (newest first) and `/series/<address>/` (in part order) exist while a live story uses the entry. Nothing links to them except the stories themselves; add one to the website menu if you want.
- **Related stories** under a story show the same series first, then stories sharing topics, then the section.
- **Merge** two topics (on the topic's page): choose the one to keep, read how many stories and drafts will change, then confirm. The old address leads to the new one. It can't be undone. If anything changed since you looked, nothing is merged and you are shown the new numbers. Someone with a draft open is not interrupted.
- **Hide** an entry to take its page and links away from readers. An entry that a story or draft uses can be hidden (or, for a topic, merged) but not deleted.

## Pages (About, Contact and similar)

**Pages** in the menu (under Site, Editors and administrators only) makes simple pages at `/pages/<address>/`. The site starts with none. A page is not a story: it never appears in story lists, the home page, sections, feeds, the calendar, Studio or the AI agent's tools. Site search finds a live page and labels it **Page**.

- **Start one:** type a title and press **New page**. The address is made from the title (accents are removed); change it under **Page details**. Some words are kept back (for example `new`, `preview`, `admin`), and an address another page uses, or used before, is refused.
- **Write it** with the same modules and photo tools as a story. Upload photos or use **Choose from library**; up to 6, each at most 10 MB. A photo you don't place in the content is shown under the page. **Every photo needs a description** before the page can be published.
- **Saving changes only your working copy.** Visitors keep seeing the published copy until you publish again, and the editor and the list say when the published copy is older.
- **Publish…** saves, then shows what will happen and asks you to confirm. Each confirmation says who last changed the page; if someone changed it after the copy you were looking at (a tab left open), there is no confirm button, only a link to the latest version. **Unpublish…** takes the page off the site and keeps everything. **Delete page…** is offered only for a page that was never published; its saved versions and its own copies of its photos are removed (library photos stay).
- **Change the address of a live page** and publish: the old address keeps working and sends people to the new one, however many times you move it.
- **History** keeps the latest 20 previous versions. Restoring changes the working copy only; it never publishes, and the address is not changed.
- **Contact pages:** use **Button / link** modules (or Markdown links) with `mailto:`, `tel:` or `https://` addresses. There is no contact form.
- **Add a page to the menu or footer yourself** (nothing is added automatically). An administrator opens **Website menu** (`/admin/navigation`), types a label and `/pages/<address>/` in an empty row, ticks **Show link** and saves. For the footer or header, open **Header and footer** (`/admin/header-footer`) and use a **Get involved** link, the footer button or the top line link with the same address.
- **A link to a page that is not on the site is not shown** to visitors (menu, header or footer). The setting stays, the link returns when the page is published, the Unpublish confirmation names where it is linked, and the Website menu and Header and footer screens warn.

## Assignments, due dates, notes and My work

**My work** (`/admin/my-work`, top of the menu) shows what is waiting for you, soonest due first. Each draft appears once, in the first group that fits:

1. **Changes requested from me**: drafts you wrote or are assigned to that an editor sent back.
2. **Assigned to me**.
3. **Waiting for my review** (editors and section editors): submitted drafts you can publish, other than your own.
4. **My drafts**: drafts you started that are not listed above.

The number beside My work counts the first two groups. Contributors start here after signing in; everyone else, section editors included, starts on the drafts list and finds My work in the menu. A link to a particular page still opens that page when you are signed in.

**Assigning.** Open a draft and choose **Assign or set due date**. Only someone who can publish the draft can assign it or set a due date, and only people who can work on it are listed. Assigning gives nobody any extra access. If the person can no longer work on it (their account was disabled, their role or sections changed, the draft moved section, or it was scheduled), it shows **Needs a new owner** to those who can assign. A writer keeps their own draft while it is waiting for review. Anyone can **Hand it back** when it is assigned to them. If two people change the assignment at once, the second is told and asked to choose again. Publishing or rejecting a draft clears the assignee and due date; a draft still open when Studio publishes over its story keeps them.

A due date is a day in Central Time. A draft is **Overdue** from the start of the following day. The drafts lists show the assignee and due date and can filter by **Assigned to** and **Overdue only**, or sort by due date.

**Notes.** Every draft has a notes thread (**Notes** at the top of the draft). Notes are shared: editors who can open the draft and its writer can all read them, so write about the work, not about people. Whoever sent in a public-form or AI agent draft can’t read them. Notes move with a draft to another section, so that section’s editors can read them, and the writer or an earlier editor may lose access. Notes are plain text up to 2,000 characters, at most 200 a draft. You can delete your own note (administrators can delete any), after confirming. Once a draft is published or rejected its notes can be read but not added to; opening it for editing again allows more. A reviewer's request-changes note appears in the same thread while it applies. Notes are never published and never sent to the AI agent, Studio or anyone who submitted through the public form. Save your story before opening the notes page; the browser warns you if you haven't.

## Calendar

**Calendar** (`/admin/calendar`, under My work in the menu) shows one month: what is scheduled to publish, when drafts are due, upcoming events, newsletter issues and published stories. It is read only. Open an entry to work on it; you change a date or a schedule in the story editor, where publishing is confirmed. The week starts on **Sunday**, and every day and time is **Central Time**.

- **Scheduled** will publish by itself at the time shown. **Schedule stopped** means publishing failed and someone has to schedule it again.
- **Due** is the day a draft should be finished. **Overdue** means the day has passed and the draft is still open. A draft with both a due date and a schedule appears on both days, and each entry mentions the other.
- **Event** is the day a published event happens. **Event, not published** is an event still in a draft. Only today and later are listed.
- **Issue** is the day a newsletter issue was sent.
- **Published** is on the website, shown on the date printed on the story.

Scheduled entries are a moment (a day and a time). Due dates, event dates, story dates and issue dates are whole days.

The buttons under **Show** turn each kind off and on. **Previous**, **Today** and **Next** keep your choice, and the address can be bookmarked. A busy day shows three entries and **n more**, which opens the whole day. On a phone or small tablet the month is a list, day by day, showing the days that have something (and today).

What you see follows your role. Contributors see their own drafts, and section editors their sections' drafts and their own. Everyone sees published stories and events. Administrators see every newsletter issue and are taken to Newsletter issues; others see an issue once it has a story on the website, and are taken to its public page.

## Family notices

Only when **Family notices** is on (Features). Families send obituaries, weddings, anniversaries, birthdays, births and new members at `/family-notices/send/`, with a tick saying they have the family's permission. The Submit page links to that form. The list at `/family-notices/` says there are none yet until the first is approved, and offers the form. To add it to the menu, link to `/family-notices/` on Website navigation.

- **Family notices** (`/admin/family-notices`): everything sent in, by status and kind. **Add a notice** types one in for someone who came to the office.
- Open one to edit it. **Approve and put on the website** is the only way it shows; **Don't use it** and **Take off the website** remove it. A saved change to an approved notice shows at once (under "a second person approves", it waits to be approved again).
- **Who sent it** (name, email, phone) is shown only to people who may see contact details, only on that screen. It is deleted 180 days after the first decision; a notice set aside or taken down is deleted after 30 days, and one nobody has decided on 180 days after its last change (not while it is planned for this month's magazine or a later one). Backups already made keep it until they are rotated out.
- **Family notices waiting (n)** on Home, My work and the drafts list opens what is waiting. The email about a new notice is not sent, then or later, to anyone in quiet hours or with a daily summary, so look there.
- An approved birthday or anniversary can't be changed to fewer years than the rules allow.
- **Magazine issue** puts it in a month (Magazine also has a **Family notices** tab). Approved ones follow the stories in the text you copy for layout, with their dates, church and the photo's file name and description.
- **Family notice settings** (administrators): which kinds can be sent, the starting years for anniversaries and birthdays, and whether search engines may list the pages (off by default).
- The home page has a **Family notices** block, hidden until you show it on Home page layout. Search engines are asked not to quote it while they may not list the pages.

## Magazine (print planning)

For planning a monthly printed magazine from the same stories. It is off until an administrator turns on **Monthly magazine** under **Features**. Readers never see any of it.

- **Magazine** (`/admin/magazine`): pick a month. Its items are listed by magazine section with their state (**Still a draft**, **Still to check**, **Text is final**). **Move up**, **Move down**, **Move** and **Remove** change the plan only, never the story. **Not in an issue yet** adds an item to the month.
- **Themes and deadlines**: a theme and two dates for each month, for stories and for ads. The dates show on the **Calendar**.
- **Magazine sections** (`/admin/magazine/sections`): add, rename, reorder, hide and remove them. None exist at first; **Start with a common set** adds a few you can change. A section in use can be hidden, not removed.
- One item is in one month. Choose it on the editor's Settings tab (**Magazine**), on **Review**, on the Content list, or with bulk edit.
- **Copy all text for layout** gives the month's words as plain text, grouped by section. **Download all text for layout** is the same as a file. Unfinished items are marked **NOT FINAL**.

Administrators and Editors run the magazine. Section editors and Conference communicators see it and place the items they may edit. Nobody is shown an item they may not open, and the counts by conference include only what they may see.

## When someone else has the same draft open

The editor shows a note at the bottom of the screen: "Ana is also editing this", or "Ana and 2 others are also editing this". It appears within half a minute and goes away within a minute and a half of them leaving (at once when they close the page or go elsewhere). Someone who can only read the draft is shown as "also has this open". Your own second tab or phone does not count. A tab in the background sends nothing, so after about a minute others stop seeing you until you come back to it.

It is a notice, not a lock. Both people can type, and the first to save wins. If your save is refused:

- A message says who changed the draft and when (Central Time), for example "Ana saved this on Dec 24, 2026, 3:12 PM Central Time." It may also be the AI agent, a scheduled publish or IMConnected Studio.
- Your text stays on the page. Press **Copy my text** (if the browser won't copy, a box appears to copy from).
- **Open the latest version in a new tab** to compare and paste your changes there. **Reload** shows their version in this tab and discards what you typed.
- Nothing is overwritten, and there is no "save anyway".
- If the message says "You saved this in another tab, or your last save did go through", it was your own save (the connection may have dropped before the answer came back). Open the latest version to check.
- If the draft was published or rejected, or is no longer yours to change, the message says only that you can't change it any more. Copy your text.

Press **Hide** to fold a message to one line ("Not saved. Show"); Save or another button unfolds it again. If you try to leave with unsaved text, the browser asks first, unless you pressed **Reload** or have copied the text and typed nothing since.

Adding a note, assigning someone or setting a due date never refuses anyone's save. Review steps (submit, withdraw, approve, request changes) and scheduling do.

**If you have been signed out** (12 hours without doing anything, or 7 days after signing in), the editor says so and stops checking. Your text is still on the page. Use **Sign in again in a new tab**, sign in with the same account and come back: anything not yet saved is saved by itself. Leaving the editor open does not keep you signed in.

**On a shared computer**, if someone else signs in, your open page saves nothing under their name; it says someone else is signed in. Your text stays on the page: open a new tab, sign them out and sign in as yourself, and when you come back your changes save (or copy the text). Buttons such as Request changes or Publish send nothing until then, so a typed note is not lost.

If it only says "Could not save", the connection or the server did not answer. Your text stays on the page and the editor keeps trying.

Without JavaScript there is no note; a refused save returns to the editor and says who changed the draft last.

## Email when a draft needs you

Each person chooses on **My account**, under Notifications, for every kind of email they can get: **right away**, **once a day** (one summary after 7:00 a.m. Central Time) or off (untick it). **Quiet hours** hold messages until they end (they may run past midnight). **Only my sections** limits new-submission and sent-for-review emails to the sections you tick; it never gives you a draft you could not open. Invitations and sign-in or account messages are always sent right away. An administrator chooses at **Email notices** which emails are sent at all, which roles may get them and what opening and closing words they carry; what the organization has turned off for you is named on My account.

A summary or a held message is checked again when it goes: it leaves out a draft you can no longer open, or one that has moved on (taken back, no longer approved, assigned to someone else).

| What happened | Who is emailed | Setting on My account (on by default) |
| --- | --- | --- |
| A draft was sent for review | Everyone who can publish it in its current section (section editors: their sections only) | Email me when a draft is sent for review (not shown to Contributors) |
| Changes were requested | The person who created the draft, if they can still open it | Email me when changes are requested on my draft |
| It was approved | The person who created the draft, if they can still open it | Email me when my draft is approved |
| It was assigned | The new assignee | Email me when a draft is assigned to me |

You are never emailed about your own action. Accounts that are invited, disabled or without two-step sign-in get nothing. Each email holds only the title, what happened and a link: never the story, a note or anyone's contact details. Drafts from the public form and the AI agent have no creator account, so approving them or asking for changes emails nobody (the form sender's one thank-you email on publishing is unchanged).

Only the buttons on a draft and the assignment form send these. Bulk actions, publishing, scheduled publishing, unpublishing, restoring, moving a draft to another section, changing only a due date, handing a draft back, the AI agent and the public form send none of them. Approving an already approved draft sends nothing. To avoid repeats, the same person is not emailed "sent for review" or "assigned" about the same draft again within 15 minutes: taking a draft back and sending it again, or assigning it back and forth, sends nothing more. After a reviewer requests changes or approves it, sending it again emails the reviewers as usual, and someone who handed a draft back is emailed if it is assigned to them again.

A link in an email still works when you are signed out: after you sign in you arrive at that draft. If the email service is down, the action still happens and that email is not sent later. Nothing is sent when email is not configured, and nothing is ever sent for things that happened before this feature was installed.

## Telling readers a story changed

When you publish changes to a story that is already on the site, the **Publish** tab asks **Tell readers this story changed?**

| Choice | What readers see |
| --- | --- |
| **No public note** (already chosen) | The change goes live quietly. Use it for typos and small edits. |
| **Updated** | "Updated" and today's date near the top of the story. Use it for new information. |
| **Correction** | Your explanation at the end of the story, with the date, and "Updated" near the top. Use it when something was wrong. |

1. Choose, then press **Publish changes**. With **Updated** or **Correction** nothing is published yet: the next screen shows exactly what readers will see.
2. For a correction, write what was wrong and what is right, in a sentence or two (up to 500 characters, plain text). Don't repeat a hurtful mistake or a private detail: "A name in this story has been corrected" is enough. Press **Check how it looks**.
3. Your typed correction is kept in that browser tab until it is published or you sign out, you are warned before leaving the screen with it, and if your sign-in has ended nothing is sent and it stays on the page. It is never shown to someone else who signs in on the computer. Without JavaScript the screen cannot keep it: copy a long correction before you leave.
4. Press the publish button under the preview. If you change the text after the preview, it is shown to you once more before it is published. If someone else changed the story meanwhile, nothing is published and your text stays on the screen.

- The date is the day you publish (Central Time). The story keeps its own date and its place in lists. "Updated" shows only the latest; all corrections stay listed, oldest first.
- There is no note on a story's first publish, or when you publish it again after unpublishing it. Its earlier corrections and "Updated" date come back with it. If an unpublished story needs a new correction, publish it, open it with **Edit**, and publish changes with a correction.
- **A scheduled publish never adds a note**, because the story can still change before then. Neither does bulk publish, Edit fields, IMConnected Studio or the AI agent.
- **Removing a correction** (administrators only): open the story's draft, or the Published list, and choose **Corrections**, then **Remove** and confirm. It leaves the page and feed at once and its text is deleted from the database. The "Updated" date stays. If something is reading the database at that moment (such as the nightly backup), the screen says a copy is still in the database files; the server clears it by itself. Backups already made keep it until they are replaced (about five weeks), a browser may show a saved copy for a few minutes, and anyone who already read or copied it still has it. To reword a correction, remove it and publish a new one.

## Reviewing submissions

1. Sign in at `/admin`. The **Drafts** link shows a count of new and in-review drafts, and the top of the inbox lists the 5 newest drafts and the 5 newest published stories.
2. Open a draft. The editor-only panel shows who sent the story, their contact details and whether they confirmed their email (a "verified" badge appears in the inbox too).
3. Edit it in the browser: headline, summary (`dek`), Markdown body, photos and alt text, and **Featured** to put it at the top of the home page. Submitted text is plain text with HTML escaped; add Markdown formatting (headings, quotes, links) during review.
4. **Publish** puts it on the live site at once ("Published. It's live now", with a link), or **Reject** declines it. Only a person does either.

Each editor can turn "Email me when a story is submitted" on or off under **My account** (on by default). The email holds only the story title and church, with a link to the draft. It goes only to people who may open that draft. See [Email when a draft needs you](#email-when-a-draft-needs-you) for the other emails.


## Settings (new dashboard)

**Settings** holds the screens you may open, in groups: Your organization, Brand and style guide, People and roles, Publishing, Connections, and Backups and upkeep. A group with nothing for you is not shown. Your own things (**My account** and **My profile**) are at the bottom, under **Just for you**.

On any settings screen, a row at the top names its group and links to the other screens in it. **Settings** at the start of that row goes back to the whole list.

**Search settings** finds single settings in everyday words, such as "footer", "quiet hours", "session length" or "reply-to", and opens the screen, at the right place where it can. It only finds what you are allowed to open. There is no logo upload yet: "logo" finds the wording beside the logo, under Header and footer.

## Editor dashboard

Editors sign in at `/admin` with email + password and a required second factor (invite-only; passkeys, Google and Microsoft 365 sign-in are optional first steps, see [SIGN-IN.md](SIGN-IN.md)). The pages are server-rendered, `noindex`, and never cached.

- **Data volume.** Accounts, sessions and the audit log are in `imconnected.db` inside `DATA_DIR` (`/data` in Docker, `./data` in development). The compose file mounts the named volume `imconnected-data` there. That volume is now the only copy of the stories and their photos (`media/`), so keep the nightly Google Drive backup running ([nightly backups](OPERATIONS.md#nightly-backups-to-google-drive)) and add the volume to your own backups. Migrations in `src/lib/db/migrations/` apply automatically, once each, when the database is first opened. If the database can't be read, `/admin`, submissions, Studio publishing, public pages and feeds report unavailability rather than use the frozen archive or accept a lost write; search reports `ok: false`. `node scripts/migrate.mjs` applies migrations by hand. A bind mount instead of the named volume must be owned by uid 1000 (the `node` user).
- **First admin.** Run once on the server (the email and name are yours; the output is a 24-hour, single-use invite link at `/admin/invite/<token>`):

  ```bash
  docker compose exec imconnected node scripts/create-admin.mjs you@example.org "Your Name"
  ```

  Only a hash of the invite token is stored, so the link can't be shown again. Run the command again to get a fresh one.
- **Local testing.** `DATA_DIR=/tmp/imc-data npm start`, then `DATA_DIR=/tmp/imc-data node scripts/create-admin.mjs test@example.com "Test Admin"`. Session cookies are always `Secure`, so local sign-in needs Chrome or Firefox on `localhost` (they accept Secure cookies there). Use synthetic data and delete the folder afterwards.

- **The dashboard.** After sign-in the pages share one admin shell: a sidebar (Stories, Announcements, Events and Published; Newsletter issues, Website menu, Home page layout, Backups and Audit log for administrators; People and Roles for those who may use them, My account for everyone; Contributors see only Stories, Announcements, Events and My account) and a content area, with a compact bar on phones.
  - **Home page layout** (`/admin/homepage`, administrators only, under Site): show, hide and reorder the home page blocks (introduction, event spotlight, featured story, top stories, latest newsletter issue, section directory, Across the Conference, archive and the submit call to action) and add, change or remove section rails (one per site section). Buttons only change the page you are editing; **Save layout** (at the top and again at the end) puts it on the home page on the next visit, and until a layout is saved the home page is unchanged. Pressing Enter in a field never saves. The page warns you before you leave with unsaved changes. If a save is refused, the part that needs a change opens and says why.
    - **Front page design** (top of the same page): choose how the **Top stories** block looks. **Classic** is today's page (a lead story with the latest stories beside it) and the default. **Newspaper** gives one dominant lead and a column of headlines separated by rules. **Magazine cover** shows one large lead photo with its headline beneath it, then the other stories in a row (stacked on a phone). The design changes only the layout of that block: the same stories are chosen, the 90-day rule is the same, and no other block changes. A story with no photo, a single story on the page and a very long headline all lay out cleanly, and in Newspaper and Magazine cover an announcement's flyer is shown whole in every position, never cropped (Classic keeps the saved crop, as before).
    - **Preview** (next to Save layout) opens the real home page in a new tab with the design and blocks you have on screen, even if they are not saved. The top of the preview says "Preview: not saved". It changes nothing on the site, and closing the tab returns you to the editor. **Save layout** saves the blocks and the design together; **Restore default layout** also puts the design back to Classic (until you Save).
  - **Drafts lists** (`/admin`, `/admin/announcements`, `/admin/events`): status cards (needs a person, new, opened, scheduled, rejected; **Opened** means someone has started on it, the stored status `in_review`), search over title, church, author and text, filters (section, source, type, newsletter issue, story date range), a sort (the first choice, "Default order", means recently updated, or soonest scheduled under Status = Scheduled), 25/50/100 a page with page links, and removable filter chips. Everything is in the address, so a view can be bookmarked.
  - **Published list** (`/admin/published`): live stories with search, section/area/issue/year filters, group cards (featured, with an open draft, edited this month, this year), sorts (default: published, newest first), pages, and per-row Edit and Unpublish. Unpublish and the bulk actions (`/admin/bulk`) on either list return to the same filtered, sorted, paged view.
  - **Newsletter issues** (`/admin/issues`, administrators only): correct an issue's date or title in the list, or open **Cover and note** to add the opening of that issue's page. Everything there is optional and plain text.
    - **Cover photo** (JPG, PNG, WebP or AVIF, up to 10 MB). It is shown whole, never cropped; a portrait cover fits best. It needs a description for people who can't see it (up to 300 characters) and can carry a photo credit (up to 120). Choose another file to replace it, or tick **Remove the cover photo** and save (untick it before saving to keep it; if you also choose a new file, the new file is used). The old file is deleted later, at least an hour afterwards, so pages people already have open don't show a broken picture.
    - **Cover headline** (up to 140 characters) and **Editor's note** (up to 1,000; each new line starts a paragraph). Longer text is refused, not cut.
    - **Cover story**: one of that issue's live stories. If it is later unpublished or moved to another issue, readers no longer see the mark and this page says so.
    - With any of these, the issue's page opens with them and lists its contents by section. With none, the page looks as before. The Issues page shows each cover, or the issue number where there is none. If someone else saved the issue while you were editing, nothing is saved: your text stays on screen and **Open the latest version in a new tab** lets you copy it across and save there.
  - **Story editor** (`/admin/drafts/<id>`): the canvas on one side (title, summary, body or modules) and a sidebar with tabs for Modules, Module settings, Settings (section, author, date, newsletter issue and key points), Publish (checks, scheduling and the confirmed Publish button) and History (saved revisions). The top bar has Save, a private Preview in a dialog and a layout menu (hide the sidebar, move it left or right, make it narrower or wider, reset; you can also drag its edge); the layout is remembered in that browser only. Autosave and Save with JavaScript update in place; without JavaScript every panel is shown below the canvas and Save returns to the editor with a "Changes saved." notice.


### Drafts inbox and story editor

- **`/admin`** is the drafts inbox (new and in-review drafts, newest first; filter by status and section; "New story" starts an editor draft). `/admin/drafts/<id>` is the editor: story fields, a Markdown body with a toolbar and a preview rendered on the server with the site's own Markdown processor, photos (upload, reorder, lead image, alt text, delete; the lead photo's alt text becomes `imageAlt`, the others go to `photoAlts`), a **Photo layout** picker (five cards with a small preview: One hero, Two up, Hero + grid, Mosaic, Stack; saved with the draft, an unknown value is refused), autosave every 20 seconds, and a submitter panel (name, email, phone, church, verified) for signed-in editors only. `/admin/published` lists live stories with Edit (loads the story's current text from the database into a draft linked to its slug) and Unpublish (takes it off the site at once; its row and photos stay).
- **Inline Markdown photos.** In Markdown mode, choose an uploaded story photo and **Insert photo**, or write `{{photo 2}}` on a line by itself (1 = lead photo). Add an option for size and alignment (issue #86): `{{photo 2 wide}}` (wider than the text), `{{photo 2 full}}` (page width), `{{photo 2 left}}` or `{{photo 2 right}}` (floated at about 45% beside the text on screens 768px and wider, full column width on phones); the Insert photo helper has a Size and alignment picker, Image modules have the same choice (`placement` in the module JSON), and an unknown option is an invalid marker. Revisions keep the option. Preview warns about invalid positions. Published stories show the chosen photo at that point, with its saved zoom/pan and enlargement link, and omit that slot from the surrounding photo layout. Code examples and marker-like prose stay literal; excerpts/search omit marker syntax. Reordering photos changes what each position references. Use the gallery range picker or `{{gallery 1-3 columns=3}}` on its own line to place at least two photos together (2 or 3 columns; three columns reduce to two on phones). Reversed or unavailable ranges are skipped as a whole. Modules remain an alternative editing mode.
- **Publishing** checks the draft against the content schema and writes the story, its photos and its search entry in one database transaction (`src/lib/story-publish.ts`; see [Stories in the database](STORAGE.md)). No GitHub settings are involved. The story is live on the very next request, and the notice says so with a link. Publishing a draft that is linked to a live story overwrites the same slug. Administrators also see a reminder on the publish screen (and the dashboard home) when nightly backups are not set up, because the database is now the only copy; it never blocks publishing.
- **Safety.** Raw HTML is never stored: every `<` in the body is written as `&lt;` (also in code), and the pages render story text through the site's safe Markdown processor and escape every other field. Links must be http(s), mailto or tel. The preview is shown in a sandboxed frame with no scripts. Uploaded photos live in `DATA_DIR/uploads/<draft>/` under random names (type sniffed, never under `public/`) and are served only to signed-in editors by `/api/admin/photos/<id>`; a publish copies them to `DATA_DIR/media/stories/<slug>/<sha256>.<ext>` and then deletes the upload. Photos of rejected drafts are deleted 30 days after rejection (the cleanup runs when the inbox opens, at most once a day). Two editors saving the same draft: the later, stale save is refused ("reload to see changes"). Publishing is checked against the draft version inside the transaction, so a draft changed since the page was loaded is refused (`conflict`) and nothing is written. Submitter contact details are never logged, audited or published.
- **Editor accounts and the audit log (administrators).** `/admin/editors` (**People**, see [Roles and People](#roles-and-people)) lists everyone (name, email, role, status, two-step methods, last sign-in). An administrator can invite someone (name, email, role), re-send an invite (the old link stops working), change a role, disable or re-enable an account, and reset someone's two-step sign-in. Invites last 7 days; with Resend configured (`RESEND_API_KEY`, `EMAIL_FROM`) the email holds only the inviter's name, the site name and the link, otherwise the link is shown once with a copy button. Disabling signs the person out of every session at once. The last active administrator can be neither demoted nor disabled (checked inside a transaction). Resetting two-step sign-in shares its code with `scripts/reset-2fa.mjs` and forces enrollment at the next sign-in. Each of these needs a second factor proved in the last 10 minutes (sign-in 2FA counts; otherwise the form asks for an authenticator or recovery code, or a passkey). `/admin/audit` is a paginated log filterable by person and action. Someone who may only see who edits gets the names of active people and nothing else, and get 403 on the audit log and every account action. Audit entries older than 2 years and expired sessions, passkey challenges and invites are deleted at the first admin request after a start and then once a day. Tests: `npm run build`, then `DATA_DIR=/tmp/imc-accounts node scripts/test-editor-accounts.mjs` (it starts the built server and the mock email API itself).
- **Bulk publish/unpublish (issue #88).** The draft lists (stories, announcements, events) and `/admin/published` have a checkbox per item (named by its title), a "Select all on this page" checkbox (needs JavaScript) and a sticky bar with **Publish selected** or **Unpublish selected**. The checkboxes work without JavaScript: they are a normal form that posts to `/admin/bulk`, which first shows a confirmation page listing the escaped titles (never submitter details; administrators also see the backup reminder when backups are off) and does nothing until **Yes, publish/unpublish** is clicked. Each item then runs one at a time through the same code as the single buttons (`src/lib/bulk-actions.ts`: version check, validation, slug reservation, one transaction per story, `draft.publish` / `draft.unpublish` audit entry, cache invalidation), so one failure never rolls back the others. A draft is published only at the version the list showed (a hidden `v_<id>` field), so a draft someone changed after the list loaded fails with a version conflict instead of going live unseen. The result page lists every item as published/unpublished or failed with a plain reason, announces the outcome, and pre-selects the failed ones for another confirmed try (except version conflicts: open that draft to review what changed). At most 50 items per request (400 otherwise). Same permissions as the single actions: an editor or administrator (not a Contributor), with the usual session, 2FA and Origin checks. Publishing and unpublishing stay a person's action; the agent API has no access. **Bulk reject and bulk edit (issue #89).** The draft lists also offer **Reject selected** (an optional shared reason, up to 500 characters, same rules and `draft.reject` audit entry as the single Reject; contact details never appear) and **Edit fields** on drafts and on `/admin/published`. Edit fields first shows a chooser; only the fields you tick change and everything else is kept as stored: primary section and category together, a category alone (checked against each item's own section, so a mismatch fails only that item with a plain reason), additional sections to add and/or remove (the primary is never kept as an extra, central order, see [MULTIPLE-SECTIONS.md](MULTIPLE-SECTIONS.md); a section change does not turn the old primary into an extra), featured on/off, and the date. The confirmation page lists exactly the fields and values that will change. Drafts go through the editor's own version-checked save at the list's version (a New draft moves to Opened and a draft revision is recorded); live stories go through `editLiveStory()` in `src/lib/story-publish.ts` and `writeStory` (one transaction per story, `rev` bumped, `edited_at` set, search entry rewritten, caches invalidated) and show on section pages, feeds and search at once. **A live story that has an open draft is refused** ("An open draft exists for this story. Edit it there") so the draft and the live story cannot drift apart. Audit: one `draft.bulk_edit` / `story.bulk_edit` entry per changed item listing only the field names (`section`, `area`, `additionalSections`, `featured`, `date`). Logic is in `src/lib/bulk-edit.ts`. Max 50 per request. A large bulk publish (many stories with photos) can take a while; if the browser shows a proxy timeout the server still finishes, and running it again is safe (items already published fail harmlessly as "not publishable"). Test: `scripts/test-bulk-actions.mjs` (starts its own server; `DATA_DIR`, `PORT`, optional `SHOTS`, `AXE_JS`).
- **Tests.** `scripts/test-editor-drafts.mjs` covers all of this against a running built server with no GitHub token set (see the header of the script for the commands).

### Writing on the page (the new editor)

On a story, announcement or event, press **Try the new editor** above the story. The same draft opens drawn as readers will see it, and you type straight into it. **Back to the classic editor**, in the bar at the top, returns at once, with everything you typed. Your choice is remembered on this computer for your account only; the classic editor stays the default.

- **Write.** Click a sentence and type. **Enter** starts a new paragraph, **Shift+Enter** a new line (two in a row make a new paragraph), and **Backspace** at the start of a paragraph joins it to the one above (on a heading it first turns it back into text). The headline and summary are typed where they appear.
- **Format.** Select words and a small dark bar offers **B**, **I**, **Link**, **Heading**, **Quote** and **Text**. On a phone, tablet or narrow window the same buttons are in the bar above the page. Ctrl or Cmd with B, I or K also work, and Alt+F10 brings the small bar to where you are typing (Escape goes back). Links can go to `https://`, `http://` or `mailto:` addresses only. Headings and lists are plain text.
- **Add.** Press **+ Add** (or the **+** beside the part you point at), or type **/** in an empty paragraph, and choose Paragraph, Heading, Photo, Photo gallery, Two columns and so on. Photos need to be uploaded first, in the **Photos** tab.
- **Change, move, remove.** Click a photo or other part and its settings open in the side panel (or press **Settings**). **Move up** and **Move down** (or Alt+Shift with the up or down arrow) move the paragraph or part you are on; **Remove** takes it out. **Undo** and **Redo** (Ctrl or Cmd Z, with Shift to redo) cover typing and layout alike.
- **Paste.** Text from Word, Google Docs or email keeps paragraphs, headings, lists, bold, italic and links; colors, fonts and pictures are left out. The editor says when something could not be kept (pictures, or a link or bold in a heading or list; a pasted heading over 300 characters becomes a paragraph). Cutting or copying takes the words with their formatting. A part the new editor can't change (a fact box, a table) is copied as plain words, and photos and dividers are not copied; the editor says which. A pasted quotation of several paragraphs stays one quote. If a browser add-on rewrites the page in a way the editor can't take in, the story is put back as it was and you are told; if it keeps adding the same text, it is taken in twice and then left out, and you are told. Pictures can't be pasted: drag the files onto the page, or add them in the Photos tab.
- **Saving** is the same as ever: it saves by itself, warns if someone else changed the draft, and there is one undo, one Save and one history for both editors.
- **Where the classic editor is still needed.** A paragraph that uses Markdown the page can't type into (a table, or a heading written with `##`) is shown as readers see it with **Edit as text**. A Markdown story with `{{photo}}` lines, or with such formatting, is shown but not typed into there. A Markdown story you only look at stays Markdown; your first change saves it in parts, and the editor tells you.

#### The side panel and phone view

The new editor shows only the bar at the top, the story and one panel. The panel has three tabs:

- **Photos:** the story's photos to drag or press onto the page, **Add photos onto the page**, and below them each photo's caption, description, crop, **Replace**, order and lead photo, **Add photos to this story** (without placing them), **Choose from library** and **Photo layout**.
- **Details:** **Type** (Story, Announcement, Event) first, then the announcement or event fields (date, place, video, link buttons) when it is one, key points, section and category, author and date, church, topics and series, story design, newsletter issue, and for editors the submitter's details or the AI agent's note.
- **Publish:** what is still needed, the review step, **Publish**, the public note for a live story, scheduling and Reject. A Contributor finds **Submit for review** here.

The bar at the top also has who is assigned, **Notes**, **Assign or set due date**, **History** (saved versions), **Layouts and parts** (starter and saved layouts, quick access, Use Markdown) and **Phone view**. **‹ Back** returns from History or Layouts to the tab you were on. Messages about the draft itself (changes requested, waiting for review, scheduled, rejected, published) stay at the top of the page.

Each line under "what is still needed" is a link: it opens the right tab and group and puts you in the field, including a photo without a description, or a gallery, button or video that is not finished.

**Phone view** draws the story as a phone does (390 pixels wide) while you can still type, drag and undo. Press it again for the full width. It changes nothing in the story.

**On a phone or tablet** the panel is a sheet. Open it with **Photos**, **Details** or **Publish** in the bar at the bottom; put it away with **Close**, the same button, Escape, or by touching the story. It puts itself away whenever you go back to writing, and sits above the on-screen keyboard while you type in it.

#### Moving photos and parts on the page

- **Drag a photo** where it should go. While you carry it the words move out of its way, so what you see is what readers get. Carry it to the left or right third of the column and it stands beside the words; drag it down and it goes down line by line, staying with the paragraph it starts in. Carry it to the middle and it sits between paragraphs, across the column. Where it cannot start as low as your pointer (the text after it is too short), it is shown where it will really be before you let go.
- **Size it.** Press a photo and drag the round handle at its corner. The bar also has **Left**, **Middle**, **Right**, **−** and **+** (with **+** past full width a photo becomes wide, then full width).
- **Move other parts** by the handle beside them (**⠿**), or by **⠿ Drag** in the bar on a phone or tablet. A line shows where the part will land; where it can't go (two columns into a column, more than 60 parts) the line turns red and says why. In a column the **▦** handle moves both columns. A photo dragged into a column takes the column's width.
- **Without dragging:** with a photo chosen, **Shift** and the arrow keys move it (up and down a line or a paragraph, left and right across); **Alt+Shift+Up/Down** and the bar's **Move up** and **Move down** do the same; with **⠿ Drag** focused the up and down arrows move the chosen part, also into and out of columns. Each move is announced.
- **Add photos.** Open the **Photos** tab (or press **Photos** in the bar): drag a photo onto the page, press it to add it where you are writing, or use **Add photos onto the page**. You can also drag files from the computer straight onto the page. These use the same upload as the Upload button, with its limits and checks; your words are saved first and the page is not reloaded. If you are still writing when a photo arrives, your cursor stays where it is. If the connection drops and it isn't known whether a photo arrived, the editor says so and asks the site before it saves again, so look under Photos before adding it a second time. A photo's description, caption, crop and credit stay with it wherever you move it.
- **Change your mind:** Escape (or a second finger, or leaving the window) cancels a drag and puts everything back; other keys do nothing while you are dragging. **Undo** takes back one move at a time. A save made while you drag keeps the story as it was before.
- **On a phone** (or a narrow window) a photo is always full width between paragraphs: dragging moves it between paragraphs, and side and size are stored and apply on wider screens. A swipe always scrolls; to drag a photo, press it for a moment first.
- Announcement flyers are always whole: they move up and down only, with no side or size.
- When you move a photo out from between two paragraphs that a drag had split, they become one again. Paragraphs you kept apart yourself, or gave their own spacing, stay as they are.

### Recordings (audio)

Add the **Audio** module (Images & video) to play a recording in a story: upload an MP3 or M4A (up to 60 MB; hidden details such as the recorder, place and cover art are removed) or link to an audio file, then give it a title and a **transcript**. **Show at the top** puts it under the headline. Without JavaScript, the draft page has an **Add a recording** form. Simple pages do not take audio.

### Video

Add the **Video** module (Images & video). It offers both kinds in one place:

- **Add a link (YouTube or Vimeo).** Best for anything longer than a couple of minutes.
- **Upload a short clip.** An MP4 with H.264 video (with AAC sound or none), up to 95 MB. iPhone clips recorded as "High Efficiency" (HEVC) and `.mov` files are refused with the reason: export them as MP4 (H.264) first, for example with a video editing app. Hidden details (names, dates, place, camera, chapters) are removed; the picture and sound are not re-encoded.

For an uploaded clip you can give a title, caption and video credit; choose a **poster picture** (one of the story's photos, or pause the video and press **Use this frame as the poster**); add **captions** (a VTT or SRT file, plain words only) and a **transcript**; make it **wider than the text**; **play silently on a loop** (readers can pause it; it does not start by itself for people who have reduced motion or data saving on); or **use it instead of the main photo** (the poster stays the picture in lists and sharing, and the story page uses the Standard design). Missing captions are pointed out but never stop publishing. Without JavaScript, the draft page has an **Add a video** form. Simple pages do not take uploaded clips.

**Media storage** (Settings, administrators) shows how much room photos, audio and video take and what is left of the limits.

### Story design (Standard, Feature, Photo essay)

The editor's **Settings** tab has a **Story design** group. It changes how the published story page looks; cards, lists, search and feeds are unaffected.

- **Standard** (the default): the usual story page.
- **Feature:** an opening photo (the first photo) running edge to edge of the window (up to 1600px wide, in a 2:1 shape on larger screens), a larger headline and summary, and an optional **drop cap**. The other photos are arranged by the Photo layout, as usual.
- **Photo essay:** the same wide opening photo, a narrower text column, then the other photos large, one after another in their order, with their captions. Photos you place in the text stay where you put them. The Photo layout is not used.

Feature and Photo essay need a suitable first photo, and the group says why when it is not: no photo; the first photo is placed inside the text (a `{{photo 1}}` line or a module); it is upright or nearly square (it must be at least 1.2 times as wide as it is tall); or it is too small (about 1200 x 675 pixels or more must remain after any zoom; 1600 pixels wide or more looks best); or it is only linked from another site, so its size can't be checked. Readers then see Standard; your choice is kept and applies once the photo is suitable. Announcements and events always use Standard, so a flyer is never cropped. A crop, focal point or "show the whole photo" set on a photo still applies.

The drop cap appears only when the story begins with an ordinary paragraph of at least 150 characters whose first character is a letter (not a quotation mark, number, heading, list, photo, link or bold text). It is decoration only: a screen reader, Listen, copying and search get the same text.

The note in this group is brought up to date after every save.

**Preview** shows the chosen design before you publish (and says when readers would see Standard). Whoever may edit a draft may choose its design. It is kept through saving, History, publishing, reopening, live edits, bulk edit and Studio publishing; the AI agent cannot set it.

### Submissions and Studio in the dashboard

- `/api/submit` makes no GitHub call and needs no GitHub settings (`SUBMISSIONS_TO` is no longer read). It keeps every check (Origin, honeypot, minimum fill time, rate limit, email checks, Turnstile, photo signatures) and then creates a `drafts` row (source `form`, status `new`) with its photos in `DATA_DIR/uploads`.
- **Confirmation links** sign the draft id (`d:<id>`). Confirming sets `email_verified` on the draft. Links from emails sent while submissions were pull requests (a bare PR number) are no longer honoured and answer "This link isn't valid."
- **Editor notifications** go through the same Resend settings as the confirmation email (`RESEND_API_KEY`, `EMAIL_FROM`): one email per active editor who has the setting on (a single request to Resend's batch endpoint, `EMAIL_API_URL` + `/batch`, one message per recipient and no BCC; a 429 is retried once after `retry-after`, at most 5 s), subject "New story submission: <title>", a link to `/admin/drafts/<id>`, and only the escaped title and church in the body. The emails and the Discord ping are sent in the background after the response, so the visitor never waits on them; a failure is logged (counts only) and never fails the submission. The optional Discord ping (`DISCORD_WEBHOOK_URL`) carries the title, church and dashboard link only, with Discord Markdown in the title and church escaped.
- **Tests.** `npm run build`, then `SCRATCH=/tmp/imc-e2e node scripts/test-editor-submissions.mjs` starts the mock email API and two copies of the built server itself (see the header) and checks all of the above, including Studio publishes to the database and the 503 behavior when the database can't be opened.

The visual **Gallery** module selects and reorders this draft’s photos with checkboxes and keyboard buttons, with two or three columns. Upload photos in Photo studio first. Descriptions follow each photo’s current alt text; crops follow Photo studio. A gallery needs at least two photos before publishing. Deleting a photo removes its gallery references without deleting other content. Duplicate and Undo preserve gallery order; reopening a published story remaps its photo references to the editable draft.

**Sections and columns (Story Builder v2).** Add a Section / columns module for a one- or two-column group. Select its child modules in the outline or canvas; insert after a child to keep new content in that column. Inspector buttons move children between columns or outside the section. Drag and Move up/down stay within the current column. Switching two columns to one concatenates their contents in reading order; duplication assigns new IDs throughout, and Undo restores the whole change. Phones stack columns in source order. Sections and their children share the existing 60-module and 20,000-character limits; sections cannot nest.

**Module formatting.** Select text in a paragraph or quote and use Bold, Italic or Link; keyboard activation returns focus and keeps the selected text. Formatting is an atomic Undo change and respects the overall text limit. Compatible text modules offer Left/Center/Right alignment; all modules offer Default/Compact/Normal/Relaxed spacing. These are fixed settings shared by private preview and public rendering; no arbitrary style input is accepted.

**Pull quote, Fact box, Timeline and Q&A (issue #195).** Pull quote and Fact box are in the Writing group of the Modules tab; Timeline and Q&A are in Layout & structure. A new one is empty; fill it in on the Module tab. Points, entries and questions each have **Move up**, **Move down** and **Remove**, with an **Add** button below (Undo brings a removed one back). Use **Pull quote** to repeat a line from the story in large type (Listen does not read it twice) and **Quote** for words that appear only once. Everything is plain text: no bold or links. A field that is too long says so under it and cannot be saved until shortened. Limits: pull quote 500 (name 120); fact box 8 points of 240; timeline 20 entries (label 60, text 600); Q&A 30 pairs (question 300, answer 3,000). Each module counts as one of the 60, and its text counts toward the 20,000 characters.

**Photo width and start line (issue #220).** Select an Image module outside a section. With **Size and alignment** set to Column width, Left or Right, two more fields appear:

- **Photo width**, a percent of the text width. A left or right photo is always drawn between about a quarter and half of the text width, so the words beside it keep room; a photo without a side can be any width from 20% to 100%.
- **Start line** (left and right only): how many lines into the text after the photo it starts. The text above it uses the full width. That text is every plain paragraph after the photo, over as many Paragraph modules as follow one another, up to the first heading, list, quote, other module, photo or the end of the story. The photo never starts below its end: the site works this out from the length of the text and stays on the safe side. When the photo has to start higher than you chose, a sentence under the field says so, for example "Starts at line 9: the text after it is too short for line 12." Without a paragraph right after it the photo starts at the top, and of several photos in a row only the first can start lower. A photo with a start line never shares its text with an earlier photo: if the one above is taller than the text beside it, the next paragraph begins below it.

Check the Preview. In a window under about 800px the Preview dialog shows the phone layout, with every photo full width. On screens narrower than 768px and when a reader makes the text very large, the photo takes the full width between paragraphs; on paper it does too, or, on wide paper, it starts at the top of its text. Wide and Full width do not use these fields but keep what you chose. Markdown `{{photo N left}}` markers have no width or start line.

**My saved layouts.** Editors can save up to50 private, named structures from the module library, then insert them after selection. They preserve module types, columns and approved visual settings while leaving out all story text, links, descriptions and photo choices. Insertion adds fresh IDs and one Undo step; a structure containing sections stays outside any current section. Layouts persist in SQLite (migration020); only their owner can list or delete them. Fill in the new modules' content and photos before publishing.

**Saved revision history.** Open Review & publish → Saved revision history to restore one of the latest 20 previous saved states. History survives reloads and includes editorial fields, modules, announcement settings and photo order, descriptions and crops. Restore saves your current edits first, refuses stale versions and changes only the editable draft; publishing remains a separate action. It keeps current uploads and restores metadata only for photos whose stable identity still matches. Deleted files are never recovered or attached to replacement uploads; missing module references are removed, missing Markdown markers become inert and a visible warning asks you to review the photos or flyer. History stores no submitter contact details, source URL, internal agent notes or file paths. Migration 021 keeps it in the existing SQLite database and backups; it is available only to signed-in editors, and unchanged saves do not consume history entries.
