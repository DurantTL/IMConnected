// How the dashboard shows a draft's photo. A published photo's public address closes when the story is unpublished, so
// signed-in people get every photo of the site's own through /api/admin/photos/<id>, which follows permissions.ts.
const OWN = /^\/(?:media|images)\/stories\//;

/** The path of an address on this site, relative or written in full with SITE_URL; '' for anywhere else. */
export function ownPhotoPath(url: string): string {
  if (OWN.test(url)) return url;
  try {
    const origin = process.env.SITE_URL ? new URL(process.env.SITE_URL).origin : '';
    if (origin && url.startsWith(`${origin}/`) && OWN.test(url.slice(origin.length))) return url.slice(origin.length);
  } catch { /* a malformed SITE_URL: only relative addresses count */ }
  return '';
}

/** The address a dashboard page uses for a draft photo; '' when it has none. */
export const adminPhotoSrc = (p: { id: number; path?: string | null; url?: string | null }): string =>
  p.path || (p.url && ownPhotoPath(p.url)) ? `/api/admin/photos/${p.id}` : p.url ?? '';
