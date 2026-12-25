#!/usr/bin/env node
// Parts and paragraphs moved many times, one move after another, columns and undo included (issue #222): no words and no
// part may be lost, doubled or joined to words they were apart from. No browser and no server:
// `node scripts/test-canvas-moves.mjs` (STORIES=n, default 1200; SEED=n).
import assert from 'node:assert/strict';
import { Cuts, places, putAt, samePlace, takeOut } from '../src/lib/canvas-drag.ts';
import { parasOf } from '../src/lib/canvas-ops.ts';
import { walkStoryBlocks } from '../src/lib/story-blocks.ts';

let seed = Number(process.env.SEED || 11);
const pick = (n) => { seed = (seed * 48271) % 2147483647; return seed % n; };
const paragraphs = (block) => parasOf(block).map((p) => p.cells.map((c) => c.c).join(''));
/** Every paragraph and every other part of the whole story, wherever it is. */
const everything = (blocks) => walkStoryBlocks(blocks).flatMap((b) => (b.type === 'text' ? paragraphs(b) : [b.id])).sort().join('|');

let moves = 0, inColumns = 0;
for (let story = 0; story < Number(process.env.STORIES || 1200); story++) {
  let made = 0, ids = 0;
  const text = () => { const m = made++; return { id: `m${m}`, type: 'text', text: Array.from({ length: 1 + pick(5) }, (_, i) => `m${m}p${i}`).join('\n\n'), ...(pick(8) ? {} : { spacing: 'relaxed' }) }; };
  const kinds = [text, text, text,
    () => ({ id: `photo${made++}`, type: 'image', photoId: 1 }),
    () => ({ id: `heading${made++}`, type: 'heading', level: 2, text: 'H' }),
    () => ({ id: `columns${made++}`, type: 'section', content: [[text()], [text()]] })];
  let blocks = Array.from({ length: 2 + pick(4) }, () => kinds[pick(kinds.length)]());
  let cuts = new Cuts(), last = null;
  const all = everything(blocks), history = [blocks];
  for (let step = 0; step < 40; step++) {
    if (!pick(9)) { blocks = history[pick(history.length)]; last = null; } // undo
    const parts = walkStoryBlocks(blocks);
    let id, unit;
    if (last && pick(3) && parts.some((b) => b.id === last.id)) ({ id, unit } = last);
    else { const b = parts[pick(parts.length)]; id = b.id; unit = b.type === 'text' ? pick(paragraphs(b).length) : -1; }
    const part = parts.find((b) => b.id === id), own = `own${story}_${ids++}`;
    const taken = takeOut(blocks, id, unit, () => own);
    assert.ok(taken, 'a part that is there can be taken');
    const open = places(taken.base).filter((p) => !p.box || part.type !== 'section');
    const here = open.findIndex((p) => samePlace(p, taken.from));
    const place = open[pick(3) ? Math.max(0, Math.min(open.length - 1, here + (pick(2) ? 1 : -1))) : pick(open.length)];
    if (samePlace(place, taken.from)) continue;
    const now = new Cuts(cuts);
    if (taken.block.id !== id) now.took(own, id);
    const put = putAt(taken.base, taken.block, place, () => `cut${story}_${ids++}`, taken.from, now);
    assert.ok(put, 'a place that is there can be used');
    const why = () => JSON.stringify({ story, step, before: blocks, id, unit, place, after: put.blocks });
    moves++;
    if (place.box) inColumns++;
    assert.equal(everything(put.blocks), all, `words or parts lost or doubled: ${why()}`);
    const after = walkStoryBlocks(put.blocks);
    assert.equal(new Set(after.map((b) => b.id)).size, after.length, `an id twice: ${why()}`);
    const landed = after.find((b) => b.id === put.id);
    assert.ok(landed, `the moved part is where it is said to be: ${why()}`);
    if (put.unit >= 0) assert.equal(paragraphs(landed)[put.unit], paragraphs(taken.block)[0], `the moved paragraph too: ${why()}`);
    for (const b of after) if (b.type === 'text') assert.equal(new Set(paragraphs(b).map((p) => p.split('p')[0])).size, 1, `joined what was apart: ${why()}`);
    ({ blocks } = put);
    cuts = now;
    history.push(blocks);
    last = { id: put.id, unit: put.unit };
  }
}
assert.ok(inColumns > moves / 20, 'columns were tried');
console.log(`${moves} moves, ${inColumns} into or within a column: nothing lost, doubled or wrongly joined.`);
