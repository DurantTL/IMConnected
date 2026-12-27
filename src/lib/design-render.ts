// A design drawn as markup (issue #273). Pure and escaping: the server's preview, the editor and (later, #274) readers all
// come through here. Every style is made from the validated numbers and names of design-data.ts, every word is escaped, and
// a photo's address comes from the caller, never from the design. Text sizes are in cqw, places in percent.
import { DEVICES, FONTS, INK, SHAPES, SIZES, WHITE, type Design, type Layer, type MaskKey, type PhoneLayer, type PhotoLayer, type SizeKey, type TextLayer } from './design-data.ts';
import { placed, weightOf } from './design-layout.ts';

export interface ScreenLook { px: number; py: number; /** Height over width. */ h: number }
export interface DesignContext {
  /** The address of one of the draft's photos by its media_key, or null when it is not there. */
  photo: (key: string) => string | null;
  /** `look`: how the photo lies on a phone screen (social posts, issue #277); without it 4:3 from the middle, as designs have it. */
  story: { title: string; summary: string; key: string; look?: ScreenLook };
  /** Unique on the page; used for the ids of the cut-out shapes. */
  id: string;
  /** Layers can be focused and chosen (the editor). */
  editable?: boolean;
  /** Photos wait until they are near the screen (lists of thumbnails). */
  lazy?: boolean;
}

const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const n = (v: number): string => String(Math.round((Number.isFinite(v) ? v : 0) * 100) / 100);

export const shapeSvg = (d: string, color: string): string => `<svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true" focusable="false"><path d="${d}" fill="${color}" fill-rule="evenodd"/></svg>`;

const zoomed = (px: number, py: number, z: number): string => `object-position:${n(px)}% ${n(py)}%;transform:scale(${n(z)});transform-origin:${n(px)}% ${n(py)}%`;
const img = (src: string, style: string, ctx: DesignContext): string => `<img${ctx.lazy ? ' loading="lazy"' : ''} decoding="async" src="${esc(src)}" alt="" draggable="false" style="${style}">`;
const missing = (key: string): string => `<span class="ds-nophoto">${key ? 'This photo is not there any more' : 'No photo yet'}</span>`;

/** The cut-out shapes a photo can have, as SVG clip paths measured on the box itself. */
const clip = (mask: Exclude<MaskKey, 'rect'>, id: string): string =>
  `<svg width="0" height="0" aria-hidden="true" focusable="false" class="ds-defs"><clipPath id="${id}" clipPathUnits="objectBoundingBox"><path transform="scale(.01)" d="${SHAPES[mask].d}"/></clipPath></svg>`;

function photoBody(layer: PhotoLayer, ctx: DesignContext, size: SizeKey): string {
  const src = layer.key ? ctx.photo(layer.key) : null;
  const id = `${ctx.id}-${size}-m${layer.id}`;
  const cut = layer.mask === 'rect' ? '' : `clip-path:url(#${id});`;
  // A cut-out hides its shadow anyway, and Firefox would measure the cut-out on the box with the shadow.
  const frame = layer.border ? `padding:${n(layer.border)}cqw;background:${WHITE};${layer.mask === 'rect' ? 'box-shadow:0 .5cqw 1.6cqw rgb(0 0 0 / .28);' : ''}` : '';
  return `${layer.mask === 'rect' ? '' : clip(layer.mask, id)}<div class="ds-frame" style="aspect-ratio:1/${n(layer.h)};${frame}${cut}"><div class="ds-crop">${src ? img(src, zoomed(layer.px, layer.py, layer.z), ctx) : missing(layer.key)}</div></div>`;
}

