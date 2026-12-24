// A time limit that covers the whole request, its answer included.
//
// `fetch(url, { signal: AbortSignal.timeout(ms) })` is not enough on its own: once the headers are in, Node may
// garbage-collect the request while the body is still arriving, and then the signal no longer stops anything, so a
// slow answer is waited for without end. Here our own timer races the work, whatever became of the request.
// In src/lib/db because the Docker image copies that folder for the plain Node scripts.

/**
 * Runs `work(signal)` for at most `ms` and rejects with a TimeoutError after that. Read the answer inside `work`.
 * @template T
 * @param {number} ms
 * @param {(signal: AbortSignal) => Promise<T>} work
 * @returns {Promise<T>}
 */
export async function withDeadline(ms, work) {
  const controller = new AbortController();
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  /** @type {Promise<never>} */
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(new DOMException('The request took too long.', 'TimeoutError'));
      controller.abort();
    }, ms);
  });
  try {
    return await Promise.race([work(controller.signal), late]);
  } finally {
    clearTimeout(timer);
  }
}
