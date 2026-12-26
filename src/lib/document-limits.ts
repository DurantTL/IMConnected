/** The limits on uploaded documents (issue #310), in one place. */
export const DOCUMENT_LIMITS = {
  fileMB: 15,
  /** New documents one person may upload in 24 hours. */
  personDayMB: 150,
  /** Everything uploaded and still kept. */
  totalGB: 2,
  /** The disk must keep this much free beyond the room the upload needs. */
  freeReserveMB: 500,
  /** Uploads arriving at the same time: one person, everyone. */
  atOncePerson: 1,
  atOnce: 4,
} as const;
