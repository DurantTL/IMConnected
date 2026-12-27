# Google search words (Search Console)

**Audience, Google search** shows the words people searched on Google before they found this site, and which stories
are close to the top (places 8 to 20: near the end of page one or on page two). It is part of the `visitors` feature. The site can only read from Google. Only a person creates
the Google app; agents never create one or enter real keys.

## Who

- `searchconsole.view` (Administrators and Editors): the figures and the CSV, always for the whole site. It needs
  visitor numbers for everything; someone who sees only those of their sections or groups does not see it.
- `searchconsole.connect` (administrators only): the app's details, the sign-in, the property, disconnecting. Saving,
  removing, signing in and disconnecting ask for a fresh second factor.
- "Improve this story" also needs the right to edit that story; "Write a story" is for anyone who may write a draft.

## Setting it up (the owner, once)

The simplest app that lasts is a **Personal** one. Only the Google account that makes it can sign in, it needs no check
by Google, shows no warning, and its sign-in does not end after 7 days
([Google: user types](https://support.google.com/cloud/answer/15549945)). So use the account that already sees this
website in Search Console.

1. In [Search Console](https://search.google.com/search-console), check that this website is added and verified.
2. With the same account, open
   [Google's page for a Personal app](https://console.cloud.google.com/auth/overview/personal)
   ([its guide](https://support.google.com/cloud/answer/15544987)) and let it make a new project.
3. Choose **Web application** and add the redirect address shown on the screen,
   `<SITE_URL>/admin/audience/search/callback`.
4. Accept the terms, press **Continue** and copy the client ID and secret. Google shows the secret only once.
5. Open the **Google Search Console API** page. At the top, check that the project you just made is chosen (Google calls it
   `personal-mode-app` unless you changed it), then press **Enable**.
6. In the dashboard, **Settings, Search Console**: paste the client ID and secret, save, **Sign in with Google**, and
   choose the property. The site asks only for `https://www.googleapis.com/auth/webmasters.readonly`.

The kind is chosen once: a Personal project can't become another kind, or the other way round. Two others exist:

- **Internal**: when several people of one organization may need to sign in. Only for a project that belongs to a Google
  Workspace or Cloud Identity organization, and only that organization's accounts can use it.
- **External**: only if neither fits. Press **Publish app**, because in **Testing** the sign-in ends after 7 days.

Signing in with a different Google account later does not take the old account's permission away. Remove the app there,
under [connections](https://myaccount.google.com/connections).

Google warns that it has not checked an External app. The server settings `SEARCH_CONSOLE_CLIENT_ID` and
`SEARCH_CONSOLE_CLIENT_SECRET` can be used instead of the form, and win over it.

## What is read and kept

- Only a property that covers the whole of `SITE_URL` can be chosen. For a domain property only pages of this host are
  asked for.
- Google's figures arrive 2 to 3 days late and are counted in Pacific Time; the screen says to which day they go.
  Google leaves out rare searches and keeps 16 months, so **12 months has no comparison** with the 12 months before. The other
  periods are compared with the same number of days before.
- Google is asked only when someone opens the screen (kept for 6 hours) or presses **Get the latest** (at most once a
  minute), one request at a time, never for a public page. After a failure it waits 5 minutes; when Google says it is
  busy, 15. The kept figures are shown with their age.
- Reading takes from seconds to a few minutes and happens **in the background**; no page waits for it. Kept figures show
  at once with "Getting newer figures…"; the first time the screen says "Getting your figures from Google…" and looks
  again by itself, also without JavaScript.
- Google sorts searches by clicks and cuts the list there, so up to 25,000 searches, and as many pairs of a search and a
  page, are read, 5,000 at a time. When there were more pairs, the screen says it could not tell which page shows.
- Kept in `searchconsole_reports`: the last answer for each period (at most about 300 KB; 500 words, 200 pages).
  Searches that are clearly an email address (also written with "at") or telephone number are left out before anything is stored. This is a
  safety net: it cannot know a name.
- Search words are written by strangers: shown as text only, never logged or audited.
- The tokens are encrypted by `service-secrets.ts`. **Disconnect** removes them, the property and the kept
  figures first, and then asks Google to end the sign-in. It is offered as long as any of these is here.
- Kept figures nobody asked for again are removed after 30 days. **Delete all visitor numbers** removes them at once;
  they are read again when someone opens the screen, unless Google is disconnected.
- Turning **Visitor numbers** off stops all asking and hides the screens. The kept figures go within about a month; the
  sign-in and the app's details stay. To remove everything, disconnect before turning it off.
- Google ends a sign-in when access is taken back, after six months without use, or after 7 days for an External app in Testing:
  the screen says **Connect again**.

## For developers

Code: `src/lib/search-console*.ts`, `src/pages/admin/audience/search/`. Tests: `scripts/test-search-console.mjs`
against `scripts/mock-search-console.mjs`, which says what it assumes. Test-only addresses (ignored under
`NODE_ENV=production` unless `SEARCH_CONSOLE_TEST_ENDPOINTS=1`; https or loopback): `SEARCH_CONSOLE_AUTH_URL`,
`SEARCH_CONSOLE_TOKEN_URL`, `SEARCH_CONSOLE_REVOKE_URL`, `SEARCH_CONSOLE_API_URL`.

Google's documentation, read on 2026-12-27:
[web server sign-in](https://developers.google.com/identity/protocols/oauth2/web-server),
[PKCE](https://developers.google.com/identity/protocols/oauth2/native-app),
[refresh token expiry](https://developers.google.com/identity/protocols/oauth2),
[Search Analytics query](https://developers.google.com/webmaster-tools/v1/searchanalytics/query),
[sites list](https://developers.google.com/webmaster-tools/v1/sites/list),
[properties](https://developers.google.com/webmaster-tools/v1/sites),
[errors](https://developers.google.com/webmaster-tools/v1/errors),
[limits](https://developers.google.com/webmaster-tools/limits),
[data delay](https://support.google.com/webmasters/answer/96568).
