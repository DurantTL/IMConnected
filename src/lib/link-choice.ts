// What the story editor says when a chosen author profile or church page was not stored (issues #184 and #185), or a chosen
// topic or series (issue #190). The save still counts; only the choice was kept out. No database here: the save route, the
// page and the redirect share it.
import { inPlaceWords } from './organization.ts';

export const LINK_KINDS = ['author', 'church', 'topics', 'series', 'newsletter', 'language'] as const;
export type LinkKindName = (typeof LINK_KINDS)[number];

/** The menu's name in the editor's form, for the two that are a single menu. */
export const LINK_FIELD: Record<'author' | 'church', string> = { author: 'authorProfile', church: 'churchPage' };

/** The permission that lets a person see every entry of a kind, hidden ones included. */
export const SEES_ALL = { author: 'author.manage', church: 'church.manage', topics: 'topic.manage', series: 'topic.manage', newsletter: 'features.manage', language: 'language.manage' } as const;

/** A person asked for an entry (not for none) and it is not the one the server now offers them. */
export const choiceDropped = (posted: FormDataEntryValue | null, offered: string): boolean => typeof posted === 'string' && posted !== '' && posted !== offered;

/**
 * One fixed sentence for every cause, so it tells nothing about a hidden entry. Someone who may see every entry has only one
 * way to get here, a choice that no longer exists, and is told that.
 */
export function choiceDroppedText(kind: LinkKindName, seesAll: boolean): string {
  if (kind === 'newsletter') return 'Your choice of newsletter issue was not saved: newsletter issues are turned off on this site.';
  if (kind === 'language') return 'Your choice of language was not saved: it is not one of the languages this site offers.';
  if (kind === 'topics') return seesAll ? 'Your choice of topics was not saved: one of them no longer exists.' : 'Your choice of topics was not saved. Ask an Editor to set them.';
  if (kind === 'series') return seesAll ? 'Your series and part number were not saved. A part number needs a series that is still in the list.' : 'Your choice of series was not saved. A part number needs a series. Ask an Editor if the one you want is not listed.';
  const what = kind === 'author' ? 'author profile' : inPlaceWords('church page');
  if (!seesAll) return `Your choice of ${what} was not saved. Ask an Editor to set it.`;
  return `Your choice of ${what} was not saved: that ${kind === 'author' ? 'profile' : 'entry'} no longer exists.`;
}

/** The kinds named in a redirect's `dropped` value; anything else is ignored. */
export const droppedKinds = (value: string | null): LinkKindName[] => LINK_KINDS.filter((kind) => (value ?? '').split(',').includes(kind));
