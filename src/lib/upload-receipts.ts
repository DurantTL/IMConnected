// What became of a photo upload from the editor page (issue #222), so that a page whose answer was lost can ask, a repeat
// of the same request adds nothing twice, and one the page was told did not arrive never does. Held in memory in the one
// server process. A restart forgets; what keeps a late upload out then is the draft's version, which was moved on when the
// page was told (drafts.ts, `giveUpUpload`).
export interface UploadReceipt {
  /** The version the upload's own transaction produced. */
  updatedAt: number;
  photoIds: number[];
}
/** `working`: in the server now. `done`: added. `given-up`: the page was told it will not be; `updatedAt` is the version since. */
export type UploadState = { state: 'working' } | ({ state: 'done' } & UploadReceipt) | { state: 'given-up'; updatedAt: number };

const KEEP_MS = 60 * 60 * 1000;
/** Each person has their own: one person's uploads never push out another's. */
const MOST_EACH = 100;
const people = new Map<number, Map<string, { at: number; value: UploadState }>>();
const key = (draftId: number, id: string) => `${draftId}:${id}`;

export const isUploadId = (id: string): boolean => /^[A-Za-z0-9-]{8,64}$/.test(id);

export function uploadState(userId: number, draftId: number, id: string): UploadState | undefined {
  const found = people.get(userId)?.get(key(draftId, id));
  return found && Date.now() - found.at < KEEP_MS ? found.value : undefined;
}
export function noteUpload(userId: number, draftId: number, id: string, value: UploadState): void {
  const own = people.get(userId) ?? new Map();
  people.set(userId, own);
  own.delete(key(draftId, id));
  if (own.size >= MOST_EACH) own.delete(own.keys().next().value!);
  own.set(key(draftId, id), { at: Date.now(), value });
}
export function forgetUpload(userId: number, draftId: number, id: string): void {
  people.get(userId)?.delete(key(draftId, id));
}
