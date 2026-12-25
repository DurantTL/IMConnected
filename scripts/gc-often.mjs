// Test only: `node --expose-gc --import ./scripts/gc-often.mjs <server>` collects garbage all the time, which is when a
// request left to its abort signal alone stops being limited (src/lib/db/deadline.mjs).
setInterval(() => globalThis.gc?.(), 100).unref();
