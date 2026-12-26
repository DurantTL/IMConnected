/** The limits on uploaded clips (issue #258), in one place. Pure: the editor uses it in the browser too. */
export const VIDEO_LIMITS = {
  fileMB: 200,
  /** New clips one person may upload in 24 hours. */
  personDayMB: 600,
  /** Everything uploaded and still kept. */
  totalGB: 10,
  /** The disk must keep this much free beyond the room the upload needs. */
  freeReserveMB: 500,
  /** Uploads arriving at the same time: one person, everyone. */
  atOncePerson: 2,
  atOnce: 3,
  captionsKB: 256,
  captionCues: 2000,
  cueText: 500,
} as const;
export const VIDEO_EXTENSIONS = '.mp4,video/mp4';
export const CAPTION_EXTENSIONS = '.vtt,.srt,text/vtt';
