# Stories in more than one language

Off until an administrator turns on **Languages** under **Features**. Turned off, every page, feed, screen and agent answer is as without it (apart from the check below), and what was stored is kept.

## Setting it up
**Settings, Your organization, Languages** (`/admin/languages`, the `language.manage` permission, administrators): the **Main language of the site** and the **Other languages stories may be written in**, from the list in `src/lib/languages.ts`. All are written left to right; a right-to-left language is not supported. A language that stories use is only no longer offered for new choices; it is never removed. The main language cannot be changed to one that would put two live versions of a story in the same language.

Only stories are in other languages. Menus, buttons, emails and the site's other wording are not translated.

## Versions
A version is an ordinary story with its own address, draft and publish. In the editor (**Languages**, under Settings, or under Details in the new editor) a person chooses the story's language, sees the other versions they may see, presses **Make the version** to get a copy to translate (text, photos, section, group, topics and event details; not the series, newsletter issue, profile links or Featured), or unlinks it. At most one live version per language in a set; publishing a second one is refused.

## Machine translations
A draft marked **This was translated by a machine** (or marked because of what the AI agent did, see below) cannot be published by any path until someone with `translation.check` (Editors and administrators, and anyone given it) presses **I have checked this translation**. The check counts for the exact version checked. It is kept when someone who may check translations changes the story (they vouch for their own words), and by steps that change no words: review, assignment, scheduling, unpublishing, and a Studio publish over an open draft. It ends when anyone else changes the draft, restores an earlier version or opens the live story again, and with any write by the agent or an older release. A save that changes nothing keeps it. An earlier version remembers whether its words were a machine translation: restoring it marks the draft again, also when the box was unticked since, and it counts as checked only when that version had been checked and the person restoring it may check translations. **Make the version** from a draft marked as machine translated gives another marked draft to check, whether or not the first was checked; any other copy is unmarked. The agent can read the state but never set or clear it. Only someone with that permission can untick the box. IMConnected never calls a translation service. The check still applies while the feature is off, and the button to do it stays on drafts that wait for it. When a draft is first marked, the versions already in its history count as unchecked machine words too (they were most likely saved before anyone ticked the box), so restoring one always needs the check.

Unchecked machine drafts are left out of the list Studio imports from (`GET /api/stories`). Text a person pastes into Studio, or types into the editor without ticking the box, is that person's responsibility: IMConnected can't tell where it came from.

## Readers
- A story with other live versions says **Read this in:** with a link to each, in its own name.
- The page says its language (`<html lang>`), and the site's own words say the main one. The story's words carry their language wherever they are shown in a list or search result, and cards in another language are labelled.
- Versions are linked with `hreflang` (plus `x-default`: the main-language version if live, else the oldest) in the page and in the sitemap. The news sitemap writes the two Chinese ones as `zh-cn` and `zh-tw`, as Google asks. Built pages (search, submit, confirm, page not found) stay marked English.
- The home page, sections, groups, topics, series, authors, churches, issues, announcements, related stories and RSS show a set once: the main-language version if live, else the oldest live one. A list first takes the versions that belong in it, so a story that is in an issue, a group or a section in one language only is still there, as that version. A story counts as featured when any live version is. In a series all versions share one part. Search finds every version.
- `/language/<code>/` (20 a page) lists everything in one language, while there is a live story in it. Add it to the menu yourself if you want it there; a menu link to a language with no story is not shown.

## Feeds
`/stories.json` keeps every version and adds `language` and `translations` (`[{language, url}]`) only to stories that have them; `version` is unchanged. `GET /api/stories` does the same. `/rss.xml` lists a set once, adds `<dc:language>` to an item in another language, and its channel language is the main one.

## The AI agent
`language` and `translationOf` (the address name of a live story) on create, update, batch and reopen `changes`; omitted keeps, `null` clears. `GET /api/agent/sections` lists the codes. Errors: `bad_language`, `language_required`, `bad_translation_of`, `translation_same_language`, `translation_exists` (a live version only; it never says what an open draft of a live story holds). Its draft is marked as machine translated when it names `translationOf`, changes the language, writes words to a draft that has other versions (in any language), or creates or updates a draft in a language other than the main one. A request that touches no words of a linked draft (only `featured` or a newsletter issue) does not mark it. Read-back gives `language`, `translationOf`, `machineTranslated` and `translationChecked`.

Test: `scripts/test-languages.mjs`.
