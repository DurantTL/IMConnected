// The Help guides (issue #253): short, in plain words, one list. A guide is listed, found and named only for someone who
// may open its screen (and holds its `need`); a step with its own `need` or `screen` is left out for those who can't.
// Names of buttons go in “quotes”; the name of a screen goes without, and only where the person has that screen.
// scripts/test-search-help.mjs checks every guide for every kind of person, and every address and #id: add a guide here
// when a screen is added.
import { newMenu } from './admin-menu';
import { featureOn } from './features';
import { TYPE_FEATURE, readContentType } from './content-types';
import { matcher } from './settings-map';
import { inPlaceWords, zoneWords } from './organization';
import { can, mayOpenInRoleView, mayReview, sectionsOf, groupsOf, type Action, type Actor } from './permissions';

/** A permission, or: may review drafts, may turn some down, writes but can't publish or can publish what they write, may change or unpublish live stories. */
export type Need = Action | 'review' | 'turn-down' | 'writer' | 'publish-own' | 'edit-live' | 'unpublish';
export interface Step { text: string; need?: Need; screen?: string }
export interface Guide { id: string; title: string; words: string; screen: string; need?: Need; href: string; steps: (string | Step)[] }

const g = (id: string, screen: string, title: string, words: string, href: string, steps: (string | Step)[], need?: Need): Guide => ({ id, screen, title, words, href, steps, need });

