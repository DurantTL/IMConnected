// The video of a set of pictures (issue #277): each picture in turn, its parts arriving, a phone screen scrolling, with the
// person's own sound if they chose one. Pictures are drawn by scripts/design/picture.ts, as for saving. Nothing is sent
// anywhere and the sound file is only read here.
import type { Design, SizeKey } from '../../lib/design-data';
import { PictureError, prepare, type Painter, type Source } from '../design/picture';

export type Motion = 'rise' | 'slide' | 'pop' | 'none';
const FPS = 30, CROSS = 0.45;
const ease = (t: number) => 1 - (1 - Math.min(1, Math.max(0, t))) ** 3;

interface Shot {
  whole: HTMLCanvasElement;
  ground: HTMLCanvasElement | null;
  parts: { image: HTMLCanvasElement; x: number; y: number; blend: GlobalCompositeOperation }[];
  /** Kept for a picture with a phone, which is drawn again for every step of its scrolling. */
  live: Painter | null;
}
export interface Film { width: number; height: number; seconds: number; draw(ctx: CanvasRenderingContext2D, t: number): void; done(): void }

const stopped = (signal: AbortSignal) => { if (signal.aborted) throw new DOMException('Cancelled', 'AbortError'); };

export async function makeFilm(sources: Source[], size: SizeKey, w: number, h: number, motion: Motion, each: number, say: (words: string) => void, signal: AbortSignal): Promise<Film> {
  const shots: Shot[] = [];
  /** Gives the memory of every canvas back at once: a set can hold a hundred of them, and Safari waits long to do it. */
  const done = () => {
    for (const s of shots) {
      s.live?.done();
      for (const canvas of [s.whole, s.ground, ...s.parts.map((p) => p.image)]) if (canvas) { canvas.width = 0; canvas.height = 0; }
    }
    shots.length = 0;
  };
  try {
    for (const [i, source] of sources.entries()) {
      say(`Getting picture ${i + 1} of ${sources.length} ready…`);
      stopped(signal);
      const painter = await prepare(source, size, w, signal);
      const design: Design = source.design;
      const phone = design.layers.some((l) => l.type === 'phone');
      const shot: Shot = { whole: painter.paint(), ground: null, parts: [], live: null };
      shots.push(shot);
      if (phone && motion !== 'none') { shot.live = painter; continue; }
      if (motion !== 'none') {
        shot.ground = painter.paint({ only: [] });
        for (const layer of design.layers) {
          const part = painter.part(layer.id);
          if (part) shot.parts.push({ ...part, blend: layer.blend === 'normal' ? 'source-over' : layer.blend });
        }
      }
      painter.done();
      await new Promise((next) => setTimeout(next));
    }
  } catch (err) {
    done();
    throw err;
  }
  const seconds = shots.length * each;
  const draw = (ctx: CanvasRenderingContext2D, t: number) => {
    const cw = ctx.canvas.width, ch = ctx.canvas.height;
    const n = Math.min(shots.length - 1, Math.max(0, Math.floor(t / each)));
    const at = Math.min(each, t - n * each);
    const shot = shots[n];
    const enter = motion === 'none' || n === 0 ? 1 : ease(at / CROSS);
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    if (enter < 1) ctx.drawImage(shots[n - 1].whole, 0, 0, cw, ch);
    ctx.globalAlpha = enter;
    if (shot.live) {
      // Still for a moment, then scrolls until a moment before the next picture.
      const frame = shot.live.paint({ roll: 0.3 * Math.min(1, Math.max(0, (at - 0.8) / Math.max(0.5, each - 1.6))) });
      ctx.drawImage(frame, 0, 0, cw, ch);
      frame.width = 0; frame.height = 0;
    } else if (!shot.ground) ctx.drawImage(shot.whole, 0, 0, cw, ch);
    else {
      // The parts arrive one after another and have all settled well before the picture changes.
      const step = shot.parts.length ? Math.min(0.14, (each * 0.4) / shot.parts.length) : 0;
      if (at >= 0.1 + step * shot.parts.length + 0.6) ctx.drawImage(shot.whole, 0, 0, cw, ch);
      else {
        ctx.drawImage(shot.ground, 0, 0, cw, ch);
        const k = cw / w;
        shot.parts.forEach((part, i) => {
          const e = ease((at - 0.1 - step * i) / 0.6);
          if (!e) return;
          ctx.save();
          ctx.globalAlpha = enter * e;
          ctx.globalCompositeOperation = part.blend;
          const pw = part.image.width * k, ph = part.image.height * k;
          let x = part.x * k, y = part.y * k, scale = 1;
          if (motion === 'rise') y += (1 - e) * ch * 0.04;
          if (motion === 'slide') x += (i % 2 ? 1 : -1) * (1 - e) * cw * 0.1;
          if (motion === 'pop') scale = 0.85 + 0.15 * e;
          ctx.drawImage(part.image, x + (pw * (1 - scale)) / 2, y + (ph * (1 - scale)) / 2, pw * scale, ph * scale);
          ctx.restore();
        });
      }
    }
    ctx.globalAlpha = 1;
  };
  return { width: w, height: h, seconds, draw, done };
}

