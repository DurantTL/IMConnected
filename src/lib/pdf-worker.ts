// The PDF check in a thread of its own (issue #310): a file made to be slow holds up nobody, and is given up on after a few
// seconds. One at a time, so several large files don't fill the memory together.
import { Worker } from 'node:worker_threads';
import source from './pdf-clean.mjs?raw';

export type PdfReason = 'pdf' | 'encrypted' | 'script' | 'attachment' | 'details' | 'damaged' | 'complex';
export type Cleaned = { bytes: Uint8Array } | { reason: PdfReason };

const LIMIT_MS = 15_000;
// The module itself (its only import is Node's own zlib), and the few lines that answer.
const CODE = new URL(`data:text/javascript;base64,${Buffer.from(`${source}
import { parentPort, workerData } from 'node:worker_threads';
try {
  const bytes = cleanPdf(Buffer.from(workerData.buffer, workerData.byteOffset, workerData.byteLength));
  parentPort.postMessage({ bytes });
} catch (err) {
  if (!(err instanceof PdfRefusal)) throw err;
  parentPort.postMessage({ reason: err.reason });
}
`).toString('base64')}`);

let last: Promise<unknown> = Promise.resolve();

export function cleanPdfApart(input: Uint8Array): Promise<Cleaned> {
  const run = last.then(() => new Promise<Cleaned>((resolve, reject) => {
    const worker = new Worker(CODE, { workerData: input, resourceLimits: { maxOldGenerationSizeMb: 768 } });
    const done = (answer: Cleaned) => { clearTimeout(timer); resolve(answer); void worker.terminate(); };
    const timer = setTimeout(() => done({ reason: 'complex' }), LIMIT_MS);
    worker.once('message', done);
    worker.once('error', (err: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      if (err.code === 'ERR_WORKER_OUT_OF_MEMORY') resolve({ reason: 'complex' });
      else reject(err);
    });
    worker.once('exit', () => { clearTimeout(timer); reject(new Error('the PDF check stopped')); });
  }));
  last = run.catch(() => {});
  return run;
}
