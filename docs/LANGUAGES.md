# Stories in more than one language

Off until an administrator turns on **Languages** under **Features**. Turned off, every page, feed, screen and agent answer is as without it (apart from the check below), and what was stored is kept.

## Setting it up
**Settings, Your organization, Languages** (`/admin/languages`, the `language.manage` permission, administrators): the **Main language of the site** and the **Other languages stories may be written in**, from the list in `src/lib/languages.ts`. All are written left to right; a right-to-left language is not supported. A language that stories use is only no longer offered for new choices; it is never removed. The main language cannot be changed to one that would put two live versions of a story in the same language.

Only stories are in other languages. Menus, buttons, emails and the site's other wording are not translated.

## Versions
A version is an ordinary story with its own address, draft and publish. In the editor (**Languages**, under Settings, or under Details in the new editor) a person chooses the story's language, sees the other versions they may see, presses **Make the version** to get a copy to translate (text, photos, section, group, topics and event details; not the series, newsletter issue, profile links or Featured), or unlinks it. At most one live version per language in a set; publishing a second one is refused.

## Machine translations
A draft marked **This was translated by a machine** (or sent or changed by the AI agent as a translation) cannot be published by any path until someone with `translation.check` (Editors and administrators, and anyone given it) presses **I have checked this translation**. The check counts for the version checked: a person's later save keeps it; a write by the agent, a restored version or an older release ends it. The agent can read the state but never set or clear it. Only someone with that permission can untick the box. IMConnected never calls a translation service. The check still applies while the feature is off.

## Readers
- A story with other live versions says **Read this in:** with a link to each, in its own name.
- The page says its language (`<html lang>`), and the site's own words say the main one. The story's words carry their language wherever they are shown in a list or search result, and cards in another language are labelled.
- Versions are linked with `hreflang` (plus `x-default`: the main-language version if live, else the oldest) in the page and in the sitemap. Built pages (search, submit, confirm, page not found) stay marked English.
- The home page, sections, groups, topics, series, authors, churches, issues, announcements, related stories and RSS show a set once: the main-language version if live, else the oldest live one. Search finds every version.
- `/language/<code>/` (20 a page) lists everything in one language, while there is a live story in it. Add it to the menu yourself if you want it there; a menu link to a language with no story is not shown.

## Feeds
`/stories.json` keeps every version and adds `language` and `translations` (`[{language, url}]`) only to stories that have them; `version` is unchanged. `GET /api/stories` does the same. `/rss.xml` lists a set once, adds `<dc:language>` to an item in another language, and its channel language is the main one.

## The AI agent
`language` and `translationOf` (the address name of a live story) on create, update, batch and reopen `changes`; omitted keeps, `null` clears. `GET /api/agent/sections` lists the codes. Errors: `bad_language`, `language_required`, `bad_translation_of`, `translation_same_language`, `translation_exists`. Read-back gives `language`, `translationOf`, `machineTranslated` and `translationChecked`.

Test: `scripts/test-languages.mjs`.
