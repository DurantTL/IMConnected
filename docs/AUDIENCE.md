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

## What is not kept

No cookie is set and nothing is stored in the browser. No IP address, browser name, device, fingerprint, account,
time of day or single visit is stored or logged. No referring path or query is ever sent by the page, and words typed
into search are not counted or kept. An IP address is held in memory only, for at most about a minute, to limit how
fast one sender can report.

## A sentence for a privacy page

> We count how often our pages are opened, as daily totals. We use no cookies for this, we do not store your IP address
> or anything that identifies you or your device, and if your browser asks not to be tracked you are not counted at all.

## How counting works

A script of under 1 KB is added to public pages. When a page has been visible for one second it sends the page's
address to `POST /api/count`; for an arrival it adds the referring host name and any campaign tags. This works for
pages from the server's page cache, from Cloudflare or the browser's cache, pages built ahead of time, and a page
brought back with the Back button (counted again, not as a new arrival).

**Not counted:**

- browsers with Do Not Track or Global Privacy Control on;
- browsers without JavaScript, and blockers that stop the script or the request;
- most robots (they don't run scripts; others are turned away by their name), and driven or headless browsers;
- anyone whose browser holds a dashboard sign-in cookie. Only the presence of the cookie is looked at; no session is
  opened or read. A cookie left from an old sign-in also keeps that browser out;
- previews, the dashboard, the 404 page, the email confirmation page, pages only loaded ahead of time, pages in a frame;
- a page left within a second.

So the numbers are a careful low estimate. They can also be pushed up by someone who sets out to send false reports:
the address is public, and the limits (120 a minute from one address, 3,000 a minute in all) only keep it small.

## Limits

- Only addresses of pages that exist on the site are counted. Anything else is dropped.
- The page numbers of a list count as the list.
- At most 200 websites and 100 campaigns a day; the rest are added together.
- A campaign tag is made lower case, spaces become dashes, and only letters, numbers, `.`, `-` and `_` are kept, up to
  40 characters. A tag that looks like an email address or a telephone number is dropped. Don't put people's names in
  campaign links.
- Totals wait in memory for up to 30 seconds and are written together, and when the server stops normally. A crash or
  power cut loses at most that stretch.

## Who sees what

`audience.view`: administrators and editors see the whole site; a section editor sees the stories of their sections and
a Conference communicator those of their groups (no "came from" or campaign totals, which are not kept page by page).
`audience.manage` (administrators only) sets how long totals are kept (3, 6, 13, 25 or 37 months; 25 to begin with)
and can delete them all. Older totals are removed by the daily cleanup. Backups made before a deletion still hold the
numbers until those backups are removed.

Every period can be saved as a spreadsheet (CSV).