// Written with the default words: guidesFor() says "church" and "Central Time" the organization's way.
export const GUIDES: Guide[] = [
  g('write-story', 'content', 'Write a new story', 'new create add start article news draft preview check', '/admin/content', [
    'Press “New” and choose “Story”.',
    'Give it a “Title” and a short summary, then write under “Story”.',
    'Press “Save changes”. It also saves by itself while you work.',
    'Press “Preview” at the top to see how it will look.',
  ], 'draft.create'),
  g('add-event', 'content', 'Add an event or announcement', 'calendar date meeting program coming up notice flyer bulletin', '/admin/content', [
    'Press “New” and choose “Event” or “Announcement”.',
    'Give it a “Title” and a few words about it.',
    'For an event, open “Announcement” in the story’s settings and fill in the “Event date”. The “Event location” is there too.',
    'The first photo you add is shown whole, as the flyer.',
  ], 'draft.create'),
  g('add-photos', 'content', 'Add and describe photos', 'picture image upload flyer lead alt text caption blind screen reader accessibility', '/admin/content', [
    'Open the story.',
    'Under “Add photos to this story”, choose up to 6 pictures and press “Upload”.',
    'Press “Details” under a photo. In “Alt text”, say what someone would see; screen readers say these words. A “Caption” is shown to everyone.',
    'To choose which picture comes first, press “Make lead” in the same place.',
    { text: 'To use a picture that is already on the site, press “Choose from library”.', need: 'media.use' },
  ], 'draft.create'),
  g('add-recording', 'content', 'Add a recording', 'audio sound mp3 m4a podcast sermon music listen transcript upload', '/admin/content', [
    'Open the story in the editor.',
    'Under “Modules”, open “Images & video” and press “Audio”.',
    'Choose an MP3 or M4A file and press “Upload recording”, or paste a link to an audio file.',
    'Add a “Title” and a “Transcript”, so people who can’t hear it can read it. Tick “Show at the top, under the headline” if it is the main thing.',
    'Press “Save changes”.',
  ], 'draft.create'),
  g('add-video', 'content', 'Add a video', 'video mp4 youtube vimeo clip captions subtitles loop upload poster', '/admin/content', [
    'Open the story in the editor.',
    'Under “Modules”, open “Images & video” and press “Video”.',
    'For a long video, choose “Add a link” and paste a YouTube or Vimeo address. For a short clip, choose “Upload a short clip”, pick an MP4 file and press “Upload video”.',
    'Choose a “Poster picture”, or play the video and press “Use this frame as the poster”. Add a captions file and a transcript if anyone speaks.',
    'Press “Save changes”.',
  ], 'draft.create'),
  // One per content type (issue #259), listed only while that type is on (asOn below).
  g('type-video', 'content', 'Add a video item', 'video watch youtube vimeo clip sermon', '/admin/content', [
    'Press “New” and choose “Video”.',
    'Under “Modules”, open “Images & video”, press “Video” and paste a YouTube or Vimeo address, or upload a short clip.',
    'The video is shown under the headline. Press “Publish” when it is ready.',
  ], 'draft.create'),
  g('type-audio', 'content', 'Add a podcast or audio item', 'podcast audio sermon interview episode recording listen', '/admin/content', [
    'Press “New” and choose “Podcast or audio”.',
    'Under “Modules”, open “Images & video”, press “Audio”, then upload a recording or paste a link to one.',
    'The recording is shown under the headline. Press “Publish” when it is ready.',
  ], 'draft.create'),
  g('type-gallery', 'content', 'Add a photo gallery', 'gallery pictures photos album', '/admin/content', [
    'Press “New” and choose “Photo gallery”.',
    'Under “Add photos to this story”, choose at least two pictures and press “Upload”. Write a “Caption” under each.',
    'The pictures are shown large, in their order. Press “Publish” when it is ready.',
  ], 'draft.create'),
  g('type-live', 'content', 'Announce a live stream', 'live stream livestream broadcast service watch time', '/admin/content', [
    'Press “New” and choose “Live stream”.',
    'In the story’s settings, open “Live stream” and fill in the “Start time” and the “Watch link” from YouTube or Vimeo. An “End time” is optional.',
    'Readers see when it begins. Afterwards the same page plays the recording.',
  ], 'draft.create'),
  g('type-document', 'content', 'Add a document', 'document pdf bulletin form report download file', '/admin/content', [
    'Press “New” and choose “Document”.',
    'Give it a title and, if you like, a summary and a main photo as its cover.',
    'In the story’s settings, open “Document”, choose the PDF and press “Upload document”. Author details are removed; check that nothing private is on the pages themselves.',
    'Press “Publish” when it is ready. Readers can open it or download it.',
  ], 'draft.create'),
  g('library', 'media', 'Put a photo in the photo library', 'upload picture image reuse save', '/admin/media#upload', [
    'Open “Add a photo to the library”.',
    'Choose the picture, say what is in it under “Description”, then press “Add photo”.',
    'Everyone here who can use the photo library will see it.',
  ], 'media.use'),
  g('submit', 'content', 'Send your draft to an editor', 'submit review finished done approve waiting', '/admin/content', [
    'Open your draft and press “Submit for review”, then “Yes, submit it for review”.',
    'You can read it but not change it while it waits.',
    'To fix something first, press “Withdraw from review”.',
  ], 'writer'),
  g('publish-own', 'content', 'Publish a story you wrote', 'post live website put online my own draft approved schedule later time date tomorrow', '/admin/content', [
    'Find your draft under Content and open it. Do the same for a draft someone has already approved.',
    'Press “Publish” at the top (“Review & publish” on a phone). Fix anything listed under “Check before publishing”, then press the “Publish” button below it.',
    'To publish later, open “Publish at a set time” instead, choose a day and time (Central Time) and press “Schedule”.',
    { text: 'If you decide against it, open “Reject this draft” there and press “Reject draft”.', need: 'turn-down' },
  ], 'publish-own'),
  g('publish', 'review', 'Check a waiting draft and publish it', 'post live website approve review story schedule later time date tomorrow', '/admin/review', [
    'The draft that has waited longest opens first. Choose another from the list if you like.',
    'Look at “Before publishing” and fix anything listed there.',
    'Press “Publish”, then “Yes, publish now”.',
    'To publish later, press “Schedule” instead, choose a day and time (Central Time), then press “Schedule it”.',
    'To change your mind, open the draft in the full editor and press “Unschedule”.',
  ], 'review'),
  g('send-back', 'review', 'Send a draft back, or turn it down', 'changes feedback fix return writer note reject restore undo recover', '/admin/review', [
    'Open the draft. For one that is waiting for review, press “Ask for changes”, say what to change, then press “Send it back”.',
    { text: 'To turn a draft down instead, press “Reject”, then “Reject draft”.', need: 'turn-down' },
    { text: 'To bring one back, choose “Rejected” under Content, open it and press “Restore draft”. Its photos are kept for 30 days.', need: 'turn-down' },
  ], 'review'),
  g('fix-live', 'content', 'Change a story that is already on the site', 'edit fix mistake typo correction update published', '/admin/content?status=published', [
    'Choose “Published”, find the story and press “Edit”. If a change was already started, the button there carries on with it.',
    'Make your change, then press “Publish” at the top (“Review & publish” on a phone).',
    'To tell readers about it, choose “Updated” or “Correction” there. You will see the note before anything goes live.',
    'Press “Publish changes”.',
  ], 'edit-live'),
  g('unpublish', 'content', 'Take a story off the site', 'unpublish remove delete hide published', '/admin/content?status=published', [
    'Choose “Published” and tick the story.',
    'Press “Unpublish” and confirm. Nothing is deleted, and you can publish it again.',
  ], 'unpublish'),
  g('find', 'content', 'Find something', 'search look jump filter where is', '/admin/content', [
    'Press the search button at the top, or Ctrl+K (Command+K on a Mac), and type part of a title, or the name of a screen or setting.',
    'Under Content, the search box looks in titles, churches, authors and text. “Filters” narrows the list.',
  ]),
  g('email-newsletter', 'newsletters', 'Build an email newsletter from live stories', 'email newsletter edition blocks mailchimp constant contact html copy send preview phone', '/admin/newsletters', [
    'Start an edition, then add live stories. “Add” also offers text, headings, buttons, pictures and more.',
    'Choose a ready-made look under “Design”, and give the edition a subject line under “Send”.',
    'Press “Save”, check the computer and phone previews, then use “Copy the HTML” and paste it into your email service.',
    'Nothing is sent from here. Your email service fills the unsubscribe link and postal address.',
    'If an administrator has connected a newsletter service, “Create a draft” under “Send” puts it there for you to check and send.',
  ]),
  g('social', 'social', 'Make pictures and words for social networks', 'social facebook instagram threads linkedin post story square carousel video quote event share caption plan', '/admin/social', [
    'Press “New post”, choose a story, event or newsletter and what to make, then “Make the pictures”.',
    'Change the words, photos and colors of each picture and press “Save changes”. Under “Words”, check the words for each network.',
    'Press “Save every picture, both sizes” for a ZIP file, or make a video under “Video”.',
    'Under “Post”, copy the words, open the network, add the pictures yourself, then press “I posted it”.',
    'If an administrator has connected the Facebook Page, you can also post to Facebook and Instagram from here. You see exactly what will go out before anything is posted, now or at a set time. If a post did not go out, or may have, Home says so.',
  ]),
  g('social-connect', 'social-connect', 'Connect Facebook and Instagram', 'facebook instagram meta connect social accounts post straight app secret', '/admin/social/connect', [
    'First make your own Meta app (the steps are on the page), then enter its app ID and secret and press “Save”. You will be asked for your second step.',
    'Press “Connect with Facebook”, allow what it asks, then choose your Page. Instagram comes with it when a business or creator account is linked to the Page.',
    '“Send a check” only reads the account names. “Disconnect” forgets the sign-in and cancels times set for posting. The app’s details are under “Your Meta app”.',
  ], 'social.connect'),
  g('newsletter-services', 'newsletter-services', 'Connect a newsletter service', 'mailchimp constant contact brevo kit resend connect key audience sender draft', '/admin/newsletter-services', [
    'Under “Connect”, enter the key from your newsletter service and press “Save”. You will be asked for your second step.',
    'Under “Choose”, pick the service, the audience and the sender that editions should use, then press “Save choice”.',
    'In the builder, open “Send” and press “Create a draft”. You check it and send it in the service itself. This site never sends it.',
  ]),
  g('studio', 'designs', 'Make a design for a story in Studio', 'studio design poster layout words photo shape phone template free canvas', '/admin/designs', [
    'Open the story, then press “Designs” and choose one of the starting ideas.',
    'Drag words and photos where you want them, or select one and use the fields. The arrow keys move it too.',
    'Choose another size at the top to arrange it for phones or social posts. Each size keeps its own places.',
    'Press “Save design”. If the design opens the story, that is a change of the story too: readers see it after you publish.',
  ]),
  g('studio-opening', 'designs', 'Open a story with a design', 'studio opening header hero top of story page design website phone scroll scenes', '/admin/designs', [
    'Open the design for the story, then press “Use as this story’s opening”. You can also choose it in the story’s Settings, under “Story design”.',
    'Publish the story, or press “Publish changes”. Readers see the design as it was at that moment.',
    'If you change the story’s title or summary later, press “Use the story’s words in the design” in Studio. Until they match, readers see the ordinary opening.',
    'To go back, press “Use the ordinary opening” and publish again.',
  ]),
  g('studio-save', 'designs', 'Save a design as a picture or video', 'studio download export png mp4 video picture social post story image', '/admin/designs', [
    'Open the design and press “Save as picture or video”.',
    'Choose Picture or Video, and a size. A video can have its parts arrive gently, or stay still.',
    'Press “Save”. The file is made on this computer and nothing is uploaded.',
  ]),
  g('audience', 'audience', 'See how many people read the site', 'visitor numbers views statistics traffic analytics readers most read campaigns spreadsheet cookies privacy', '/admin/audience', [
    'Choose 7, 28 or 90 days, or 12 months. The finished days are compared with the same days of the time before; today is not over, so it is left out.',
    'The numbers count page views, not people, and some visitors are not counted at all.',
    'Press “Save as a spreadsheet” to take the numbers with you.',
  ], 'audience.view'),
  g('campaign-links', 'audience', 'Make a link and QR code for a poster or email', 'campaign links qr code poster bulletin email social utm print arrivals track', '/admin/audience/links', [
    'Under “New link”, give it a name, choose the page it goes to and where it will be used, then press “Make the link”.',
    'Press “Copy link” to paste it into an email or post. For paper, open the link and press “Download SVG (for print)” or “Download PNG”, or “Printable page”.',
    'Print a code at least 1 inch wide, larger for a poster read from a distance, and keep its white edge.',
    'Scan a printed code with a phone before you make many copies. The code keeps working even if the link is archived or deleted here.',
    'Open a link to see its arrivals. An arrival is one opening of the link, not a person. Numbers under 3 are not given exactly, also when there were none.',
  ], 'audience.links'),
  g('google-search', 'audience', 'See what people search on Google', 'search console words queries google clicks position page one improve story', '/admin/audience/search', [
    'Open Audience, then “Google search”. Choose 28 days, 3 months or 12 months.',
    '“Close to the top of Google” lists words that show this site near the end of page one or on page two. Press “Improve this story” to edit the live story, or “Write a story” to start a draft with the words saved as a private note.',
    'Google’s figures arrive 2 to 3 days late, and reading them can take a minute or two. Press “Get the latest” to ask again. Nothing is published or changed by itself.',
  ], 'searchconsole.view'),
  g('search-console-connect', 'audience', 'Connect Google Search Console', 'google search console connect app client id secret sign in property', '/admin/audience/search/connect', [
    'Open Settings, then Search Console. The screen lists the steps at Google: make your own “Personal” app with the Google account that sees this website in Search Console, add the redirect address shown and turn on the Search Console API.',
    'Paste the client ID and client secret, press “Save”, then “Sign in with Google”.',
    'Choose the property for this website. It can only read; “Disconnect” ends the sign-in and removes the figures kept here.',
  ], 'searchconsole.connect'),
  g('calendar', 'calendar', 'See what is coming up', 'calendar dates schedule due events month', '/admin/calendar', [
    'The calendar shows one month: what will publish, what is due, events and published stories.',
    'The links beside “Show” turn each kind on and off.',
    'Open an entry to work on it.',
  ]),
  g('my-work', 'my-work', 'See what is waiting for you', 'tasks assigned due to do notes', '/admin/my-work', [
    'My work lists your drafts, soonest due first.',
    { text: 'To give a draft to someone, open it and choose “Assign or set due date”.', need: 'review' },
    'To leave a message about a draft, open it and choose “Notes”.',
  ]),
  g('account', 'account', 'Your password, devices and emails', 'security login sign in lost phone notifications messages quiet hours stop', '/admin/account', [
    'Under “Change password”, type your current password, a new one twice, and a code from your authenticator app (a recovery code or passkey works too). If you sign in with Google or Microsoft and have no password, it says “Set a password”.',
    'Under “Your devices”, sign out any device you don’t know.',
    'Under “Notifications”, tick the emails you want, choose how often, then press “Save”.',
    'Under “Dark mode”, choose Device, Light or Dark, then press “Save”.',
  ]),
  g('profile', 'profile', 'Change how your name shows on the site', 'byline photo biography author about me', '/admin/profile', [
    'Fill in your name, title, a short bio and a photo.',
    { text: 'Press “Save profile” or “Create my profile”.', need: 'author.manage' },
    'If someone has to approve it, press “Send for approval”. Readers keep seeing the approved version until then.',
  ]),
  g('authors', 'authors', 'Give a writer their own page', 'author profile byline writer', '/admin/authors', [
    'Type the name and press “Add author”.',
    'Tick “Show this profile to readers” and save. The page appears once a published story is signed with that name.',
  ]),
  g('churches', 'churches', 'Give a church or school its own page', 'church school club directory', '/admin/churches', [
    'Type the name, choose the type and press “Add entry”.',
    'Tick “Show this entry to readers” and save. The page appears once a published story names it.',
  ]),
  g('topics', 'topics', 'Group stories by topic or series', 'tags topic series parts related', '/admin/topics', [
    'Add a topic or a series here.',
    'Then choose it in a story’s settings, under “Topics and series”.',
  ]),
  g('pages', 'pages', 'Make a page such as About or Contact', 'about contact page static', '/admin/pages', [
    'Type a title and press “New page”.',
    'Write it, then press “Publish…” and confirm. Every photo needs a description first.',
  ]),
  g('family-notices', 'family-notices', 'Approve a family notice', 'obituary obituaries wedding anniversary birthday birth new member family announcement approve', '/admin/family-notices', [
    'Open a notice that is waiting. Check the names, the dates, the words and the photo.',
    'Press “Approve and put on the website”. Nothing shows to readers before that.',
    'To decline it press “Don’t use it”. To remove one that is showing, press “Take off the website”.',
    'Press “Add a notice” to type in one that came to the office.',
  ], 'family.manage'),
  g('family-settings', 'family-settings', 'Choose which family notices can be sent', 'family notices minimum years age anniversary birthday search engines', '/admin/family-notices/settings', [
    'Tick the kinds families can send.',
    'Set where anniversaries and birthdays start. 0 means any number.',
    'Tick “Let search engines list family notices” only if families expect that, then press “Save”.',
  ], 'family.settings'),
  g('magazine', 'magazine', 'Plan the monthly magazine', 'print magazine month issue layout copy sections order deadline', '/admin/magazine', [
    'Choose the month along the top.',
    { text: 'Under “Not in an issue yet”, press “Add” beside each item you want.' },
    { text: 'Choose a section beside an item and press “Move”. “Move up” and “Move down” set the order.', need: 'magazine.manage' },
    'Press “Copy all text for layout” and paste it into your design program.',
  ]),
  g('magazine-dates', 'magazine', 'Set a magazine theme and deadlines', 'print magazine theme stories due ads due date calendar', '/admin/magazine?tab=dates', [
    'Open “Themes and deadlines”.',
    'Type the “Theme” and choose the dates for each issue.',
    'Press “Save themes and deadlines”. The dates show on the calendar.',
  ], 'magazine.manage'),
  g('magazine-sections', 'magazine-sections', 'Set up magazine sections', 'print magazine sections order rename hide', '/admin/magazine/sections', [
    'Type a name under “New section” and press “Add”, or press “Start with a common set” while the list is empty.',
    'Use “Move up” and “Move down” to set the printed order.',
    'A section that items use can be hidden with “Hide”, not removed.',
  ], 'magazine.manage'),
  g('issue-cover', 'issues', 'Give a newsletter issue a cover', 'newsletter magazine issue editor note headline', '/admin/issues', [
    'Press “Cover and note” on the issue.',
    'Add a cover photo and describe it. A headline, a note and a cover story are optional.',
    'Press the “Save issue” button.',
  ]),
  g('invite', 'editors', 'Invite someone', 'new person user editor account add team', '/admin/editors#inv-name', [
    'Open “Invite someone” and enter their name, email and role.',
    'Press “Send invite”. If the page shows an invite link, copy it and send it to them yourself.',
  ], 'people.manage'),
  g('roles', 'roles', 'Choose what a role can do', 'permissions rights access custom', '/admin/roles#rl-new', [
    'Open “Add a role”, name it and press “Add role”.',
    'Tick what it may do and press “Save changes”.',
    'Press “See the dashboard as this role” to check it. Nothing can be changed in that view.',
  ]),
  g('features', 'features', 'Turn parts of the site on or off', 'features events announcements newsletter calendar churches topics listen submit form hide disable enable', '/admin/features', [
    'Tick what your readers need, and untick the rest.',
    'Press “Save”. What is off is hidden everywhere. Nothing is deleted, and turning it on again brings it back.',
  ]),
  g('search', 'search', 'Help readers find stories', 'search typo spelling mistakes synonyms same meaning first result found nothing', '/admin/search', [
    'Leave “Forgive typing mistakes” ticked, so a mistyped word like gardn still finds garden.',
    'Under “Words that mean the same”, type words separated by commas, such as kids, children, and press “Add”.',
    'Under “Show a story first”, type the words and choose a story.',
    'To see what readers miss, tick “Keep searches that found nothing” and press “Save”. Nothing about who searched is kept.',
  ]),
  g('google', 'google', 'Choose how search engines and AI see the site', 'google seo sitemap search console ai crawlers robots sharing', '/admin/google', [
    'Tick or untick “Let AI companies use public pages to train their models” and “Let AI search tools find the site”, then press “Save”. These are requests, which well-behaved crawlers follow.',
    'Under “Sitemaps” are the two lists of pages that update themselves.',
    'Under “Tell Google about the sitemap” are the steps to do once in Google Search Console.',
    'For one story, open it and use “Search and sharing” under Settings.',
  ]),
  g('publishing-rules', 'publishing-rules', 'Choose what has to happen before publishing', 'publishing rules second person approve summary alt description transcript confirm ask required', '/admin/publishing-rules', [
    'Tick what you want: a second person to approve, things every story needs, or asking once more before publishing.',
    'Press “Save” and enter your authenticator code if asked. Drafts that don’t meet a rule say what is missing.',
  ]),
  g('old-links', 'redirects', 'Forward an old link', 'redirect forward old address url broken not found 404 moved website import csv', '/admin/redirects#add', [
    'Under “Add a forward”, enter the “Old address” and the “New address”, then press “Add forward”. An old folder ends in /*.',
    'A forward only works while there is no page at the old address. To check, enter it under “Try an address” and press “Try it”.',
    'To add many at once, open “Import from a file”, choose the file and press “Preview the import”. Nothing changes until you confirm.',
    'Under “Missed addresses” you can see what people could not find, once you press “Start keeping them”.',
  ]),
  g('site-check', 'site-check', 'Find things to fix on the site', 'site check broken link missing description author large photo old event problem health', '/admin/site-check', [
    'The list shows what could trip up a reader: photos with no description, stories with no author, past events still featured, broken links and large photos.',
    'Press “Open” beside a line, fix it and publish. It then leaves the list.',
  ]),
  g('storage', 'storage', 'See how much room photos and video take', 'storage disk space full photos audio video uploads limit', '/admin/storage', [
    'The first table shows what is on the site and what drafts hold.',
    'Under “Upload limits” is what is left for recordings and videos, and the largest file allowed.',
  ]),
  g('organization', 'organization', 'Change the site’s name and time zone', 'organisation publisher tagline description contact email clock wording', '/admin/organization', [
    'Change the name, tagline, description, publisher, contact email or time zone.',
    'Say what one of your places is called, such as school, campus or region.',
    'Under “Area served” and “What the organization is called”, say where your readers are and what to call you, such as union or school.',
    'Press “Save”. Words you wrote yourself under Header and footer stay as they are.',
  ]),
  g('menu', 'navigation', 'Change the links at the top of the website', 'menu navigation header link', '/admin/navigation', [
    'Change a link’s label or address, and tick its box to show it.',
    'Press “Save website menu”.',
  ]),
  g('sections', 'sections', 'Rename or add a section or category', 'section category area order', '/admin/sections', [
    'Change the names, descriptions, order or categories.',
    'To add a category, type its name in that section and press “Add category”.',
    'Press “Review changes”, read the list, then press “Save these changes”.',
    'To add a whole section, press “Add a section”, fill it in, press “Review the new section”, then “Add this section”.',
  ]),
  g('groups', 'groups', 'Set up conferences or groups', 'conference region campus edition union team tag communicator', '/admin/groups', [
    'Under “What you call one”, say what your groups are, such as conference, region or campus.',
    'Type a name under “Add one” and press “Add”.',
    'Press “Save” after you change a name. One that is in use can be retired with “Retire”, so it is not offered again.',
    'One with a published story has its own page: press “View page”. To narrow section pages by it, tick “Let readers filter section pages” and press “Save”.',
  ]),
  g('languages', 'languages', 'Offer stories in other languages', 'language translate translation spanish french bilingual main', '/admin/languages', [
    'Under “Main language of the site”, choose the language your stories are usually written in.',
    'Tick the other languages under “Other languages stories may be written in”, then press “Save”.',
    'Menus, buttons and emails are not translated: only the stories you write.',
  ]),
  g('versions', 'content', 'Make a version of a story in another language', 'translate translation language spanish version machine checked', '/admin', [
    'Open the story and go to “Languages”. Choose a language and press “Make the version”. You get a copy to translate.',
    'Translate the words, check the photo descriptions, then publish it like any other story.',
    'A translation made by a machine can’t be published until an editor presses “I have checked this translation”. If someone else changes it after that, an editor checks it again. A copy made from it with “Make the version” is checked separately.',
    'Readers of either story see “Read this in” once both are live.',
  ]),
  g('website', 'website', 'Change the home page while you see it', 'front page website builder preview click block phone computer hide move design', '/admin/website', [
    'Press a part of the page in the picture, or its name in the list.',
    'Show or hide it, move it up or down, or change its words. “Top stories” also has the front page design.',
    'Press “Phone” to see it on a phone. Press “Save to website” when you are happy.',
  ], 'homepage.manage'),
  g('website-menu', 'website', 'Change the menu while you see it', 'navigation links header website preview', '/admin/website/menu', [
    'Press a link in the list or in the picture. Change its words or address, move it, or press “Add a link”.',
    'Press “Save to website” when you are happy.',
  ], 'navigation.manage'),
  g('website-colors', 'website', 'Change the website colors while you see them', 'theme color accents website preview', '/admin/website/colors', [
    'Choose a color theme and look at the picture.',
    'Press “Save to website” when you are happy.',
  ], 'appearance.manage'),
  g('homepage', 'homepage', 'Change the home page', 'front page layout blocks order hide design', '/admin/homepage#design-help', [
    'Choose a front page design, show or hide each block, and move blocks up or down.',
    'Press “Preview” to look, then “Save layout”.',
  ]),
  g('homepage-parts', 'homepage', 'Add a part to the home page', 'quote verse quick links photo text gallery questions answers faq countdown giving button people', '/admin/homepage#design-help', [
    'Open “Add a part” and choose one, such as a quote, quick links, a photo gallery or a button.',
    'Fill in its fields under its row. Choose each photo and describe it.',
    'Move it where you want it, press “Preview” to look, then “Save layout”.',
  ], 'homepage.manage'),
  g('interactive-parts', 'homepage', 'Add a poll, quiz, slider or map to the home page', 'interactive reader poll bible quiz story slider magazine page turn map before after timeline votes reset', '/admin/homepage#design-help', [
    'Open “Add a part” and choose one under “Interactive”, such as a reader poll or a Bible quiz.',
    'Type its questions or entries, or choose its photos, then press “Preview” and “Save layout”.',
    'A poll keeps only the number of votes for each answer. To start again, press “Reset the votes” in its fields. Removing the poll deletes its votes when you save.',
  ], 'homepage.manage'),
  g('style-guide', 'style-guide', 'Make a style guide', 'brand voice wording words colors lettering logo copy print public link', '/admin/style-guide', [
    'Tick “Use a style guide” and press “Save”. Colors and lettering fill themselves in.',
    'Change the suggested words to yours, and add preferred wording under “Write this” and “Instead of”.',
    'Press “Open the style guide” to read or print it, or “Save a copy” to send it to someone.',
  ], 'guide.manage'),
  g('read-guide', 'style-guide', 'Read the style guide', 'brand voice wording names dates photos logo colors how we write', '/admin/style-guide/read', [
    'The whole guide is on one page. Use your browser’s Print to print it, or press “Save a copy”.',
    'While you edit a draft, “Wording suggestions” lists words the guide would say differently. Nothing changes unless you press “Replace”.',
  ]),
  g('header-footer', 'header-footer', 'Change the words at the top and bottom of every page', 'header footer contact masthead', '/admin/header-footer', [
    'Edit the words and links, or untick a part to hide it.',
    'Press “Save header and footer”.',
  ]),
  g('colors', 'appearance', 'Change the site’s colors', 'colour theme accent look style', '/admin/appearance', [
    'Choose a color theme.',
    'Look at the live preview, or press “Preview the home page”, then “Save appearance”.',
  ]),
  g('site-fonts', 'appearance', 'Change the fonts and style of the site', 'font lettering headline style set card header design look', '/admin/appearance', [
    'Press a style set, or choose fonts and styles one by one.',
    'Check the live preview (on a phone, press “Show preview”).',
    'Press “Save appearance”. “Back to today’s look” puts the fonts and styles back.',
  ]),
  g('motion', 'appearance', 'Choose how the public site moves', 'motion animation movement still calm cinematic lively gentle', '/admin/appearance', [
    'Under “Motion”, press None, Gentle, Lively or Cinematic, or set each effect on its own.',
    'Use a Preview button to watch it (the side preview holds still).',
    'Press “Save appearance”. “As it is today” brings back the movement the site started with.',
  ]),
  g('backups', 'backups', 'Check that backups are on', 'backup copy google drive safe restore', '/admin/backups', [
    'This page says whether backups are on, and when the last one worked.',
    'If they are off, the page says what is missing.',
  ]),
];

