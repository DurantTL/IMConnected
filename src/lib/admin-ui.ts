// Small display helpers for the drafts pages.
import { getSection, areaLabel } from './sections';

/** "Oct 19, 2026, 14:05 UTC". The page script swaps in the viewer's own time zone. */
export function fmtTime(ms: number): string {
  const d = new Date(ms);
  return d.toLocaleString('en-US', { timeZone: 'UTC', year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }) + ' UTC';
}

export const sectionLabel = (key: string, area?: string) => {
  const sec = getSection(key)?.label ?? key;
  const a = areaLabel(key, area);
  return a ? `${sec} · ${a}` : sec;
};

/** Messages for the fixed ?n= codes the action routes redirect with. */
export const NOTICES: Record<string, string> = {
  saved: 'Changes saved.',
  saved_choice_dropped: 'Your other changes were saved.',
  magazine_saved: 'Magazine choice saved.',
  magazine_added: 'Added to the magazine.',
  work_saved: 'Saved.',
  work_handed_back: 'You handed this back. Nobody is assigned now.',
  note_added: 'Note added.',
  note_deleted: 'Note deleted.',
  rejected: 'Draft rejected. Its photos are kept for 30 days.',
  restored: 'Draft restored. It is marked Opened.',
  version_made: 'This is a new version, copied from the story you were on. Translate the words, then publish it as its own story.',
  translation_checked: 'Recorded: you have checked this translation. It can be published.',
  translation_unlinked: 'This version is no longer linked to the others.',
  uploaded: 'Photos uploaded.',
  library_added: 'Photo added from the library. Any description and caption it had were copied; check that they fit this story.',
  library_saved: 'Details saved. They are used the next time this photo is added to a story; nothing already made changed.',
  library_uploaded: 'Photo added to the library.',
  library_already: 'That photo was already in the library. Nothing changed.',
  library_kept: 'That photo was already in the library from a published story. It is now kept there. The story’s details are shown while it is published.',
  library_hidden: 'This photo is no longer offered. Stories and drafts that already hold it are unchanged.',
  library_offered: 'This photo is offered in the library again.',
  library_unblocked: 'That photo can be added to the library again.',
  library_deleted: 'Photo deleted from the library.',
  photos: 'Photos updated.',
  photo_moved: 'Photo order saved. Inline photo markers still point at the same photos.',
  photos_markers: 'Photos updated. Some inline photo or gallery markers changed or could not be kept; review the inline photos.',
  photo_unchanged: 'The photo is already in that place.',
  photo_replaced: 'Photo replaced. Its alt text, caption, crop and place in the story were kept.',
  document_added: 'Document added.',
  video_added: 'Video added at the end of the story as a video module.',
  audio_added: 'Recording added at the end of the story as an audio module.',
  review_submitted: 'Sent for review. You can read it but not change it until a reviewer sends it back or you withdraw it.',
  review_withdrawn: 'Withdrawn from review. You can edit it again.',
  page_saved: 'Saved. The page on the site has not changed.',
  page_published: 'Published. The page is on the site now.',
  page_unpublished: 'Unpublished. The page is off the site; everything in it is kept here.',
  page_deleted: 'The page was deleted.',
  page_restored: 'The earlier version is now the working copy. The page on the site has not changed.',
  page_photos: 'Photos updated.',
  page_photos_markers: 'Photos updated. A {{photo}} line no longer matches a photo; check the text.',
  page_photos_skipped: 'A photo that was already on this page was not added again.',
  review_changes: 'Changes requested. The note is now at the top of the draft.',
  review_changes_unscheduled: 'Changes requested. The scheduled publish was removed, so nothing will be published automatically.',
  review_approved: 'Approved. It is not published yet: use Publish or schedule it.',
  scheduled: 'Scheduled. The server will publish it at the time shown, and you can unschedule it until then.',
  unscheduled: 'Schedule removed. Nothing will be published automatically.',
  // 'published' is shown by the draft page itself, with a link to the story.
  published: "Published. It's live now.",
  published_featured_kept: "Published. It's live now. The Featured change was not applied.",
  unpublished: "Story unpublished. It's off the site now.",
};

/** Only an address that looks like an email gets a mailto: link. */
/** The message for a ?n= code, or '' for anything that is not one of ours. */
export const noticeText = (code: string | null | undefined): string => (code && Object.hasOwn(NOTICES, code) ? NOTICES[code] : '');

export const looksLikeEmail = (v: string) => /^[^\s@<>"',;:?&]+@[^\s@<>"',;:?&]+\.[^\s@<>"',;:?&]+$/.test(v);

/** A YYYY-MM-DD day in words: "Fri, Oct 3, 2026". The day is read as written, whatever the server's zone. */
export const fmtDay = (day: string): string => new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }).format(new Date(day + 'T12:00:00Z'));

/** Who a draft is assigned to, as this viewer may see it (issue #180): names only for someone who may assign it. */
export function assigneeText(w: { assigneeId: number | null; assigneeName: string | null; needsOwner: boolean }, viewerId: number, mayAssign: boolean): string {
  if (w.assigneeId === null) return 'Nobody assigned';
  if (mayAssign && w.needsOwner) return `Needs a new owner (was ${w.assigneeName ?? 'someone'})`;
  if (w.assigneeId === viewerId) return 'Assigned to you';
  return mayAssign ? `Assigned to ${w.assigneeName ?? 'someone'}` : 'Assigned to someone else';
}