/** A page that is not in front is slowed down by the browser, and the video would jump. */
const LEFT = 'The video stopped because this page was not in front while it was being made. Nothing was saved. Try again and keep this page open until it is done.';

/** Plays the film once on the canvas; `frame` is told after every step. */
export function run(film: Film, ctx: CanvasRenderingContext2D, signal: AbortSignal, frame: (t: number) => void = () => {}): Promise<void> {
  return new Promise((resolve, reject) => {
    const started = performance.now();
    let timer = 0;
    const finish = (err?: unknown) => { window.clearInterval(timer); signal.removeEventListener('abort', abort); if (err) reject(err); else resolve(); };
    const abort = () => finish(new DOMException('Cancelled', 'AbortError'));
    signal.addEventListener('abort', abort, { once: true });
    const step = () => {
      try {
        const t = Math.min(film.seconds, (performance.now() - started) / 1000);
        film.draw(ctx, Math.min(t, film.seconds - 0.001));
        frame(t);
        if (t >= film.seconds) finish();
      } catch (err) { finish(err); }
    };
    step();
    timer = window.setInterval(step, 1000 / FPS);
  });
}

/** Records the film. `sound` was made in the click that asked, so the browser lets it play. */
export async function record(film: Film, type: string, sound: { context: AudioContext; file: File } | null, say: (words: string) => void, progress: (done: number) => void, signal: AbortSignal): Promise<Blob> {
  const stage = document.createElement('canvas');
  stage.width = film.width; stage.height = film.height;
  const ctx = stage.getContext('2d');
  if (!ctx) throw new PictureError('This browser could not make the video.');
  try {
    return await take(film, type, sound, say, progress, signal, stage, ctx);
  } finally {
    stage.width = 0; stage.height = 0;
  }
}
async function take(film: Film, type: string, sound: { context: AudioContext; file: File } | null, say: (words: string) => void, progress: (done: number) => void, signal: AbortSignal, stage: HTMLCanvasElement, ctx: CanvasRenderingContext2D): Promise<Blob> {
  let audio: MediaStreamTrack | null = null, player: AudioBufferSourceNode | null = null;
  if (sound) {
    try {
      const buffer = await sound.context.decodeAudioData(await sound.file.arrayBuffer());
      await sound.context.resume();
      player = sound.context.createBufferSource();
      player.buffer = buffer;
      player.loop = buffer.duration < film.seconds;
      const volume = sound.context.createGain();
      const to = sound.context.createMediaStreamDestination();
      player.connect(volume).connect(to);
      audio = to.stream.getAudioTracks()[0];
      volume.gain.setValueAtTime(1, sound.context.currentTime + Math.max(0, film.seconds - 1.2));
      volume.gain.linearRampToValueAtTime(0, sound.context.currentTime + film.seconds);
    } catch {
      throw new PictureError('That sound file could not be read. Try an MP3, M4A or WAV file, or make the video without it.');
    }
  }
  stopped(signal);
  film.draw(ctx, 0);
  const stream = stage.captureStream(FPS);
  if (audio) stream.addTrack(audio);
  const recorder = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 8_000_000 });
  const chunks: Blob[] = [];
  recorder.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data); };
  const away = new AbortController();
  const hidden = () => { if (document.visibilityState === 'hidden') away.abort(); };
  document.addEventListener('visibilitychange', hidden);
  const either = AbortSignal.any([signal, away.signal]);
  try {
    hidden();
    stopped(either);
    const ended = new Promise<void>((resolve, reject) => {
      recorder.onstop = () => resolve();
      recorder.onerror = () => reject(new PictureError('The video could not be recorded in this browser.'));
    });
    say(`Making the video. It takes about ${Math.round(film.seconds)} seconds. Keep this page open.`);
    recorder.start(500);
    player?.start();
    await run(film, ctx, either, (t) => progress(t / film.seconds));
    await new Promise((next) => setTimeout(next, 250));
    recorder.stop();
    await ended;
  } catch (err) {
    if (away.signal.aborted && !signal.aborted) throw new PictureError(LEFT);
    throw err;
  } finally {
    document.removeEventListener('visibilitychange', hidden);
    if (recorder.state !== 'inactive') recorder.stop();
    stream.getTracks().forEach((track) => track.stop());
  }
  if (!chunks.length) throw new PictureError('The video came out empty. Keep this page in front while it is made.');
  return new Blob(chunks, { type: type.split(';')[0] });
}
