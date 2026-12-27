// A photo grows from its place on the page when the viewer opens and returns to it on close (issue #198).
// Decoration on top of the existing native <dialog>: the real viewer is fully there underneath from the first
// frame, the flying copy never takes the pointer, and any input or change ends it at once. Only transform and
// opacity move. When a clean movement is not possible (photo not loaded, out of view, cut off by a carousel,
// pinch-zoomed page), only the dark backdrop fades. Nothing happens with reduced motion or under /admin.

interface Box { x: number; y: number; w: number; h: number }
export interface Thumb { img: HTMLImageElement; box: Box; contain: boolean; fx: number; fy: number; zoom: number; src: string }

const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
const STEPS = 24;
let end: (() => void) | null = null;

const allowed = () => !reduceMotion.matches && !document.hidden && !/^\/admin(\/|$)/.test(location.pathname)
  && (window.visualViewport?.scale ?? 1) < 1.01 && typeof Element.prototype.animate === 'function';

export const stopFlight = (): void => { end?.(); };
export const flying = (): boolean => end !== null;

reduceMotion.addEventListener('change', () => { if (reduceMotion.matches) stopFlight(); });
window.addEventListener('beforeprint', stopFlight);
window.addEventListener('pagehide', stopFlight);

/**
 * Where a photo sits on the page and how it is cropped there, or null when it cannot be flown from or to. `pressed`:
 * the reader has just activated it, so what covers it is not asked (that keeps the press a short task).
 */
export function thumbOf(link: HTMLElement, pressed = false): Thumb | null {
  // A design's photos can be turned or cut to a shape (issue #274): the viewer only fades for them.
  if (link.closest('.opening-design')) return null;
  const img = link.querySelector('img');
  if (!img || !img.complete || !img.naturalWidth) return null;
  const a = link.getBoundingClientRect();
  const b = img.getBoundingClientRect();
  // What is seen is the photo inside its frame: a zoomed crop is clipped by the link.
  const left = Math.max(a.left, b.left);
  const top = Math.max(a.top, b.top);
  const w = Math.min(a.right, b.right) - left;
  const h = Math.min(a.bottom, b.bottom) - top;
  if (w < 8 || h < 8) return null;
  const vl = Math.max(left, 0);
  const vt = Math.max(top, 0);
  const vr = Math.min(left + w, document.documentElement.clientWidth);
  const vb = Math.min(top + h, innerHeight);
  // Mostly scrolled away? A photo taller than the window counts as in view when it fills half of the window.
  if (vr - vl < Math.min(w, document.documentElement.clientWidth) / 2 || vb - vt < Math.min(h, innerHeight) / 2) return null;
  const hit = pressed || document.elementFromPoint((vl + vr) / 2, (vt + vb) / 2);
  if (!hit || (hit !== true && !link.contains(hit))) return null; // covered by something else
  const track = link.closest('[data-carousel-track]')?.getBoundingClientRect();
  if (track && (left < track.left - 2 || left + w > track.right + 2)) return null;
  const style = getComputedStyle(img);
  const contain = style.objectFit === 'contain';
  const [fx, fy] = style.objectPosition.split(' ').map((v) => (v.endsWith('%') ? parseFloat(v) / 100 : 0.5));
  return { img, box: { x: left, y: top, w, h }, contain, fx: fx ?? 0.5, fy: fy ?? 0.5, zoom: contain ? 1 : parseFloat(style.scale) || 1, src: img.currentSrc || img.src };
}

function timing(): KeyframeAnimationOptions {
  const tokens = getComputedStyle(document.documentElement);
  const value = tokens.getPropertyValue('--dur-medium').trim(); // the built CSS may write 320ms as .32s
  const duration = (parseFloat(value) || 320) * (value.endsWith('ms') || !value ? 1 : 1000);
  return { duration, easing: tokens.getPropertyValue('--ease-out').trim() || 'ease-out', fill: 'both' };
}

const rectBox = (r: DOMRect): Box => ({ x: r.left, y: r.top, w: r.width, h: r.height });

// The copy is a clipping box (the frame) holding the whole picture. Both are laid out at the large size and only
// transformed; the picture is counter-scaled inside the box so it is cropped exactly as the thumbnail and never
// stretched. Returns the box and the two keyframe lists, from the thumbnail (first) to the large photo (last).
function copyOf(thumb: Thumb, full: Box): { box: HTMLElement; boxFrames: Keyframe[]; imgFrames: Keyframe[]; img: HTMLImageElement } {
  const box = document.createElement('div');
  box.className = 'photo-flight-box';
  box.style.cssText = `left:${full.x}px;top:${full.y}px;width:${full.w}px;height:${full.h}px`;
  const img = document.createElement('img');
  img.alt = '';
  img.decoding = 'sync';
  img.src = thumb.src;
  img.style.cssText = `width:${full.w}px;height:${full.h}px`;
  box.append(img);
  const t = thumb.box;
  const k = (thumb.contain ? Math.min : Math.max)(t.w / full.w, t.h / full.h) * thumb.zoom;
  const small = { w: full.w * k, h: full.h * k };
  const start = { x: t.x + (t.w - small.w) * (thumb.contain ? 0.5 : thumb.fx), y: t.y + (t.h - small.h) * (thumb.contain ? 0.5 : thumb.fy), w: small.w };
  const boxFrames: Keyframe[] = [];
  const imgFrames: Keyframe[] = [];
  for (let i = 0; i <= STEPS; i++) {
    const p = i / STEPS;
    const mix = (from: number, to: number) => from + (to - from) * p;
    const bx = mix(t.x, full.x);
    const by = mix(t.y, full.y);
    const sx = mix(t.w, full.w) / full.w;
    const sy = mix(t.h, full.h) / full.h;
    const s = mix(start.w, full.w) / full.w;
    boxFrames.push({ transform: `translate(${bx - full.x}px, ${by - full.y}px) scale(${sx}, ${sy})` });
    imgFrames.push({ transform: `translate(${(mix(start.x, full.x) - bx) / sx}px, ${(mix(start.y, full.y) - by) / sy}px) scale(${s / sx}, ${s / sy})` });
  }
  return { box, boxFrames, imgFrames, img };
}

