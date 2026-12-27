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

- **Your own Page and Instagram: Standard Access, no App Review.** Meta's [App Review page for Instagram](https://developers.facebook.com/docs/instagram-platform/app-review/) (read December 27, 2026) lists "My app is only for a business I own or manage", with Facebook Login, as Standard Access and App Review "Not required". Advanced Access, with App Review, is for an app that serves other people's businesses. That page is about Instagram; for the Page permissions Meta says the same of data of people with a role on the app ([access levels](https://developers.facebook.com/docs/graph-api/overview/access-levels/)). Whoever connects should therefore have a role on the app.
- While the app is in **development mode**, what it posts can be seen only by people with a role on the app ([app modes](https://developers.facebook.com/docs/development/build-and-test/app-modes/)). It is good for trying the connection with your own Page, not for real posts.
- **Test posts become visible to everyone when the app is switched to Live** (same page). Delete them on Facebook and Instagram first.
- Meta says apps used only by people with a role on the app don't need [business verification](https://developers.facebook.com/docs/development/release/business-verification/).

## Permissions asked for

| Permission | Why |
| --- | --- |
| `pages_show_list` | to list the Pages so one can be chosen |
| `pages_read_engagement` | required beside the two publishing permissions |
| `pages_manage_posts` | to publish on the Page |
| `instagram_basic` | to read the linked Instagram account |
| `instagram_content_publish` | to publish on Instagram |

If the person's role on the Page was given through Meta Business Manager, Meta also lists `ads_management` and `ads_read`: "one of" them for making and publishing Instagram pictures ([media](https://developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/ig-user/media), [media_publish](https://developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/ig-user/media_publish)), both in the [content publishing guide](https://developers.facebook.com/docs/instagram-platform/content-publishing/). A box on the connect screen asks for both. The site never touches ads.

**Not confirmed**, and not asked for:

- `pages_manage_engagement` and `pages_read_user_engagement`, and the **MODERATE** task on the Page: Meta's [Page posts](https://developers.facebook.com/docs/pages-api/posts/) guide lists them for making, changing and answering posts together. The site only makes posts, and requires the CREATE_CONTENT or MANAGE task.
- `pages_read_user_content`, a dependency of `instagram_basic` in the [permissions reference](https://developers.facebook.com/docs/permissions/).

If Facebook refuses a post for lack of a permission, look at these first.

## How long the sign-in lasts

The code is exchanged for a [long-lived token](https://developers.facebook.com/docs/facebook-login/guides/access-tokens/get-long-lived/) (about 60 days); the Page token taken from it normally has no end date. Meta also ends [data access](https://developers.facebook.com/docs/facebook-login/auth-vs-data) after 90 days without use of the app; **not confirmed** whether that stops a Page token. When Meta gives an end date ([debug_token](https://developers.facebook.com/docs/graph-api/reference/debug_token/)) the screen warns two weeks ahead. Once that date has passed, or when Meta refuses the token, the screen shows **Connect again**, nothing is posted, and set times are cancelled.

## What is posted

- **Sizes:** Post (4:5) or Square. Story size is outside Instagram's feed limits.
- **Facebook:** one post with 1 to 10 pictures ([photos](https://developers.facebook.com/docs/graph-api/reference/page/photos/) uploaded unpublished, then one [Page post](https://developers.facebook.com/docs/pages-api/posts/)).
- **Instagram:** one picture, or a carousel of 2 to 10 ([content publishing](https://developers.facebook.com/docs/instagram-platform/content-publishing/)). JPEG only, 8 MB, width 320 to 1440, ratio 4:5 to 1.91:1, caption up to 2,200 characters, 30 hashtags and 20 @ names ([reference](https://developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/ig-user/media)). Meta limits posts made through the API in 24 hours (its pages say 100 in one place and 50 in another).
- **Video is left out.** The video the browser makes is not certain to meet Meta's requirements, so it is posted by hand.

## How it behaves

- **Two steps.** A confirmation page shows the account, the words and the pictures. Only the second press posts, and only to the account that page showed: if another one was connected meanwhile, it says "The connected account changed. Look again." **Now** with a date filled in is refused.
- **Pictures** are made in the person's browser (needs JavaScript), checked on the server as JPEGs of the expected size, have hidden information removed, and are kept in `DATA_DIR/social-out` only until posted or cancelled (a set time), or an hour if never confirmed. A person keeps at most five unconfirmed sets (the oldest makes room), the whole site 40.
- **Instagram fetches pictures from your site.** Each gets a long random address under `/social-pictures/` that works only while that posting is under way (15 minutes at most), is not listed and is marked `noindex`. The site's `SITE_URL` must be an `https` address reachable from outside; otherwise the screen says so and only Facebook is offered.
- **At a set time** (up to 90 days ahead) the server posts, never early, after checking that the person may still do it, that the post has not changed and was not marked by hand, that the story is still live and that the connection and account are the same. All of this is checked **again right before the request that publishes**. Getting a post ready may take 10 minutes in all. More than 6 hours late (15 minutes for "Now"), it gives up and says so. Changing the post cancels the set time and says so. Anything waiting can be cancelled. **I posted it** cancels what was still waiting for that network, is refused while it is going out, and settles "It may have been posted". Disconnecting, new app details, another Page or an ended sign-in cancel what was waiting for that account.
- **Never twice.** A posting ends as posted, failed (Meta certainly did not do it) or **unknown**. At the request that publishes, only codes that Meta documents as refusals count as failed (`CERTAIN` in `src/lib/meta/api.ts`); -1, 0, 1, 2, 24, a missing or an unknown code do not. For Instagram the container is then read once: `PUBLISHED` means it went out. A success that arrives late is still recorded. After an unknown one nothing is sent again by itself: the screen says it may have been posted, and links to the Page or account, and a person chooses **Posted**, or **Try again** only if it is not there. A stopped server is treated the same way if it stopped during the request that publishes; before it, the posting is retried (3 tries at most).
- **Seen:** a posting that failed, was cancelled by a change, or may have been posted is under **Needs your attention** on Home for the person who confirmed it, and marked in the Social list (failures for two weeks).
- Up to two postings for each network are under way at once, so a slow one does not hold up the rest.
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
| `META_TEST_ENDPOINTS`, `META_GRAPH_URL`, `META_DIALOG_URL`, `META_TEST_PUBLIC_ADDRESS`, `SOCIAL_CHECK_MS`, `SOCIAL_START_DELAY_MS`, `SOCIAL_CLAIM_MS`, `SOCIAL_POLL_MS`, `SOCIAL_PREP_MS`, `SOCIAL_STAGED_MAX` | tests only. Under `NODE_ENV=production` the Meta addresses and the other values are ignored unless `META_TEST_ENDPOINTS=1` |

### What the mock assumes

`scripts/mock-meta.mjs` was written from Meta's published pages, not from the real service. Its assumptions are listed at the top of the file; the first real connection should be tried with a test post on a Page where that does no harm.

### Not verified

Nothing was run against Meta. The dashboard steps, the exact error codes and the shape of each answer are from documentation only.
