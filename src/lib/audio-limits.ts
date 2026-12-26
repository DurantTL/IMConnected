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
/** "31 sec", "12 min", "1 hr 5 min"; "489 KB", "28.4 MB". The page and the editor say them alike. */
export function audioLength(seconds: number): string {
  if (seconds < 60) return `${Math.round(seconds)} sec`;
  const min = Math.round(seconds / 60), hr = Math.floor(min / 60);
  return hr ? `${hr} hr${min % 60 ? ` ${min % 60} min` : ''}` : `${min} min`;
}
export const audioSize = (bytes: number) => (bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);