// The movement is set up in the next frame, before anything is painted: the press that opens or closes stays a
// short task. Until then `end` cancels it.
function nextFrame(setUp: () => void): void {
  const id = requestAnimationFrame(() => { end = null; setUp(); });
  end = () => { cancelAnimationFrame(id); end = null; };
}

/** Opening: call right after showModal(), with the thumbnail measured before it. */
export function flyIn(dialog: HTMLDialogElement, stageImg: HTMLImageElement, thumb: Thumb | null): void {
  stopFlight();
  if (allowed()) nextFrame(() => arrive(dialog, stageImg, thumb));
}

function arrive(dialog: HTMLDialogElement, stageImg: HTMLImageElement, thumb: Thumb | null): void {
  const options = timing();
  const running: Animation[] = [];
  let layer: HTMLElement | null = null;
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    end = null;
    running.forEach((a) => a.cancel());
    layer?.remove();
    stageImg.classList.remove('is-flying');
    thumb?.img.classList.remove('is-away');
  };
  end = finish;
  try {
    // The viewer is dark at once, as before; only the photo moves. The large one is the same file as the
    // thumbnail, so it is normally there; if it is not, or a clean movement is not possible, it just fades in.
    const full = thumb && stageImg.complete && stageImg.naturalWidth && stageImg.src === thumb.src ? rectBox(stageImg.getBoundingClientRect()) : null;
    if (thumb && full && full.w >= 8 && full.h >= 8) {
      const copy = copyOf(thumb, full);
      layer = document.createElement('div');
      layer.className = 'photo-flight';
      layer.setAttribute('aria-hidden', 'true');
      layer.append(copy.box);
      dialog.querySelector('.viewer-stage')!.after(layer);
      stageImg.classList.add('is-flying');
      thumb.img.classList.add('is-away');
      running.push(copy.box.animate(copy.boxFrames, options), copy.img.animate(copy.imgFrames, options));
    } else running.push(stageImg.animate([{ opacity: 0 }, { opacity: 1 }], options));
    Promise.all(running.map((a) => a.finished)).then(finish, finish);
  } catch {
    finish();
  }
}

/** Closing: call after the dialog has closed and focus is back. `full` is where the large photo was; null only fades the backdrop away. */
export function flyBack(src: string, full: DOMRect | null, link: HTMLElement | null): void {
  stopFlight();
  if (allowed()) nextFrame(() => depart(src, full, link));
}

function depart(src: string, full: DOMRect | null, link: HTMLElement | null): void {
  const options = timing();
  const thumb = full && link ? thumbOf(link) : null;
  const layer = document.createElement('div');
  layer.className = 'photo-flight is-return';
  layer.setAttribute('aria-hidden', 'true');
  const shade = document.createElement('div');
  shade.className = 'photo-flight-shade';
  layer.append(shade);
  const running: Animation[] = [];
  const at = { x: scrollX, y: scrollY };
  let done = false;
  // The page moved under the flight: its target is no longer there.
  const moved = () => { if (Math.abs(scrollX - at.x) > 1 || Math.abs(scrollY - at.y) > 1) finish(); };
  const finish = () => {
    if (done) return;
    done = true;
    end = null;
    running.forEach((a) => a.cancel());
    layer.remove();
    thumb?.img.classList.remove('is-away');
    removeEventListener('scroll', moved, true);
    removeEventListener('resize', finish);
  };
  end = finish;
  try {
    document.body.append(layer);
    running.push(shade.animate([{ opacity: 1 }, { opacity: 0 }], options));
    if (thumb && full && thumb.src === src) {
      const copy = copyOf(thumb, rectBox(full));
      layer.append(copy.box);
      thumb.img.classList.add('is-away');
      running.push(copy.box.animate(copy.boxFrames.reverse(), options), copy.img.animate(copy.imgFrames.reverse(), options));
    }
    addEventListener('scroll', moved, true);
    addEventListener('resize', finish);
    Promise.all(running.map((a) => a.finished)).then(finish, finish);
  } catch {
    finish();
  }
}
