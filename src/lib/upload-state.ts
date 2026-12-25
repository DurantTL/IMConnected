// What becomes of a photo the editor page sends (issue #222), as one small state machine. Pure: the page's requests,
// version and cards are handed in. scripts/test-upload-state.mjs runs it through every order of events.
//
//   none     nothing on its way
//   sending  a request is out, or its lost answer is being asked about
//   unknown  nobody could say what became of it: it is asked about again before anything is saved
//   settled  found out later that it had arrived: the same files added again use it, and are not sent twice
//
// One step runs at a time and everyone waits for that one: a save, an autosave, another upload, and the buttons that save
// first (publish, review) all call `settle()`, which never rejects and never leaves a step behind.

export interface Sent { id: string; version: string; files: string }
export type Answer<P> =
  | { was: 'arrived'; photos: P[]; updatedAt: number }
  /** It did not arrive and, by this answer, never will. `updatedAt`: the draft's version after that was made sure. */
  | { was: 'not'; updatedAt?: number }
  | { was: 'refused'; message: string }
  /** No word from the app (or the person has to sign in again first). */
  | { was: 'unknown' };
export type Outcome<P> = Answer<P> | { was: 'none' };

export interface UploadIo<P> {
  /** Asks the site what became of an upload. */
  ask(sent: Sent): Promise<Answer<P>>;
  /** The draft's version is now `updatedAt` for this page, if it still has the one that was sent. */
  take(updatedAt: number, sent: Sent): void;
  /** New photos into the page's list and cards. */
  show(photos: P[]): Promise<void>;
  /** Are these photos still in the story's list? */
  has(photos: P[]): boolean;
  pause(ms: number): Promise<unknown>;
  /** The answer was lost: the site is being asked. */
  asking(): void;
  /** An upload nobody was still waiting for has been decided. */
  decided(outcome: Answer<P>): void;
}

export const ASK_AFTER = [500, 2000, 4000];

export function createUploads<P>(io: UploadIo<P>) {
  type State = { name: 'none' } | { name: 'sending' | 'unknown'; sent: Sent } | { name: 'settled'; files: string; photos: P[] };
  let state: State = { name: 'none' };
  /** The one step running. */
  let running: Promise<Outcome<P>> | null = null;

  const safe = async (step: () => Promise<Answer<P>>): Promise<Answer<P>> => {
    try { return await step(); } catch { return { was: 'unknown' }; }
  };
  /** Starts a step. It is what everyone waits for until it ends, however it ends. */
  function run(step: () => Promise<Outcome<P>>): Promise<Outcome<P>> {
    // The extra turn lets `running` be set before the step can finish.
    const made: Promise<Outcome<P>> = Promise.resolve().then(step).catch((): Outcome<P> => ({ was: 'unknown' })).finally(() => { if (running === made) running = null; });
    running = made;
    return made;
  }
  async function apply(answer: Answer<P>, sent: Sent): Promise<Answer<P>> {
    if (answer.was === 'unknown') { state = { name: 'unknown', sent }; return answer; }
    state = { name: 'none' };
    // The version first: whatever goes wrong with showing the photos, the page does not save over its own upload.
    try { if (answer.was !== 'refused' && answer.updatedAt !== undefined) io.take(answer.updatedAt, sent); } catch { /* the next save says so */ }
    if (answer.was === 'arrived') { try { await io.show(answer.photos); } catch { /* the photos are in the draft all the same */ } }
    return answer;
  }

  /** Waits for whatever is running, and asks once about an upload nobody knows about. 'none': nothing is in the way. */
  function settle(): Promise<Outcome<P>> {
    if (running) return running;
    if (state.name !== 'unknown') return Promise.resolve({ was: 'none' });
    const { sent } = state;
    return run(async () => {
      const answer = await apply(await safe(() => io.ask(sent)), sent);
      if (answer.was === 'arrived') state = { name: 'settled', files: sent.files, photos: answer.photos };
      if (answer.was !== 'unknown') { try { io.decided(answer); } catch { /* only words */ } }
      return answer;
    });
  }

  function send(sent: Sent, post: () => Promise<Answer<P>>): Promise<Outcome<P>> {
    state = { name: 'sending', sent };
    return run(async () => {
      let answer = await safe(post);
      if (answer.was === 'unknown') {
        try { io.asking(); } catch { /* only words */ }
        for (const wait of ASK_AFTER) {
          try { await io.pause(wait); } catch { break; }
          answer = await safe(() => io.ask(sent));
          if (answer.was !== 'unknown') break;
        }
      }
      return apply(answer, sent);
    });
  }

  /**
   * Sends `files`, or uses what is already known about them. `ready` saves what is typed first and says what to send;
   * it gives null when the words could not be saved (nothing is sent then).
   */
  async function upload(files: string, ready: () => Promise<{ sent: Sent; post: () => Promise<Answer<P>> } | null>): Promise<Outcome<P> | { was: 'blocked' }> {
    for (;;) {
      if (running) { await running; continue; }
      if (state.name === 'unknown') {
        const same = state.sent.files === files;
        const answer = await settle();
        if (answer.was === 'unknown') return answer;
        if (same && answer.was === 'arrived') { state = { name: 'none' }; return answer; }
        if (same && answer.was === 'refused') return answer;
        continue;
      }
      if (state.name === 'settled' && state.files === files) {
        const { photos } = state;
        state = { name: 'none' };
        if (io.has(photos)) return { was: 'arrived', photos, updatedAt: 0 };
        continue;
      }
      const next = await ready();
      if (!next) return { was: 'blocked' };
      // Something else may have begun while the words were being saved.
      if (running || (state as State).name === 'unknown') continue;
      return send(next.sent, next.post);
    }
  }

  return {
    settle,
    upload,
    /** Must something be found out before a save? */
    pending: () => !!running || state.name === 'unknown',
    state: () => state.name,
  };
}
