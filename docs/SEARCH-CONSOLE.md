# Google search words (Search Console)

**Audience, Google search** shows the words people searched on Google before they found this site, and which stories
are close to page one. It is part of the `visitors` feature. The site can only read from Google. Only a person creates
the Google app; agents never create one or enter real keys.

## Who

- `searchconsole.view` (Administrators and Editors; needs visitor numbers too): the figures and the CSV.
- `searchconsole.connect` (administrators only): the app's details, the sign-in, the property, disconnecting. Saving,
  removing, signing in and disconnecting ask for a fresh second factor.
- "Improve this story" also needs the right to edit that story; "Write a story" is for anyone who may write a draft.

## Setting it up (the owner, once)

1. In [Search Console](https://search.google.com/search-console), add and verify this website.
2. In the [Google Cloud console](https://console.cloud.google.com/), make a project and turn on the
   **Google Search Console API**.
3. In **Google Auth Platform**, fill in the app's name and contact address.
4. **Audience**: choose **Internal** if the organization uses Google Workspace. Otherwise choose **External** and then
   **Publish app**. An external app left in **Testing** gets a sign-in that
   [ends after 7 days](https://support.google.com/cloud/answer/15549945), and the screen would ask you to connect again
   every week.
5. **Data access**: add only `https://www.googleapis.com/auth/webmasters.readonly`.
6. **Clients**: make a **Web application** client. Add the redirect address shown on the screen,
   `<SITE_URL>/admin/audience/search/callback`.
7. In the dashboard, **Settings, Search Console**: paste the client ID and secret, save, **Sign in with Google**, and
   choose the property.

Google may warn that it has not checked the app. The server settings `SEARCH_CONSOLE_CLIENT_ID` and
`SEARCH_CONSOLE_CLIENT_SECRET` can be used instead of the form, and win over it.

## What is read and kept

- Only a property that covers the whole of `SITE_URL` can be chosen. For a domain property only pages of this host are
  asked for.
- Google's figures arrive 2 to 3 days late and are counted in Pacific Time; the screen says to which day they go.
  Google leaves out rare searches and keeps 16 months, so **12 months has no comparison** with the 12 months before.
- Google is asked only when someone opens the screen (kept for 6 hours) or presses **Get the latest** (at most once a
  minute), one request at a time, never for a public page. After a failure it waits 5 minutes; when Google says it is
  busy, 15. The kept figures are shown with their age.
- Kept in `searchconsole_reports`: the last answer for each period (at most about 300 KB; 500 words, 200 pages).
  Searches that are clearly an email address or telephone number are left out before anything is stored. This is a
  safety net: it cannot know a name.
- Search words are written by strangers: shown as text only, never logged or audited.
- The tokens are encrypted by `service-secrets.ts`. **Disconnect** asks Google to revoke, and removes them and the kept
  figures whether or not Google answers.
- Google ends a sign-in when access is taken back, after six months without use, or after 7 days for an app in Testing:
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
