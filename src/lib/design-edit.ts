// The changes a person can make to a design (issue #273): the same code for the editor in the browser and for the plain
// form that works without JavaScript. Pure. Whatever comes out still goes through checkDesign() before it is saved.
import { ALIGNS, BLENDS, DESIGN_LIMITS, DEVICES, FONTS, MASKS, RANGES, SHAPES, WHITE, clamp, cleanWords, type Design, type Layer, type RangeKey, type ShapeKey, type SizeKey } from './design-data.ts';
import { isPlaceKey, placed, setPlace } from './design-layout.ts';
import { textOn } from './design-color.ts';
import { YOUR_WORDS } from './design-ideas.ts';

export type FieldKind = 'number' | 'color' | 'choice' | 'check' | 'words';
export interface Field { key: string; label: string; kind: FieldKind; range?: RangeKey; step?: number; choices?: [string, string][] }

const choices = <T extends { label: string }>(list: Record<string, T>): [string, string][] => Object.entries(list).map(([k, v]) => [k, v.label]);
const num = (key: string, label: string, range: RangeKey, step = 0.1): Field => ({ key, label, kind: 'number', range, step });

export const BG_FIELDS: Field[] = [
  { key: 'photo', label: 'Photo fills the page', kind: 'check' }, num('z', 'Photo size', 'z', 0.05), num('px', 'Move across', 'px', 1), num('py', 'Move up and down', 'py', 1),
  num('dim', 'Shade over the photo', 'dim', 0.05), { key: 'dimColor', label: 'Shade color', kind: 'color' }, { key: 'color', label: 'Page color', kind: 'color' },
];
/** What is said where a photo is asked for and the story has none. */
export const PHOTO_LEFT = 'Design saved, without a photo that is not in the story any more. Choose another picture for its place, or delete it.';
export const NO_PHOTOS = 'This story has no photos yet. Add one to the story first.';
export const FULL = `A design can have ${DESIGN_LIMITS.layers} layers at most. Delete one first.`;

/** The Picture menu: the draft's own photos, and what is named now when it is not one of them. */
const pictures = (key: string, photos: [string, string][]): Field => ({ key: 'key', label: 'Picture', kind: 'choice', choices: photos.some(([k]) => k === key) ? photos : [[key, key ? 'A photo that is gone' : 'No photo'], ...photos] });
/** The background's fields with its Picture menu. */
export const bgFields = (design: Design, photos: [string, string][]): Field[] => [BG_FIELDS[0], pictures(design.bg.key, photos), ...BG_FIELDS.slice(1)];

/** "Photo fills the page" was just ticked: with no photo named, or one that is gone, it is the story's first. */
export function fillBackground(design: Design, photos: [string, string][]): void {
  if (design.bg.photo && photos.length && !photos.some(([k]) => k === design.bg.key)) design.bg.key = photos[0][0];
}

/** Turns the keys of replaced photos into the ones they have now, so the menus name the photo that is shown. */
export function currentKeys(design: Design, aliases: Record<string, string>): Design {
  const now = (key: string) => (key && Object.hasOwn(aliases, key) ? aliases[key] : key);
  design.bg.key = now(design.bg.key);
  for (const layer of design.layers) if (layer.type === 'photo') layer.key = now(layer.key);
  return design;
}

/** Takes these photos out; their places stay, empty. */
export function withoutKeys(design: Design, keys: string[]): Design {
  if (keys.includes(design.bg.key)) design.bg.key = '';
  for (const layer of design.layers) if (layer.type === 'photo' && keys.includes(layer.key)) layer.key = '';
  return design;
}

/** The fields of one kind of layer, with the prototype's words. `photos` are the draft's own, as [media_key, label]. */
export function layerFields(layer: Layer, photos: [string, string][]): Field[] {
  const own: Field[] = layer.type === 'text' ? [
    { key: 'text', label: 'Text', kind: 'words' },
    { key: 'font', label: 'Font', kind: 'choice', choices: choices(FONTS) },
    num('s', 'Size', 's'), { key: 'color', label: 'Color', kind: 'color' },
    { key: 'align', label: 'Line up', kind: 'choice', choices: Object.entries(ALIGNS) },
    num('lh', 'Line spacing', 'lh', 0.05), num('ls', 'Letter spacing', 'ls', 0.01), { key: 'upper', label: 'All capitals', kind: 'check' },
  ] : layer.type === 'phone' ? [
    { key: 'device', label: 'Device', kind: 'choice', choices: choices(DEVICES) },
    num('scroll', 'Scroll down', 'scroll', 1), { key: 'color', label: 'Frame color', kind: 'color' },
  ] : layer.type === 'photo' ? [
    pictures(layer.key, photos),
    num('z', 'Zoom inside', 'z', 0.05), num('px', 'Move across', 'px', 1), num('py', 'Move up and down', 'py', 1), num('h', 'Height', 'h', 0.01),
    { key: 'mask', label: 'Cut-out shape', kind: 'choice', choices: MASKS.map((m) => [m, m === 'rect' ? 'Rectangle' : SHAPES[m].label]) },
    num('border', 'White border', 'border', 0.1),
  ] : [{ key: 'color', label: 'Color', kind: 'color' }, num('h', 'Height', 'h', 0.01)];
  return [...own, num('x', 'Across', 'x'), num('y', 'Down', 'y'), num('w', 'Width', 'w'), num('r', 'Turn', 'r', 1), num('op', 'Strength', 'op', 0.05), { key: 'blend', label: 'Blend', kind: 'choice', choices: Object.entries(BLENDS) }];
}

