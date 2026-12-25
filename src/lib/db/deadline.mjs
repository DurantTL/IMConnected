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

/**
 * Reads an answer's body inside withDeadline(). Once the headers are in, the abort may no longer reach the request
 * (see above): the caller is still let go on time, but the connection would stay open for as long as the other side
 * keeps sending. Cancelling the body ourselves closes it. Resolves null when the body is over `max` bytes (counted
 * after any decompression).
 * @param {Response} res
 * @param {AbortSignal} signal the one withDeadline() handed to the work
 * @param {number} [max]
 * @returns {Promise<string | null>}
 */
export async function answerText(res, signal, max = Infinity) {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const stop = () => { reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', stop, { once: true });
  try {
    if (signal.aborted) stop();
    const decoder = new TextDecoder();
    let text = '';
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      signal.throwIfAborted(); // a cancelled read ends like a finished one: never take half an answer for a whole one
      if (done) return text + decoder.decode();
      total += value.byteLength;
      if (total > max) {
        stop();
        return null;
      }
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    signal.removeEventListener('abort', stop);
  }
}
