# Social posts

Issue #277. Picture sets and words made from a live story, an event or announcement, or a newsletter edition. A person posts them by hand: **the site posts nothing**, holds no network keys and calls no network. Off until the **Social** feature is turned on.

## Using it

1. **Social**, then **New post**: choose what to make it from, the set (news carousel, newsletter on a phone, event invitation, quote and photo), colours and who it is for.
2. **Pictures**: change words, photos, colours and order; add or remove pictures; choose Post (4:5), Story (9:16) or Square.
3. **Words**: one box for each network, with a letter count. Going over is a warning.
4. **Video**: the pictures play in turn, with optional music from your own device. The music is never uploaded or kept.
5. **Post**: copy the words and open the network, then mark it as posted (with an optional https link). Or give it a date and time, which shows on the calendar. A planned time is only a reminder.

Saving pictures and video needs JavaScript. Everything else works without it.

## Who may do what

`social.edit`: Administrators and Editors for every post, a Conference communicator for their own group's posts. A post of another group answers "not found". A library photo also needs `media.use`.

## Photos

A post keeps the names of its photos (story address and file hash), never copies. They are served only by `/api/admin/social/<id>/photo/<key>`, with hidden information removed and never cached, and only while the story is live and still holds that photo and you may still open the source (a library photo: while it is offered and you may use the library). Otherwise the page says so and that picture can't be saved. Words already written into a slide stay.

## Letter counts

| Network | Limit | How it counts |
| --- | --- | --- |
| Facebook | 63,206 | characters |
| Instagram | 2,200 | characters |
| Threads | 500 | characters; an emoji counts as its UTF-8 bytes (Meta's Threads API documentation) |
| X | 280 | weighted: any link is 23, emoji and many scripts count 2 (docs.x.com/fundamentals/counting-characters) |
| LinkedIn | 3,000 | characters |

The X rule matched search results from X's developer pages in December 2026. The other limits and the Threads emoji rule were not checked again online. If a network changes them, edit `NETWORKS` in `src/lib/social-rules.ts`.

## For developers

- `src/lib/social-rules.ts` (networks, counting, starting words, colour sets) and `social-sets.ts` (slide layouts) are pure.
- `src/lib/social-store.ts` is the only reader and writer of `social_posts` and `social_marks` (migration 088).
- Slides are Studio designs (`design-data.ts`), drawn and saved by `src/scripts/design/picture.ts`; `src/scripts/social/` adds the ZIP and the video.
- Test: `scripts/test-social.mjs`.
