// What "New" offers (issue #250), in one place for the New menu and quick search (issue #253). `kind` is posted to the
// existing /api/admin/drafts/new; `href` is a link.
import { CONTENT_TYPES, TYPE_HINT, TYPE_LABEL, type ContentType } from './content-types';
import { can, type Actor } from './permissions';
import { kindOn } from './features';

export interface Start { label: string; search: string; hint: string; words: string; kind?: 'story' | 'announcement' | 'event' | ContentType; href?: string }

const WORDS = { video: 'clip youtube vimeo', audio: 'podcast sermon episode recording', gallery: 'photos pictures album', live: 'livestream broadcast service', document: 'pdf bulletin form report' };

export function newStarts(actor: Actor | null | undefined): Start[] {
  const drafts: Start[] = [
    { kind: 'story', label: 'Story', search: 'New story', hint: 'Write one yourself', words: 'write create add start' },
    { kind: 'announcement', label: 'Announcement', search: 'New announcement', hint: 'A short notice with a flyer', words: 'write create add start notice flyer' },
    { kind: 'event', label: 'Event', search: 'New event', hint: 'Something with a date', words: 'write create add start date' },
    ...CONTENT_TYPES.map((t): Start => ({ kind: t, label: TYPE_LABEL[t], search: `New ${TYPE_LABEL[t].toLowerCase()}`, hint: TYPE_HINT[t], words: `write create add start ${WORDS[t]}` })),
  ];
  return [
    ...(can(actor, 'draft.create') ? drafts.filter((d) => kindOn(d.kind)) : []), // a type that is turned off can't be started (issue #296)
    ...(can(actor, 'page.manage') ? [{ href: '/admin/pages', label: 'Page', search: 'New page', hint: 'Such as About or Contact', words: 'create add start about contact' }] : []),
    ...(can(actor, 'media.use') ? [{ href: '/admin/media#upload', label: 'Photo', search: 'Add a photo', hint: 'Add to the photo library', words: 'new upload picture image library' }] : []),
  ];
}
