# Visitor numbers

The **Audience** screen shows how often pages of the public site are opened, which stories are read, and how people
arrived. It counts **page views, not people**, without cookies and without keeping anything about a visitor.

It is **off** until an administrator turns it on under Settings, **Features** ("Visitor numbers"). While it is off,
public pages are exactly as they were, the counting address answers "not found" and nothing is stored. Turning it off
later keeps the numbers already counted.

## What is kept

Only daily totals, by the organization's day (Central Time unless it was changed):

| Table | What one row holds |
| --- | --- |
| `audience_pages` | a day, the address of one of our own pages, a number of views |
| `audience_sources` | a day, the other website's **host name** (such as `google.com`), a number of arrivals |
| `audience_campaigns` | a day, `utm_source`, `utm_medium`, `utm_campaign`, a number of arrivals |
| `audience_days` | a day the server was counting, and whether its totals are still kept |

## What is not kept

No cookie is set and nothing is stored in the browser. No IP address, browser name, device, fingerprint, account,
time of day or single visit is stored or logged. No referring path or query is ever sent by the page, and words typed
into search are not counted or kept. An IP address is held in memory only, to limit how fast one
sender can report, and is forgotten at most a minute and a quarter after its last report, also when nobody else visits.

## A sentence for a privacy page

> We count how often our pages are opened, as daily totals. We use no cookies for this, we do not store your IP address
> or anything that identifies you or your device, and if your browser asks not to be tracked you are not counted at all.
> When you follow a link from one of our newsletters or posts, we also count which newsletter or post it was in.

That sentence is true only while the organization's own links are. **Campaign tags are kept as you wrote them**, so
never put a person's name, email address, telephone number or personal code in a link (see "Limits").

## How counting works

A script of under 1 KB is added to public pages. When a page has been visible for one second it sends the page's
address to `POST /api/count`; for an arrival it adds the referring host name and any campaign tags. This works for
pages from the server's page cache, from Cloudflare or the browser's cache, pages built ahead of time, and a page
brought back with the Back button. A reload, Back, Forward or a restored tab is a view, never a second arrival.

**Not counted:**

