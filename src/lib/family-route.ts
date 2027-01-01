// What the public family notice pages show (issue #270). Only while the feature is on. The list itself is there before
// anything is approved, saying so and offering the form (issue #334); a kind or page with no approved notice is the same
// uncached 404 as every address while the feature is off, and an unreadable database is a 503.
import { familyPagesOn, familySettings, publicCounts, publicPage, type Notice } from './family-notices';
import { KINDS, KIND_INFO, PER_PAGE, kindBySlug, offeredKinds, type Kind } from './family-rules';
import { groupNames, groupsOn } from './groups';

export interface FamilyView {
  kind: Kind | null;
  notices: Notice[];
  page: number;
  pages: number;
  kinds: { slug: string; label: string }[];
  index: boolean;
  canSend: boolean; // false when every kind is unticked in the settings
  groups: Map<string, string>;
}

const missing = () => new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });

export function familyView(slug: string | null, page: number | null): FamilyView | Response {
  try {
    if (!familyPagesOn() || page === null) return missing();
    const kind = slug === null ? null : kindBySlug(slug);
    if (kind === undefined) return missing();
    const counts = publicCounts();
    const total = kind ? counts.get(kind) ?? 0 : [...counts.values()].reduce((a, b) => a + b, 0);
    const pages = Math.ceil(total / PER_PAGE);
    const empty = !total && !kind && page === 1;
    if (!empty && (!total || page > pages)) return missing();
    return {
      kind, page, pages, canSend: offeredKinds(familySettings()).length > 0, notices: publicPage(kind, page), index: !empty && familySettings().index, // an empty list is never offered to search engines
      kinds: KINDS.filter((k) => counts.get(k)).map((k) => ({ slug: KIND_INFO[k].slug, label: KIND_INFO[k].many })),
      groups: groupsOn() ? groupNames() : new Map(),
    };
  } catch (err) {
    console.error('[family] the notices could not be read:', err instanceof Error ? err.message.slice(0, 200) : 'unknown error');
    return new Response('Temporarily unavailable', { status: 503, headers: { 'Cache-Control': 'no-store', 'Content-Type': 'text/plain; charset=utf-8' } });
  }
}
/** The address of a notice's photo on the public site. */
export const publicPhotoHref = (n: { id: number; photoFile: string }): string => `/family-notices/photo/${n.id}/${n.photoFile}`;
