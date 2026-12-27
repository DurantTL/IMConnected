// Shared by the parts groups: a site with every interactive part saved through the editor's own form.
import path from 'node:path';
import { check, get, post, seed, sessions, db, sha, start, closeData, scratch, ROOT, PORT } from '../motion-parts-fixture.mjs';
import { defaultBlocks } from '../../src/lib/homepage-layout.ts';

export const shas = () => db.prepare("SELECT sha256 FROM story_photos ORDER BY story_id LIMIT 8").all().map((r) => r.sha256);
export const version = async () => /name="version" value="(\d+)"/.exec((await get('/admin/homepage', 'admin')).text)[1];
export const partFields = () => {
  const [a, b, c] = shas();
  return {
    slider: { heading: 'Stories to swipe' },
    flipbook: { heading: 'Turn the pages' },
    map: { heading: 'Stories near you', mapBy: 'state' },
    compare: { heading: 'See the change', 'sha.0': a, 'alt.0': 'A made-up view before the work.', 'sha.1': b, 'alt.1': 'A made-up view after the work.' },
    timeline: { heading: 'Our story', 'when.0': '1901', 'title.0': 'A made-up first issue', 'words.0': 'Eight sample pages.\nMailed to readers who never existed.', 'when.1': '1948', 'title.1': 'Sample photographs arrive', 'words.1': '', 'when.2': '2026', 'title.2': 'One sample newsroom', 'words.2': 'Everyone writes in one place.' },
    poll: { heading: 'Have your say', question: 'Which sample topic should we cover next?', choices: 'Community gardens\nMusic in worship\nYouth service projects', closes: '' },
    quiz: { heading: 'Bible quiz', 'qq.0': 'Who built the ark?', 'qa.0': 'Moses\nNoah\nDavid', 'qr.0': '2', 'qn.0': 'Read Genesis 6.', 'qq.1': 'How many apostles did Jesus choose?', 'qa.1': '7\n10\n12', 'qr.1': '3', 'qn.1': 'Read Luke 6:13.' },
  };
};
export const KEYS = { slider: 'part-slider', flipbook: 'part-flip', map: 'part-map', compare: 'part-compare', timeline: 'part-time', poll: 'part-poll', quiz: 'part-quiz', photo: 'part-gallery' };

/** The layout form: the default blocks with the given parts before the call to action. */
export async function layoutForm(parts, who = 'admin', extra = {}) {
  const blocks = defaultBlocks(), at = blocks.findIndex((b) => b.key === 'cta');
  blocks.splice(at, 0, ...parts.map(([type, fields]) => ({ key: KEYS[type] ?? `part-${type}`, visible: true, part: { type }, fields })));
  const out = { version: await version(), page_user: String(sessions[who].id), design: 'classic', action: 'save' };
  blocks.forEach((b, i) => {
    out[`key.${i}`] = b.key;
    if (b.visible) out[`visible.${i}`] = 'on';
    if (b.section) out[`section.${i}`] = b.section;
    if (b.part) { out[`p.${i}.type`] = b.part.type; for (const [k, v] of Object.entries(b.fields)) out[`p.${i}.${k}`] = v; }
  });
  return { ...out, ...extra };
}
export const all = () => Object.entries(partFields());
export const saveParts = async (parts = all(), extra = {}) => post('/admin/homepage', await layoutForm(parts, 'admin', extra), 'admin');

/** Synthetic church pages in two states, so the map has places. */
export function churches() {
  const now = Date.now(), add = (slug, name, state) => Number(db.prepare("INSERT INTO churches(slug,name,type,city,state,visible,created_at,updated_at) VALUES(?,?,'church','Sample Town',?,1,?,?)").run(slug, name, state, now, now).lastInsertRowid);
  const iowa = add('sample-iowa-church', 'Synthetic Church', 'IA'), missouri = add('sample-missouri-church', 'Sample River Church', 'MO');
  db.prepare("UPDATE stories SET church_id=?, rev=rev+1 WHERE id % 3 <> 0").run(iowa);
  db.prepare("UPDATE stories SET church_id=?, church='Sample River Church', rev=rev+1 WHERE id % 3 = 0").run(missouri);
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
}

/** Each group has its own throwaway data folder. */
export let DIR;
export async function site(browser, name) {
  DIR = path.join(scratch, `data-${name}`);
  closeData();
  const server = start(ROOT, PORT, DIR, 'new');
  const context = await browser.newContext();
  const page = await context.newPage();
  await seed(page, DIR);
  churches();
  await context.close();
  await server.ready;
  return server;
}
export { check, sha };
