// A short video of a design, recorded in the browser (issue #274): the parts arrive gently one after another, or the whole
// design stays still. The last frame is the very picture the PNG would be.
import type { SizeKey } from '../../lib/design-data';
import { fullSize, prepare, PictureError, type Source } from './picture';

const SECONDS = 6, FPS = 30;
const KINDS = ['video/mp4;codecs=avc1.42E01E', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm'];

/** What this browser records, or null when it can't. */
export function videoKind(): { type: string; extension: 'mp4' | 'webm' } | null {
  if (typeof MediaRecorder === 'undefined' || !HTMLCanvasElement.prototype.captureStream) return null;
  const type = KINDS.find((t) => MediaRecorder.isTypeSupported(t));
  return type ? { type, extension: type.startsWith('video/mp4') ? 'mp4' : 'webm' } : null;
}

/** Both sides even and the longer at most 1920, which every encoder takes. */
export function videoSize(size: SizeKey): { w: number; h: number } {
  const full = fullSize(size);
  const scale = Math.min(1, 1920 / Math.max(full.w, full.h));
  return { w: Math.round((full.w * scale) / 2) * 2, h: Math.round((full.h * scale) / 2) * 2 };
}

export async function makeVideo(source: Source, size: SizeKey, still: boolean, say: (words: string) => void, signal: AbortSignal): Promise<Blob> {
  const kind = videoKind();
  if (!kind) throw new PictureError('This browser can’t make videos. Try Chrome, Edge or Safari on a computer.');
  const { w, h } = videoSize(size);
  const watch = new AbortController();
  const hidden = () => { if (document.visibilityState === 'hidden') watch.abort(); };
  document.addEventListener('visibilitychange', hidden);
  hidden();
  try {
    return await record(source, size, still, say, signal, watch.signal, kind.type, w, h);
  } finally {
    document.removeEventListener('visibilitychange', hidden);
  }
}

/** A page that is not in front is slowed down by the browser, and the video would jump. */
const LEFT = 'The video stopped because this page was not in front while it was being made. Nothing was saved. Try again and keep this page open until it is done.';

async function record(source: Source, size: SizeKey, still: boolean, say: (words: string) => void, signal: AbortSignal, away: AbortSignal, type: string, w: number, h: number): Promise<Blob> {
  const check = () => {
    if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');
    if (away.aborted) throw new PictureError(LEFT);
  };
  check();
  say('Loading the fonts and photos…');
  const painter = await prepare(source, size, w, signal);
  let whole: HTMLCanvasElement;
  let ground: HTMLCanvasElement | null = null;
  const parts: { image: HTMLCanvasElement; x: number; y: number; blend: GlobalCompositeOperation }[] = [];
  try {
    whole = painter.paint();
    if (!still) {
      ground = painter.paint({ only: [] });
      const layers = source.design.layers.slice(0, 40);
      for (const [at, layer] of layers.entries()) {
        say(`Getting the parts ready: ${at + 1} of ${layers.length}`);
        const part = painter.part(layer.id);
        if (part) parts.push({ ...part, blend: layer.blend === 'normal' ? 'source-over' : layer.blend });
        await new Promise((done) => setTimeout(done));
        check();
      }
    }
  } finally {
    painter.done();
  }
  check();
  const stage = document.createElement('canvas');
  stage.width = w; stage.height = h;
  const paint = stage.getContext('2d')!;
  const step = parts.length ? Math.min(0.45, (SECONDS - 3) / parts.length) : 0;
  const settled = 0.3 + step * parts.length + 0.7;
  const frame = (t: number) => {
    paint.globalCompositeOperation = 'source-over';
    paint.globalAlpha = 1;
    if (still || t >= settled || !ground) { paint.drawImage(whole, 0, 0, w, h); return; }
    paint.drawImage(ground, 0, 0, w, h);
    parts.forEach((part, i) => {
      const done = Math.min(1, Math.max(0, (t - 0.3 - step * i) / 0.7));
      if (!done) return;
      const eased = 1 - (1 - done) ** 3;
      paint.globalAlpha = eased;
      paint.globalCompositeOperation = part.blend;
      paint.drawImage(part.image, part.x, part.y + (1 - eased) * h * 0.03);
    });
  };
  frame(0);
  const stream = stage.captureStream(FPS);
  const recorder = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 8_000_000 });
  const chunks: Blob[] = [];
  recorder.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data); };
  let timer = 0;
  try {
    await new Promise<void>((done, fail) => {
      recorder.onstop = () => done();
      recorder.onerror = () => fail(new PictureError('The video could not be recorded in this browser.'));
      signal.addEventListener('abort', () => fail(new DOMException('Cancelled', 'AbortError')), { once: true });
      away.addEventListener('abort', () => fail(new PictureError(LEFT)), { once: true });
      recorder.start(500);
      const started = performance.now();
      timer = window.setInterval(() => {
        const t = (performance.now() - started) / 1000;
        frame(t);
        say(`Making the video: ${Math.min(100, Math.round((t / SECONDS) * 100))}%. Keep this page open.`);
        if (t >= SECONDS && recorder.state !== 'inactive') { window.clearInterval(timer); recorder.stop(); }
      }, 1000 / FPS);
    });
  } finally {
    window.clearInterval(timer);
    if (recorder.state !== 'inactive') recorder.stop();
    stream.getTracks().forEach((track) => track.stop());
  }
  if (!chunks.length) throw new PictureError('The video came out empty. Keep this page in front while it is made.');
  return new Blob(chunks, { type: type.split(';')[0] });
}
