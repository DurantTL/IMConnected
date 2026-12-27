// The story map's layout (issue #283): every US state as one tile in its true place among its neighbors, never an outline
// or a border. Pure and import-free. Tile positions are ours; no map service or map data is used.
/** [column, row], from the northwest. Alaska and Hawaii sit in their usual corners. */
export const STATE_TILES: Readonly<Record<string, readonly [number, number]>> = {
  AK: [0, 0], ME: [11, 0],
  VT: [10, 1], NH: [11, 1],
  WA: [0, 2], ID: [1, 2], MT: [2, 2], ND: [3, 2], MN: [4, 2], WI: [5, 2], MI: [7, 2], NY: [9, 2], MA: [10, 2], RI: [11, 2],
  OR: [0, 3], NV: [1, 3], WY: [2, 3], SD: [3, 3], IA: [4, 3], IL: [5, 3], IN: [6, 3], OH: [7, 3], PA: [8, 3], NJ: [9, 3], CT: [10, 3],
  CA: [0, 4], UT: [1, 4], CO: [2, 4], NE: [3, 4], MO: [4, 4], KY: [5, 4], WV: [6, 4], VA: [7, 4], MD: [8, 4], DE: [9, 4],
  AZ: [1, 5], NM: [2, 5], KS: [3, 5], AR: [4, 5], TN: [5, 5], NC: [6, 5], SC: [7, 5], DC: [8, 5],
  OK: [3, 6], LA: [4, 6], MS: [5, 6], AL: [6, 6], GA: [7, 6],
  HI: [0, 7], TX: [3, 7], FL: [8, 7],
};

export interface TileMap {
  /** One entry for each column and row: true when it is drawn full size (a state with stories sits there, or the map is wide). */
  columns: boolean[]; rows: boolean[];
  /** Where each state with stories goes, counted from 1. */
  at: Map<string, readonly [number, number]>;
  /** The neighbors around them, drawn small and pale so the place reads as a map. */
  around: { code: string; column: number; row: number }[];
}

/** The part of the country these states are in, with one tile of neighbors on every side. */
export function tileMap(codes: readonly string[]): TileMap | null {
  const known = codes.filter((c) => Object.hasOwn(STATE_TILES, c));
  if (!known.length) return null;
  const spots = known.map((c) => STATE_TILES[c]);
  const xs = spots.map((s) => s[0]), ys = spots.map((s) => s[1]), all = Object.values(STATE_TILES);
  let left = Math.min(...xs) - 1, right = Math.max(...xs) + 1, top = Math.min(...ys) - 1, bottom = Math.max(...ys) + 1;
  // A side with no neighbor in reach is left off, so the map has no empty edge.
  const any = (test: (x: number, y: number) => boolean) => all.some(([x, y]) => x >= left && x <= right && y >= top && y <= bottom && test(x, y));
  if (!any((x) => x === left)) left++;
  if (!any((x) => x === right)) right--;
  if (!any((_x, y) => y === top)) top++;
  if (!any((_x, y) => y === bottom)) bottom--;
  const chosen = new Set(known);
  // Over more than a few columns every tile is the same size, or the country would look pulled out of shape.
  const even = right - left > 5;
  return {
    columns: Array.from({ length: right - left + 1 }, (_, i) => even || spots.some((s) => s[0] === left + i)),
    rows: Array.from({ length: bottom - top + 1 }, (_, i) => even || spots.some((s) => s[1] === top + i)),
    at: new Map(known.map((c) => [c, [STATE_TILES[c][0] - left + 1, STATE_TILES[c][1] - top + 1] as const])),
    around: Object.entries(STATE_TILES).filter(([c, [x, y]]) => !chosen.has(c) && x >= left && x <= right && y >= top && y <= bottom)
      .map(([code, [x, y]]) => ({ code, column: x - left + 1, row: y - top + 1 })),
  };
}

/** One of four steps of one color, by count. The count is always written too. */
export const countLevel = (count: number, most: number): 1 | 2 | 3 | 4 => Math.max(1, Math.min(4, Math.ceil((count / Math.max(1, most)) * 4))) as 1 | 2 | 3 | 4;
