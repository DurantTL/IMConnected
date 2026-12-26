/** The limits on uploaded recordings (issue #257), in one place. */
export const AUDIO_LIMITS = {
  fileMB: 60,
  /** New recordings one person may upload in 24 hours. */
  personDayMB: 300,
  /** Everything uploaded and still kept. */
  totalGB: 5,
  /** The disk must keep this much free beyond the room the upload needs. */
  freeReserveMB: 500,
  /** Uploads arriving at the same time: one person, everyone. */
  atOncePerson: 2,
  atOnce: 6,
} as const;
export const AUDIO_EXTENSIONS = '.mp3,.m4a,audio/mpeg,audio/mp4';