- browsers with Do Not Track or Global Privacy Control on;
- browsers without JavaScript, and blockers that stop the script or the request;
- most robots (they don't run scripts; others are turned away by their name), and driven or headless browsers;
- anyone whose browser holds a dashboard sign-in cookie. Only the presence of the cookie is looked at; no session is
  opened or read. A cookie left from an old sign-in also keeps that browser out;
- previews, the dashboard, the 404 page, the email confirmation page, pages only loaded ahead of time, pages in a frame;
- a page left within a second.

So the numbers are a careful low estimate. They can also be pushed up by someone who sets out to send false reports:
the address is public, and the limits (120 a minute from one address, 3,000 a minute in all) only keep it small. While
such a flood lasts it can also **push real views out**, because the 3,000 are for everyone together. The same goes for
the 200 websites and 100 campaigns a day: false ones can use them up, and real ones then count as "Other". When any
report was over a limit the Audience screen says "Some views were not counted today" (kept in memory, so a restart
forgets it).

## Behind a proxy: TRUST_PROXY

If the site is behind a reverse proxy or Cloudflare and `TRUST_PROXY` is not set, all visitors look like one address to
the server and share the 120 a minute. When a request arrives with a forwarding header and `TRUST_PROXY` is unset, both
Audience screens say that this may be happening to people with `audience.manage` (anyone can send such a header to a server
reached directly, so set it only when there really is a proxy). What to set is in [OPERATIONS.md](OPERATIONS.md). Only the
fact is remembered, in memory, never an address.

## Limits

- Only addresses of pages a visitor can open are counted (a profile, church, topic or series only while it has a live
  story). Anything else is dropped.
- The page numbers of a list count as the list.
- At most 200 websites and 100 campaigns a day; the rest are added together.
- Private host names (`.local`, `.home`, `.lan`, `.internal`, `.corp`, single words) and address numbers count as
  "Other", without the name.
- A campaign tag is made lower case, spaces become dashes, and only letters, numbers, `.`, `-` and `_` are kept, up to
  40 characters. What is clearly an email address or a telephone number is dropped, also when it is
  written with dashes or split over the three tags. That is a safety net, not a promise: it can't know a name, an address written another way or a
  personal code, so never put one in a link.
- A campaign with fewer than 3 arrivals in the period is not named on the screen or in its spreadsheet, only counted
  ("Small campaigns: 4"), because such a link may have been meant for one person. The table itself holds it.
- Totals wait in memory for up to 30 seconds and are written together, and when the server stops normally. A crash or
  power cut loses at most that stretch.

## Comparisons, gaps and today

Only **finished** days are compared, each with the same day of the period before, so today is never in it and is drawn
with a dashed line. A day counting was off, and the day beside it (a part of a day), is left out on both sides, and is a
gap in the chart, not a zero. Turned off and on again without a whole day between, those days still count as whole ones. With fewer than half the days left there is no comparison and the screen says why: numbers
are not kept long enough, counting is too new, or counting was off too much. "Counting started on" becomes "Numbers are
kept from" once older totals have been removed.

A day is noted in `audience_days` by a timer (`src/lib/audience-start.ts`, every five minutes while the feature is on)
and whenever views are written. Nothing else tells this module that the feature was turned off or on.

## Who sees what

`audience.view`: administrators and editors see the whole site; a section editor sees the stories of their sections and
a Conference communicator those of their groups (no "came from" or campaign totals, which are not kept page by page).
`audience.manage` (administrators only) sets how long totals are kept (3, 6, 13, 25 or 37 months; 25 to begin with)
and can delete them all. Older totals are removed by the daily cleanup. Backups made before a deletion still hold the
numbers until those backups are removed. After a deletion, or a shorter time, the numbers are also cleared from the
database's write-ahead log; if something is reading the database just then, the settings screen says so and the server
keeps trying. Looking at the screen as another role writes nothing.

The name of a hidden author, church, topic or series is shown only to people who manage those; others see the address.

Every period can be saved as a spreadsheet (CSV).

## Campaign links and QR codes

**Audience, Campaign links** (only while Visitor numbers is on) makes a named link for one place: a poster, a bulletin,
an email, social media or somewhere else. A link opens one page of this site (a story, a section, a simple page or the
home page; never another website) and carries three campaign words:

| Used on | Source | Medium |
| --- | --- | --- |
| Poster | `poster` | `print` |
| Bulletin | `bulletin` | `print` |
| Email | `email` | `email` |
| Social media | `social` | `social` |
| Somewhere else | `link` | `other` |

The third word, the campaign tag, is made from the name and can be typed. It must be one the counter keeps exactly as
written, and two links may not have the same three words, those of a deleted link included. Words that already have
visits, from an address typed by hand, are refused too, so a new link always starts from nothing.

**The link is an ordinary address with `utm_` words. Nothing redirects it**, so a printed code keeps working when
Visitor numbers is turned off, when the link is archived or deleted, and on an earlier release. It stops working only
if the page itself leaves the site. Because the page and words are what is printed, only the name can be changed later.
When the page moves (a simple page's new address, a merged topic, a retired section, an address someone forwards), the
site's own redirect keeps the words, so the link goes on being counted, and the screens say "now opens …". When it is
not on the site at all, the link's page and its printable page warn before anyone prints it.

**The words are public.** They are part of the link everyone sees and are kept in the visitor numbers, so never put a
person's name, address or number in a tag. The link's name is only seen in the dashboard, but a tag made from it is not:
type a different tag when the name holds something private.

**QR codes** are made by the site itself (`src/lib/qr.ts`: byte mode, error correction level M), with no outside
service. They are black on white with a clear border in every color setting, download as SVG (for print) or PNG (made
in the browser), and have a printable page. The SVG is 50 mm (2 inches) wide and can be made any size. Print a code at
least 1 inch (2.5 cm) wide, larger for a poster read from a distance, and keep its white edge. Scan one with a phone
before printing many.

**Results** are the arrivals counted with the link's three words from the day the link was made, in the last 7, 28 or
90 days or 12 months. An arrival is one opening of the link, not a person, and everything under "Not counted" above
applies. Below 3 it always says "Fewer than 3", also when there were none: a link may be meant for one person, and "none"
would tell when that person opened it. The screens name the day the numbers begin (the day the link was made, or the
first day still kept when that is later) and how many days of the period were not counted. A link passed on counts too,
and anyone can open an address with the same words, so treat the number as a guide. A link's words have room of their
own beside the 100 campaigns a day, so they never go to "Other". The Audience screen's campaign table shows a link's
name where the words match and all the arrivals shown are from the day it was made on, and its spreadsheet then has a
"Link name" column. **Save as a spreadsheet** on the list gives the links shown, with their addresses and arrivals.

**Who may** (`audience.links`, together with `audience.view`): administrators and editors, every link. A section editor
or Conference communicator: links to the stories whose numbers they see, and only those links' results; they cannot
reuse words that are taken or have arrivals, and are told the same sentence in every case (only their own link is named),
so they can't find out which tags others use. Contributors have none. There can be 500 links.

The table is `audience_links` (migration 089). Deleting a link empties its name and page and keeps its words. The audit
log holds the link's number and the names of changed fields, never a name, address or tag.

## Google search

The **Google search** tab shows the words people searched on Google, from Search Console. It is not counted by this site, and it is for people who see the numbers of the whole site. **Delete all numbers** also deletes the search words kept here; see [SEARCH-CONSOLE.md](SEARCH-CONSOLE.md).
