# Posting straight to Facebook and Instagram

Issue #284. With the **Social** feature on and an organization's own Meta app connected, a person can post a social post to the Facebook Page and to the Instagram professional account linked to it, now or at a set time. Everything else stays by hand ([SOCIAL.md](SOCIAL.md)). The site never posts by itself, and the AI agent has no way to post.

## What the owner does (only a person does this)

Meta's pages were read on December 27, 2026. Meta changes its dashboard often; where this page and Meta disagree, Meta is right.

1. **Have the accounts ready.** A Facebook Page you can manage fully, and, for Instagram, a business or creator Instagram account linked to that Page. A personal Instagram account can't be posted to ([Instagram API with Facebook Login](https://developers.facebook.com/docs/instagram-platform/instagram-api-with-facebook-login/get-started)). Meta may also ask the Page to complete [Page Publishing Authorization](https://developers.facebook.com/docs/instagram-platform/content-publishing/) before posting.
2. **Make the app** at [developers.facebook.com](https://developers.facebook.com): type Business, with the Facebook Login product.
3. **Add the redirect address** that Connected accounts shows (`<your site>/admin/social/connect/callback`) under Facebook Login, Settings, **Valid OAuth redirect URIs** ([manual login flow](https://developers.facebook.com/docs/facebook-login/guides/advanced/manual-flow/)).
4. **Enter the app ID and secret** at `/admin/social/connect` (administrators, second step asked). If the app uses [Facebook Login for Business](https://developers.facebook.com/docs/facebook-login/facebook-login-for-business), also enter the ID of its configuration; Meta then takes the permissions from the configuration instead of from the site.
5. Press **Connect with Facebook**, allow what it asks, and choose the Page. **Send a check** reads the account names and posts nothing.

Recommended: turn on **Require App Secret** under App settings, Advanced ([securing requests](https://developers.facebook.com/docs/graph-api/securing-requests/)). The site sends `appsecret_proof` with every call that carries a token.

### Development mode, App Review, business verification

- While the app is in **development mode**, it works for people with a role on the app, and what it posts can be seen only by them ([app modes](https://developers.facebook.com/docs/development/build-and-test/app-modes/)). It is good for trying the connection with your own Page, not for real posts.
- **Standard access** covers data of people with a role on the app; **Advanced access** (for people without one) needs App Review and business verification ([access levels](https://developers.facebook.com/docs/graph-api/overview/access-levels/)).
- Meta says apps used only by people with a role on the app don't need [business verification](https://developers.facebook.com/docs/development/release/business-verification/).
- **Not confirmed:** whether a Live app used only by its own role holders, posting to its own Page, needs App Review for these permissions. Check in the App Dashboard before counting on it.

## Permissions asked for

| Permission | Why |
| --- | --- |
| `pages_show_list` | to list the Pages so one can be chosen |
| `pages_read_engagement` | required beside the two publishing permissions |
| `pages_manage_posts` | to publish on the Page |
| `instagram_basic` | to read the linked Instagram account |
| `instagram_content_publish` | to publish on Instagram |

A Page managed through a Meta business portfolio may also need `business_management` and `ads_read` (a box on the connect screen; see [Page posts](https://developers.facebook.com/docs/pages-api/posts/) and [content publishing](https://developers.facebook.com/docs/instagram-platform/content-publishing/)). The [permissions reference](https://developers.facebook.com/docs/permissions/) also lists `pages_read_user_content` as a dependency of `instagram_basic`; **not confirmed** whether it is needed, and it is not asked for.

## How long the sign-in lasts

The code is exchanged for a [long-lived token](https://developers.facebook.com/docs/facebook-login/guides/access-tokens/get-long-lived/) (about 60 days); the Page token taken from it normally has no end date. Meta also ends [data access](https://developers.facebook.com/docs/facebook-login/auth-vs-data) after 90 days without use of the app; **not confirmed** whether that stops a Page token. When Meta gives an end date ([debug_token](https://developers.facebook.com/docs/graph-api/reference/debug_token/)) the screen warns ahead of it. A refused token shows **Connect again**.

## What is posted

- **Sizes:** Post (4:5) or Square. Story size is outside Instagram's feed limits.
- **Facebook:** one post with 1 to 10 pictures ([photos](https://developers.facebook.com/docs/graph-api/reference/page/photos/) uploaded unpublished, then one [Page post](https://developers.facebook.com/docs/pages-api/posts/)).
- **Instagram:** one picture, or a carousel of 2 to 10 ([content publishing](https://developers.facebook.com/docs/instagram-platform/content-publishing/)). JPEG only, 8 MB, width 320 to 1440, ratio 4:5 to 1.91:1, caption up to 2,200 characters, 30 hashtags and 20 @ names ([reference](https://developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/ig-user/media)). Meta limits posts made through the API in 24 hours (its pages say 100 in one place and 50 in another).
- **Video is left out.** The video the browser makes is not certain to meet Meta's requirements, so it is posted by hand.

## How it behaves

- **Two steps.** A confirmation page shows the account, the words and the pictures. Only the second press posts.
- **Pictures** are made in the person's browser (needs JavaScript), checked on the server as JPEGs of the expected size, have hidden information removed, and are kept in `DATA_DIR/social-out` only until posted or cancelled (a set time), or 24 hours if never confirmed.
- **Instagram fetches pictures from your site.** Each gets a long random address under `/social-pictures/` that works only while that posting is under way (15 minutes at most), is not listed and is marked `noindex`. The site's `SITE_URL` must be an `https` address reachable from outside; otherwise the screen says so and only Facebook is offered.
- **At a set time** (up to 90 days ahead) the server posts, never early, after checking that the person may still do it, that the post has not changed, that the story is still live and that the connection and account are the same. More than 6 hours late (15 minutes for "Now"), it gives up and says so. Changing the post cancels the set time and says so. Anything waiting can be cancelled.
- **Never twice.** A posting ends as posted, failed (Meta certainly did not do it) or **unknown**. After an unknown one nothing is sent again by itself: the screen says it may have been posted, and a person chooses **Posted** or **Try again** after looking. A stopped server is treated the same way if it stopped during the request that publishes; before it, the posting is retried (3 tries at most).
- Facebook and Instagram succeed or fail separately. A success sets the "I posted it" mark with the address of the post.

## Disconnect

Disconnect first forgets the tokens here and cancels set times, then asks Meta to [revoke](https://developers.facebook.com/docs/facebook-login/guides/permissions/request-revoke/) the app's permissions. If Meta can't be reached, remove the app yourself in Facebook under Settings, Business integrations. The app ID and secret stay until removed.

## For developers

- **API version:** `v27.0`, `GRAPH_VERSION` in `src/lib/meta/api.ts` ([changelog](https://developers.facebook.com/docs/graph-api/changelog/)). To raise it, read the changelog for the calls above, change that one constant, update `scripts/mock-meta.mjs` if answers changed, and run `scripts/test-social-posting.mjs`.
- Code: `src/lib/meta/` (requests and sign-in), `src/lib/social-send.ts` (postings and the timer), `social-send-rules.ts`, migration 092 (`social_batches`, `social_sends`, `social_addresses`).
- Waiting for an Instagram container asks sooner than Meta's suggested once a minute at first (2, 3, 5, 10 seconds and so on), for at most five minutes.
- Rate limit, permission and token errors follow Meta's [error handling](https://developers.facebook.com/docs/graph-api/guides/error-handling/) and [rate limiting](https://developers.facebook.com/docs/graph-api/overview/rate-limiting/) pages. `is_transient` is not described there; the site does not rely on it to send again.

### Settings on the server

| Name | What it does |
| --- | --- |
| `META_APP_ID`, `META_APP_SECRET`, `META_CONFIG_ID` | optional; win over what is entered on the screen |
| `META_TEST_ENDPOINTS`, `META_GRAPH_URL`, `META_DIALOG_URL`, `META_TEST_PUBLIC_ADDRESS`, `SOCIAL_CHECK_MS`, `SOCIAL_START_DELAY_MS`, `SOCIAL_CLAIM_MS`, `SOCIAL_POLL_MS` | tests only. Under `NODE_ENV=production` the Meta addresses and the check, claim and poll times are ignored unless `META_TEST_ENDPOINTS=1` |

### What the mock assumes

`scripts/mock-meta.mjs` was written from Meta's published pages, not from the real service. Its assumptions are listed at the top of the file; the first real connection should be tried with a test post on a Page where that does no harm.

### Not verified

Nothing was run against Meta. The dashboard steps, the review requirements marked above, the exact error codes and the shape of each answer are from documentation only.