/** The screens of this person's menu, under the names guides use. */
export function openScreens(actor: Actor): Set<string> {
  // The Newsletter group is one of two screens (issue #275): with one of them it stands for that one only.
  const names = (group: { key: string; href: string }) => (group.key === 'photos' ? 'media' : group.key !== 'newsletter' ? group.key : group.href === '/admin/issues' ? 'issues' : group.href === '/admin/social' ? 'social' : 'newsletters');
  return new Set(newMenu(actor).flatMap((group) => [names(group), ...group.items.map((i) => i.key)]));
}

/** The screen a dashboard page belongs to, from its `current` key (layouts/Admin.astro). */
export const helpScreen = (current: string | undefined): string =>
  !current ? '' : ['drafts', 'announcements', 'events', 'published'].includes(current) ? 'content' : current;

export interface ShownGuide { id: string; title: string; href: string | null; steps: string[] }

/** A guide as the features that are on leave it (issue #296): none when everything it is about is off. */
function asOn(x: Guide): Guide[] {
  const events = featureOn('events'), announcements = featureOn('announcements');
  if (x.id === 'calendar' && !events) return [{ ...x, words: x.words.replace(' events', ''), steps: x.steps.map((s) => (typeof s === 'string' ? s.replace(' events and', ' and') : s)) }];
  const type = x.id.startsWith('type-') ? readContentType(x.id.slice(5)) : '';
  if (type) return featureOn(TYPE_FEATURE[type]) ? [x] : [];
  if (x.id === 'versions' && !featureOn('languages')) return []; // issue #271
  if (x.id !== 'add-event' || (events && announcements)) return [x];
  if (!events && !announcements) return [];
  return events
    ? [{ ...x, title: 'Add an event', words: x.words.replace(' notice flyer bulletin', ' flyer'), steps: ['Press “New” and choose “Event”.', ...x.steps.slice(1)] }]
    : [{ ...x, title: 'Add an announcement', words: 'notice flyer bulletin new create', steps: ['Press “New” and choose “Announcement”.', x.steps[1], x.steps[3]] }];
}

