// What the story editor says when a chosen author profile or church page was not stored (issues #184 and #185). The save still
// counts; only the choice was kept out. No database here: the save route, the page and the redirect share it.
export const LINK_KINDS = ['author', 'church'] as const;
export type LinkKindName = (typeof LINK_KINDS)[number];

/** The menu's name in the editor's form. */
export const LINK_FIELD: Record<LinkKindName, string> = { author: 'authorProfile', church: 'churchPage' };

/** A person asked for an entry (not for none) and it is not the one the server now offers them. */
export const choiceDropped = (posted: FormDataEntryValue | null, offered: string): boolean => typeof posted === 'string' && posted !== '' && posted !== offered;

/**
 * One fixed sentence for every cause, so it tells nothing about a hidden entry. Someone who may see every entry has only one
 * way to get here, a choice that no longer exists, and is told that.
 */
export function choiceDroppedText(kind: LinkKindName, seesAll: boolean): string {
  const what = kind === 'author' ? 'author profile' : 'church page';
  if (!seesAll) return `Your choice of ${what} was not saved. Ask an Editor to set it.`;
  return `Your choice of ${what} was not saved: that ${kind === 'author' ? 'profile' : 'entry'} no longer exists.`;
}

/** The kinds named in a redirect's `dropped` value; anything else is ignored. */
export const droppedKinds = (value: string | null): LinkKindName[] => LINK_KINDS.filter((kind) => (value ?? '').split(',').includes(kind));