/** What a field shows: the layer as it lies in this size. A place worked out from another size is rounded like a typed one. */
export function fieldValue(design: Design, size: SizeKey, target: number | 'bg', key: string): string {
  const from = target === 'bg' ? design.bg : design.layers.find((l) => l.id === target);
  if (!from) return '';
  const value = (target === 'bg' ? from : placed(from as Layer, size)) as unknown as Record<string, unknown>;
  const v = value[key];
  if (typeof v === 'number') return String(Object.hasOwn(RANGES, key) ? clamp(key as RangeKey, v) : v);
  return typeof v === 'boolean' ? (v ? '1' : '0') : String(v ?? '');
}

/**
 * Puts one field's new value in. A value that is what the field shows already changes nothing (so saving the plain form
 * does not give every size its own places). Returns whether anything changed; a value that can't be is left alone.
 */
export function setField(design: Design, size: SizeKey, target: number | 'bg', field: Field, raw: string): boolean {
  const layer = target === 'bg' ? null : design.layers.find((l) => l.id === target);
  if (target !== 'bg' && !layer) return false;
  let value: unknown = raw;
  if (field.kind === 'number') {
    const n = Number(raw);
    if (raw.trim() === '' || !Number.isFinite(n)) return false;
    value = clamp(field.range!, n);
  } else if (field.kind === 'check') value = raw === '1';
  else if (field.kind === 'words') value = cleanWords(raw).slice(0, DESIGN_LIMITS.text);
  else if (field.kind === 'color') { if (!/^#[0-9a-f]{6}$/i.test(raw)) return false; value = raw.toLowerCase(); }
  else if (!field.choices?.some(([k]) => k === raw)) return false;
  const shown = fieldValue(design, size, target, field.key);
  const next = typeof value === 'boolean' ? (value ? '1' : '0') : String(value);
  const same = field.kind === 'words' ? cleanWords(shown) === next : field.kind === 'number' ? Number(shown) === Number(next) : shown === next;
  if (same) return false;
  if (layer && isPlaceKey(field.key)) setPlace(layer, size, { [field.key]: value as number });
  else (layer ?? design.bg as unknown as Record<string, unknown>)[field.key as never] = value as never;
  return true;
}

export const nextId = (design: Design): number => Math.max(0, ...design.layers.map((l) => l.id)) + 1;
export const roomFor = (design: Design): boolean => design.layers.length < DESIGN_LIMITS.layers;

/** A new layer: words, the story's photo, a phone screen or a shape. Returns it, or null when the design is full. */
export function addLayer(design: Design, what: string, photo: string, accent = '#f2c9b8'): Layer | null {
  if (!roomFor(design)) return null;
  const base = { id: nextId(design), r: 0, op: 1, blend: 'normal' as const };
  let layer: Layer;
  if (what === 'text') layer = { ...base, type: 'text', text: YOUR_WORDS, role: 'other', font: 'archivo', s: 5, color: design.bg.photo ? WHITE : textOn(design.bg.color), align: 'left', lh: 1.05, ls: 0, upper: false, x: 30, y: 40, w: 40 };
  else if (what === 'photo') layer = { ...base, type: 'photo', key: photo, h: 0.75, z: 1, px: 50, py: 50, mask: 'rect', border: 0, x: 32, y: 25, w: 36 };
  else if (what === 'phone') layer = { ...base, type: 'phone', device: 'phone', color: '#101a21', scroll: 0, x: 39, y: 12, w: 22 };
  else if (Object.hasOwn(SHAPES, what)) layer = { ...base, type: 'shape', shape: what as ShapeKey, color: accent, h: what === 'wave' ? 0.25 : 1, x: 40, y: 32, w: 20 };
  else return null;
  design.layers.push(layer);
  return layer;
}

export function removeLayer(design: Design, id: number): boolean {
  const at = design.layers.findIndex((l) => l.id === id);
  if (at >= 0) design.layers.splice(at, 1);
  return at >= 0;
}

/** Forward (+1) is drawn later, on top. */
export function moveLayer(design: Design, id: number, by: 1 | -1): boolean {
  const at = design.layers.findIndex((l) => l.id === id);
  const to = at + by;
  if (at < 0 || to < 0 || to >= design.layers.length) return false;
  [design.layers[at], design.layers[to]] = [design.layers[to], design.layers[at]];
  return true;
}

export function copyLayer(design: Design, id: number): Layer | null {
  const from = design.layers.find((l) => l.id === id);
  if (!from || !roomFor(design)) return null;
  const copy = structuredClone(from);
  copy.id = nextId(design);
  copy.x = clamp('x', copy.x + 4);
  copy.y = clamp('y', copy.y + 4);
  for (const spot of Object.values(copy.at ?? {})) { spot.x = clamp('x', spot.x + 4); spot.y = clamp('y', spot.y + 4); }
  design.layers.splice(design.layers.indexOf(from) + 1, 0, copy);
  return copy;
}