function phoneBody(layer: PhoneLayer, ctx: DesignContext, w: number): string {
  const device = DEVICES[layer.device];
  const src = ctx.story.key ? ctx.photo(ctx.story.key) : null;
  const look = ctx.story.look;
  return `<div class="ds-device" style="aspect-ratio:1/${n(device.ratio)};background:${layer.color};border-radius:${n(w * 0.13)}cqw;padding:${n(w * 0.035)}cqw"><div class="ds-screen" style="background:${WHITE};color:${INK};border-radius:${n(w * 0.1)}cqw"><div class="ds-scroll" style="transform:translateY(-${n(layer.scroll * 0.6)}%)">`
    + `${src ? img(src, look ? `width:100%;aspect-ratio:1/${n(look.h)};object-fit:cover;object-position:${n(look.px)}% ${n(look.py)}%` : 'width:100%;aspect-ratio:4/3;object-fit:cover', ctx) : ''}<div style="padding:${n(w * 0.06)}cqw">`
    + `<div style="font-family:'ds-fraunces',serif;font-weight:700;font-size:${n(w * 0.085)}cqw;line-height:1.1;overflow-wrap:break-word">${esc(ctx.story.title || 'Untitled story')}</div>`
    + `<div style="font-family:'ds-sourcesans',sans-serif;font-size:${n(w * 0.05)}cqw;line-height:1.35;margin-top:${n(w * 0.04)}cqw;overflow-wrap:break-word">${esc(ctx.story.summary)}</div>`
    + `${'<i class="ds-line"></i>'.repeat(9)}</div></div></div></div>`;
}

export function textStyle(layer: TextLayer): string {
  const font = FONTS[layer.font];
  return `font-family:'ds-${layer.font}',${font.fallback};font-size:${n(layer.s)}cqw;color:${layer.color};text-align:${layer.align};line-height:${n(layer.lh)};letter-spacing:${n(layer.ls)}em;text-transform:${layer.upper ? 'uppercase' : 'none'};font-weight:${weightOf(layer.font, layer.s)}`;
}

export const layerStyle = (layer: Layer): string =>
  `left:${n(layer.x)}%;top:${n(layer.y)}%;width:${n(layer.w)}%;transform:rotate(${n(layer.r)}deg);opacity:${n(layer.op)};mix-blend-mode:${layer.blend}`;

/** What a screen reader or the list of layers calls a layer. */
export function layerName(layer: Layer): string {
  if (layer.type === 'text') return `Words: ${layer.text.replace(/\s+/g, ' ').trim().slice(0, 40) || 'empty'}`;
  if (layer.type === 'photo') return 'Photo';
  if (layer.type === 'phone') return `${DEVICES[layer.device].label} screen`;
  return SHAPES[layer.shape].label;
}

export function layerHtml(source: Layer, size: SizeKey, ctx: DesignContext): string {
  const layer = placed(source, size);
  let body: string;
  if (layer.type === 'text') body = `<div class="ds-words" style="${textStyle(layer)}">${esc(layer.text)}</div>`;
  else if (layer.type === 'shape') body = `<div class="ds-shape" style="aspect-ratio:1/${n(layer.h)}">${shapeSvg(SHAPES[layer.shape].d, layer.color)}</div>`;
  else if (layer.type === 'photo') body = photoBody(layer, ctx, size);
  else body = phoneBody(layer, ctx, layer.w);
  const control = ctx.editable ? ` tabindex="0" role="button" aria-label="${esc(layer.type === 'text' && layer.text.trim() ? `Words: ${layer.text.replace(/\s+/g, ' ').trim()}` : layerName(layer))}"` : '';
  return `<div class="ds-layer" data-layer="${layer.id}"${control} style="${layerStyle(layer)}">${body}</div>`;
}

export function backgroundHtml(design: Design, ctx: DesignContext): string {
  const bg = design.bg;
  // A story with no photo yet just has the page's color: a placeholder would lie across the words.
  if (!bg.photo || !bg.key) return '';
  const src = ctx.photo(bg.key);
  return `<div class="ds-bg">${src ? img(src, zoomed(bg.px, bg.py, bg.z), ctx) : missing(bg.key)}<div class="ds-dim" style="background:${bg.dimColor};opacity:${n(bg.dim)}"></div></div>`;
}

/** The whole canvas. `attrs` is added as is and must be the caller's own fixed text. */
export function renderDesign(design: Design, size: SizeKey, ctx: DesignContext, attrs = ''): string {
  return `<div class="ds-canvas" data-size="${size}" style="aspect-ratio:${SIZES[size].w}/${SIZES[size].h};background:${design.bg.color}"${attrs ? ' ' + attrs : ''}>${backgroundHtml(design, ctx)}${design.layers.map((l) => layerHtml(l, size, ctx)).join('')}</div>`;
}

/** A description of the design in words, for people who can't see the preview. */
export const designWords = (design: Design): string => design.layers.flatMap((l) => (l.type === 'text' && l.text.trim() ? [l.text.replace(/\s+/g, ' ').trim()] : [])).join('. ');