/** The guides this person may read, those of the screen they came from first; with a query, those that match it. */
export function guidesFor(actor: Actor, query: string, on: string, viewing = false): ShownGuide[] {
  const open = openScreens(actor);
  // Could they do this somewhere: in a section of theirs, in any (an all-sections right), or with something they started.
  const own = { createdBy: actor.id, source: 'editor', status: 'new', everLive: false, scheduled: false, reviewState: 'draft' };
  const groups = [...groupsOf(actor), ''];
  const somewhere = (action: Action, ...items: object[]) => [...sectionsOf(actor), 'news'].some((section) => groups.some((group) => items.some((item) => can(actor, action, { section, group, createdBy: null, ...item }))));
  const publishesOwn = can(actor, 'draft.create') && somewhere('draft.publish', own);
  const may = (need?: Need): boolean => {
    if (!need) return true;
    if (need === 'review') return mayReview(actor);
    if (need === 'writer') return can(actor, 'draft.create') && !publishesOwn;
    if (need === 'publish-own') return publishesOwn;
    if (need === 'turn-down') return somewhere('draft.reject', { source: 'form', status: 'new' }, own);
    if (need === 'edit-live' || need === 'unpublish') return can(actor, 'story.list') && somewhere(need === 'unpublish' ? 'story.unpublish' : 'story.edit', {}, own);
    return can(actor, need);
  };
  const say = (text: string) => inPlaceWords(text).replaceAll('Central Time', zoneWords());
  const match = query.trim() ? matcher(query) : null;
  const listed = GUIDES.flatMap((x) => asOn(x)).filter((x) => open.has(x.screen) && may(x.need)).flatMap((x) => {
    const rank = match ? match(say(x.title), `${x.title} ${x.words}`) : 0;
    return rank === null || (query.trim() && !match) ? [] : [{ guide: x, rank }];
  });
  listed.sort((a, b) => b.rank - a.rank || Number(b.guide.screen === on) - Number(a.guide.screen === on));
  return listed.map(({ guide }) => ({
    id: guide.id,
    title: say(guide.title),
    href: viewing && !mayOpenInRoleView(guide.href.split(/[?#]/)[0]) ? null : guide.href,
    steps: guide.steps.map((s) => (typeof s === 'string' ? { text: s } : s)).filter((s) => may(s.need) && (!s.screen || open.has(s.screen))).map((s) => say(s.text)),
  }));
}
