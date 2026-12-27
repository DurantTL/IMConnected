# Social posts

Issue #277. Picture sets and words made from a live story, an event or announcement, or a newsletter edition. A person posts them by hand, or, once an administrator connects the organization's Meta app, straight to its Facebook Page and Instagram ([SOCIAL-POSTING.md](SOCIAL-POSTING.md)). Without that the site posts nothing. Off until the **Social** feature is turned on.

## Using it

1. **Social**, then **New post**: choose what to make it from, the set (news carousel, newsletter on a phone, event invitation, quote and photo), colors and who it is for.
2. **Pictures**: change words, photos, colors and order; add or remove pictures; choose Post (4:5), Story (9:16) or Square. **Move or zoom** under a photo chooses which part shows, or shows the whole photo.
3. **Words**: one box for each network, with a letter count. Going over is a warning.
4. **Video**: the pictures play in turn, with optional music from your own device. The music is never uploaded or kept.
5. **Post**: copy the words and open the network, then mark it as posted (with an optional https link). Or give it a date and time, which shows on the calendar. A planned time is only a reminder; a time that has passed, or that daylight saving time skips, is refused with the reason.

Saving pictures and video needs JavaScript. Everything else works without it.

## Who may do what

`social.edit`: Administrators and Editors for every post, a Conference communicator for their own group's posts. `social.post` (posting to connected accounts; needs `social.edit` too): Administrators and Editors. `social.connect`: administrators only. A post of another group answers "not found". A library photo also needs `media.use`.

## Photos

A post keeps the names of its photos (story address and file hash), never copies. They are served only by `/api/admin/social/<id>/photo/<key>`, with hidden information removed and never cached, and only while the story is live and still holds that photo and you may still open the source (a library photo: while it is offered and you may use the library). Otherwise the page says so and that picture can't be saved. Words already written into a slide stay.

A photo starts as the story shows it: with the story's crop, and the first photo of an announcement or event (its flyer) whole. A story without a photo gets pictures of words only, and the Photos picture has a layout for one, two, three and four photos. If a photo was replaced on the story, choose the new one in the photo menu; a phone on a picture has its own.

## Words on the pictures

The story's own words are shortened at a sentence or a word when they would be smaller than about 34 pixels of 1080. Your own words are never shortened: they are made smaller, and the page says when they become hard to read. A date stays on one line. "Save the date", "Read the full story at" and the other fixed phrases follow the story's language in Spanish and French and are in English otherwise.

If someone else changes the post while you type, nothing is overwritten. The page gives your words back, and lists any that have no box any more under **What you typed**, to be copied.

## Letter counts

Going over a limit is a warning, never a stop.

| Network | Limit | How it counts | Confirmed (December 27, 2026) |
| --- | --- | --- | --- |
| Facebook | 63,206 | characters | **Not confirmed**: not stated on the official pages we reached |
| Instagram | 2,200, at most 30 hashtags and 20 @ names | characters | [Meta: IG User Media](https://developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/ig-user/media) |
| Threads | 500 | characters; an emoji counts as its UTF-8 bytes | [Meta: Threads posts](https://developers.facebook.com/documentation/threads/posts.md) |
| X | 280 | any link is 23; emoji and many scripts count 2 | [X: Counting characters](https://docs.x.com/fundamentals/counting-characters) |
| LinkedIn | 3,000 | characters | **Not confirmed**: not stated on the official pages we reached |

What X takes for a link (an address without "https://", no punctuation after it) is not on that page. It follows X's open source counter, twitter-text, for common endings and this site's own address. An uncommon ending is counted letter by letter. If a network changes a limit, edit `NETWORKS` in `src/lib/social-rules.ts`.

The share addresses are the documented ones: [X](https://docs.x.com/x-for-websites/post-button/guides/web-intent) `https://x.com/intent/tweet` and [Threads](https://developers.facebook.com/docs/threads/threads-web-intents/) `https://www.threads.com/intent/post`.

## Video

The browser makes the video: MP4 in Safari and in an up to date Chrome or Edge on Windows or Mac, otherwise WebM. Some networks ask for MP4; the page says so when the browser makes WebM.

## For developers

- `src/lib/social-rules.ts` (networks, counting, starting words, color sets) and `social-sets.ts` (slide layouts; `social-fit.ts` measures words with saved letter widths) are pure. A picture is laid out again from its words, photos and colors on every change (`lay`), so an empty box leaves no hole.
- `readData()` treats every key, kind and number it does not know as a newer release's: the post is then read only, so nothing is lost.
- `src/lib/social-store.ts` is the only reader and writer of `social_posts` and `social_marks` (migration 088).
- Slides are Studio designs (`design-data.ts`), drawn and saved by `src/scripts/design/picture.ts`; `src/scripts/social/` adds the ZIP and the video.
- Posting to connected accounts: [SOCIAL-POSTING.md](SOCIAL-POSTING.md).
- Test: `scripts/test-social.mjs`, `scripts/test-social-posting.mjs`.
