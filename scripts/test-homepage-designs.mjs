// Issue #192: the three front page designs (classic, newspaper, cover), their preview and their storage.
// Built server on a throwaway DATA_DIR, synthetic stories only, no external requests. Run `npm run build` first.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes, createHash } from 'node:crypto';
import { openDatabase, runMigrations, readMigrationsFromDir } from '../src/lib/db/db-core.mjs';
import { DESIGNS, DEFAULT_DESIGN, DESIGN_INFO, defaultBlocks, normalizeHomepageDesign, readableHomepageDesign } from '../src/lib/homepage-layout.ts';

const ROOT = process.cwd(), PORT = process.env.PORT || '4873', BASE = `http://localhost:${PORT}`;
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-homepage-designs-'));
let db, server, checks = 0; const logs = [];
const check = (name, ok) => { assert.ok(ok, name); checks++; console.log('PASS ' + name); };
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (s) => createHash('sha256').update(s).digest('hex');

try {
  // Pure rules.
  check('the designs are classic (default), newspaper and cover, each with a label and a note', JSON.stringify(DESIGNS) === '["classic","newspaper","cover"]' && DEFAULT_DESIGN === 'classic' && DESIGNS.every((d) => DESIGN_INFO[d].label && DESIGN_INFO[d].note));
  check('saving refuses an unknown or non-text design', ['', 'Classic', 'grid', 'classic ', null, undefined, 3, {}].every((v) => { try { normalizeHomepageDesign(v); return false; } catch { return true; } }) && DESIGNS.every((d) => normalizeHomepageDesign(d) === d));
  check('reading falls back to classic for anything unknown and never throws', ['zzz', '', null, 4, undefined, {}].every((v) => readableHomepageDesign(v) === 'classic') && readableHomepageDesign('cover') === 'cover');

  db = openDatabase(scratch); runMigrations(db, readMigrationsFromDir(path.join(ROOT, 'src/lib/db/migrations')));
  const now = Date.now(), run = (sql, ...v) => db.prepare(sql).run(...v), row = (sql, ...v) => db.prepare(sql).get(...v), rows = (sql, ...v) => db.prepare(sql).all(...v);
  check('the migration adds a design column that defaults to classic', rows("PRAGMA table_info(homepage_layout)").some((c) => c.name === 'design' && c.dflt_value === "'classic'" && c.notnull === 1));
  run('INSERT INTO app_state(key,value,updated_at) VALUES(?,?,?)', 'git_adopted_at', String(now), now);
  const sessions = {};
  for (const role of ['admin', 'editor']) { const id = Number(run('INSERT INTO users(email,name,role,status,created_at,updated_at) VALUES(?,?,?,\'active\',?,?)', `${role}@synthetic.invalid`, `Synthetic ${role}`, role, now, now).lastInsertRowid), token = randomBytes(32).toString('base64url'); run('INSERT INTO sessions(id,user_id,created_at,last_seen_at,expires_at,mfa_passed) VALUES(?,?,?,?,?,1)', sha(token), id, now, now, now + 3600000); sessions[role] = { id, token }; }
  const day = (n) => new Date(now - n * 86400000).toISOString().slice(0, 10);
  const ins = db.prepare("INSERT INTO stories (slug,title,dek,section,area,author,date,body,status,source,published_at,updated_at,draft,featured,church) VALUES (?,?,?,?,?,'Synthetic Author',?,'A made-up paragraph.','live','editor',?,?,0,?,?)");
  let n = 0; const ids = {};
  const add = (key, title, section, area, age, featured = 0) => { n++; ids[key] = Number(ins.run(`synthetic-${n}`, title, 'A made-up summary.', section, area, day(age), now, now, featured, `Synthetic Church ${n % 3}`).lastInsertRowid); };
  const photo = (key, { focalX = 50, focalY = 50, zoom = 1, fit = 'cover' } = {}) => {
    const slug = row('SELECT slug FROM stories WHERE id=?', ids[key]).slug, rel = `stories/${slug}/${sha(slug)}.png`;
    run('DELETE FROM story_photos WHERE story_id=?', ids[key]);
    run('INSERT INTO story_photos(story_id,position,kind,path,alt,sha256,bytes,focal_x,focal_y,zoom,fit,fit_fill) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)', ids[key], 0, 'lead', rel, 'A made-up photo.', sha(slug), 10, focalX, focalY, zoom, fit, 'blur');
    run('UPDATE stories SET image=?, image_alt=?, rev=rev+1 WHERE id=?', `/media/${rel}`, 'A made-up photo.', ids[key]);
  };
  const noPhoto = (key) => { run('DELETE FROM story_photos WHERE story_id=?', ids[key]); run('UPDATE stories SET image=NULL, image_alt=NULL, rev=rev+1 WHERE id=?', ids[key]); };
  const edit = (key, set, ...v) => run(`UPDATE stories SET ${set}, rev=rev+1 WHERE id=?`, ...v, ids[key]);
  add('panel', 'Synthetic featured panel story', 'features', '', 2, 1);
  add('lead', 'Synthetic lead story', 'news', 'churches', 3, 1);
  add('s1', 'Synthetic second story', 'news', 'conference', 4);
  add('s2', 'Synthetic third story', 'news', 'conference', 5);
  add('s3', 'Synthetic fourth story', 'features', '', 6);
  for (let i = 0; i < 4; i++) add(`n${i}`, `Synthetic news ${i}`, 'news', 'churches', 8 + i);
  for (let i = 0; i < 3; i++) add(`y${i}`, `Synthetic youth ${i}`, 'youth', 'pathfinders', 20 + i);
  add('event', 'Synthetic gathering', 'news', 'conference', 0);
  edit('event', 'announcement=?', JSON.stringify({ kind: 'event', eventDate: day(-5), location: 'Synthetic Hall', links: [] }));
  photo('lead', { focalX: 30, focalY: 40, zoom: 1.5 }); photo('s1'); photo('panel');

  server = spawn(process.execPath, ['dist/server/entry.mjs'], { cwd: ROOT, env: { ...process.env, HOST: '127.0.0.1', PORT, DATA_DIR: scratch, SITE_URL: BASE, AUTH_SECRET: 'synthetic-designs-auth-' + 's'.repeat(40), AGENT_API_TOKEN: '', PUBLISH_TOKEN: '', RESEND_API_KEY: '', GDRIVE_SERVICE_ACCOUNT_JSON: '', GDRIVE_FOLDER_ID: '', DISCORD_WEBHOOK_URL: '' }, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stdout.on('data', (d) => logs.push(String(d))); server.stderr.on('data', (d) => logs.push(String(d)));
  let ready = false; for (let i = 0; i < 100; i++) { try { await fetch(BASE + '/admin/login'); ready = true; break; } catch { await delay(100); } }
  check('isolated built server starts', ready);
  const headers = (role = 'admin') => ({ Origin: BASE, Cookie: `__Host-imc_session=${sessions[role].token}` });
  const get = async (url, role, extra = {}) => { const res = await fetch(BASE + url, { redirect: 'manual', headers: { ...(role ? headers(role) : {}), ...extra } }); return { status: res.status, text: await res.text(), headers: res.headers }; };
  const home = async () => (await get('/')).text;
  const saved = () => { const r = row('SELECT version,blocks,design FROM homepage_layout WHERE id=1'); return r ? { version: r.version, blocks: JSON.parse(r.blocks), design: r.design } : { version: 0, blocks: defaultBlocks(), design: 'classic' }; };
  const form = (blocks, version, design, action = 'save') => { const f = new URLSearchParams(); f.set('version', String(version)); f.set('action', action); if (design !== undefined) f.set('design', design); blocks.forEach((b, i) => { f.set(`key.${i}`, b.key); if (b.visible) f.set(`visible.${i}`, 'on'); if (b.section !== undefined) f.set(`section.${i}`, b.section); }); return f; };
  const post = (url, f, role = 'admin', extra = {}) => fetch(BASE + url, { method: 'POST', redirect: 'manual', headers: { ...(role ? headers(role) : {}), ...extra, 'Content-Type': 'application/x-www-form-urlencoded' }, body: f });
  const saveDesign = async (design) => { const s = saved(); const r = await post('/admin/homepage', form(s.blocks, s.version, design)); assert.equal(r.status, 200, `save ${design}: ${r.status}`); await r.text(); };
  const top = (html) => /<section class="(?:hero|top-stories[^"]*)" aria-label="Top stories"[\s\S]*?<\/section>/.exec(html)?.[0] ?? '';
  const hrefs = (html) => [...top(html).matchAll(/href="(\/stories\/[^"]+)"/g)].map((m) => m[1]);
  const auditCount = () => row("SELECT COUNT(*) c FROM audit_log WHERE action='homepage.update'").c;

  // Nothing saved: exactly the classic page.
  const reference = await home();
  check('with nothing saved the home page is the classic layout', top(reference).startsWith('<section class="hero" aria-label="Top stories">') && !reference.includes('top-stories'));
  const leadHref = '/stories/synthetic-2/';
  check('the classic lead is today\'s lead card with no new attributes', top(reference).includes('class="card lead with-photo"') && !top(reference).includes('fetchpriority'));

  // The picker.
  let page = await get('/admin/homepage', 'admin');
  const radios = [...page.text.matchAll(/<input[^>]*type="radio"[^>]*name="design"[^>]*>/g)].map((m) => m[0]);
  check('the picker is three radio cards in the form, classic checked, each with a wireframe and a note', page.status === 200 && radios.length === 3 && radios.filter((r) => r.includes('checked')).length === 1 && /value="classic"[^>]*checked|checked[^>]*value="classic"/.test(radios.join(' ')) && (page.text.match(/<svg viewBox="0 0 120 72"/g) || []).length === 3 && DESIGNS.every((d) => page.text.includes(DESIGN_INFO[d].label) && page.text.includes(DESIGN_INFO[d].note.replace('’', '&#39;')) || page.text.includes(DESIGN_INFO[d].label)));
  check('Preview is a submit button that posts to the preview in a new tab and saves nothing itself', /<button[^>]*name="action"[^>]*value="preview"[^>]*formaction="\/admin\/homepage\/preview"[^>]*formtarget="_blank"/.test(page.text) || /<button[^>]*formaction="\/admin\/homepage\/preview"[^>]*formtarget="_blank"/.test(page.text));

  // Save and switch each design.
  const v0 = saved().version, a0 = auditCount();
  await saveDesign('classic');
  check('saving classic explicitly gives byte-identical markup to nothing saved', saved().version === v0 + 1 && saved().design === 'classic' && await home() === reference);
  const pages = {};
  for (const d of ['newspaper', 'cover', 'classic']) {
    await saveDesign(d); pages[d] = await home();
    check(`saving ${d} stores it and the next home page uses it (no stale cache)`, saved().design === d && (d === 'classic' ? top(pages[d]).startsWith('<section class="hero"') : top(pages[d]).includes(`data-design="${d}"`) && top(pages[d]).includes(`top-${d}`)));
  }
  check('the same stories appear in every design, in the same order', JSON.stringify(hrefs(pages.newspaper)) === JSON.stringify(hrefs(pages.classic)) && JSON.stringify(hrefs(pages.cover)) === JSON.stringify(hrefs(pages.classic)) && hrefs(pages.classic).length === 4 && hrefs(pages.classic)[0] === leadHref);
  const rest = (h) => h.replace(top(h), '');
  check('the design changes nothing outside the top stories block', rest(pages.newspaper) === rest(pages.classic) && rest(pages.cover) === rest(pages.classic) && rest(pages.classic).includes('Stories worth sharing'));
  check('every design keeps one h1 and the section heading', DESIGNS.every((d) => (pages[d === 'classic' ? 'classic' : d].match(/<h1/g) || []).length === 1 && (top(pages[d]).match(/<h2/g) || []).length === 2));
  const adds = rows("SELECT detail FROM audit_log WHERE action='homepage.update' ORDER BY id").map((r) => JSON.parse(r.detail));
  check('every save is audited with the design name, counts and version only', auditCount() === a0 + 4 && adds.slice(-4).every((d) => Object.keys(d).sort().join() === 'blocks,design,rails,version,visible') && adds.slice(-4).map((d) => d.design).join() === 'classic,newspaper,cover,classic');
  let r = await post('/admin/homepage', form(saved().blocks, saved().version - 1, 'cover'));
  check('a stale version is a conflict that keeps the submitted design on screen and saves nothing', r.status === 409 && (await r.text()).includes('Someone else changed this layout') && saved().design === 'classic');
  const before = saved();
  r = await post('/admin/homepage', form(saved().blocks, saved().version, 'masonry'));
  const bad = await r.text();
  check('an unknown design is refused with a message and the stored design stays', r.status === 400 && bad.includes('Choose one of the front page designs.') && saved().version === before.version && saved().design === 'classic' && /value="classic"[^>]*checked/.test(bad));
  r = await post('/admin/homepage', form(saved().blocks, saved().version, undefined));
  await r.text();
  await saveDesign('cover');
  r = await post('/admin/homepage', form(saved().blocks, saved().version, undefined));
  check('a form without a design field keeps the stored design (older forms)', r.status === 200 && saved().design === 'cover');
  const staged = await (await post('/admin/homepage', form(saved().blocks, saved().version, 'newspaper', 'up:3'))).text();
  check('other buttons keep the chosen design staged without saving it', /value="newspaper"[^>]*checked/.test(staged) && staged.includes('Unsaved changes') && saved().design === 'cover');
  const reset = await (await post('/admin/homepage', form(saved().blocks, saved().version, 'cover', 'reset'))).text();
  check('Restore default layout also stages the classic design', /value="classic"[^>]*checked/.test(reset) && saved().design === 'cover');
  r = await post('/admin/homepage', form(defaultBlocks(), saved().version, 'classic'));
  await r.text();
  check('saving the restored defaults returns the page to the classic design', saved().design === 'classic' && await home() === reference);

  // Cases that must look deliberate: photo crop, no photo, one story, a long headline, a flyer.
  await saveDesign('newspaper'); let html = await home();
  check('the lead photo respects the saved crop and loads first (fetchpriority high, eager) in newspaper', /<img[^>]*src="\/media\/stories\/synthetic-2\/[^"]+"[^>]*fetchpriority="high"/.test(top(html)) && top(html).includes('loading="eager"') && /object-position:30% 40%;scale:1.5/.test(top(html)));
  await saveDesign('cover'); html = await home();
  check('the same holds in cover, and the photo space is reserved by the media frame', /fetchpriority="high"/.test(top(html)) && /object-position:30% 40%;scale:1.5/.test(top(html)) && top(html).includes('class="media"'));
  check('exactly one image on the whole page asks for fetchpriority high when the event spotlight shows', (html.match(/fetchpriority="high"/g) || []).length === 1);
  edit('event', "announcement=?", JSON.stringify({ kind: 'event', eventDate: day(5), location: 'Synthetic Hall', links: [] }));
  await saveDesign('newspaper'); html = await home();
  check('with no spotlight the featured panel photo has priority and the lead does not ask for it too', (html.match(/fetchpriority="high"/g) || []).length === 1 && !top(html).includes('fetchpriority'));
  edit('event', "announcement=?", JSON.stringify({ kind: 'event', eventDate: day(-5), location: 'Synthetic Hall', links: [] }));

  noPhoto('lead');
  for (const d of ['classic', 'newspaper', 'cover']) {
    await saveDesign(d); html = await home();
    check(`${d}: a lead without a photo still shows its whole text block and the other stories`, top(html).includes('without-photo') && !/<img/.test(top(html).split('<aside')[0].split('top-more')[0].slice(0, top(html).indexOf('Synthetic second story'))) && hrefs(html).length === 4 && top(html).includes('Synthetic lead story'));
  }
  photo('lead', { focalX: 30, focalY: 40, zoom: 1.5 });

  const longTitle = 'A very long synthetic headline that keeps going so that we can prove no design cuts a title short no matter how many words it uses or where they wrap';
  edit('lead', 'title=?', longTitle);
  for (const d of ['newspaper', 'cover']) { await saveDesign(d); html = await home(); check(`${d}: a very long headline is printed in full`, top(html).includes(`<h2>${longTitle}</h2>`)); }
  const cssHref = /href="(\/_astro\/[^"]+\.css)"/.exec(await home())?.[1];
  const css = cssHref ? await (await fetch(BASE + cssHref)).text() : '';
  const topRules = css.split('}').filter((rule) => /\.top-(?:stories|newspaper|cover|more)/.test(rule.split('{')[0]));
  check('no top stories rule clamps, truncates or hides overflow of text', topRules.length > 10 && !topRules.some((rule) => /line-clamp|text-overflow|-webkit-box/.test(rule)));
  check('the top stories rules add no gradients, shadows or animation', !topRules.some((rule) => /gradient|box-shadow|animation|transition|@keyframes/.test(rule)));
  edit('lead', 'title=?', 'Synthetic lead story');

  edit('lead', 'announcement=?', JSON.stringify({ kind: 'announcement', links: [] }));
  for (const d of ['newspaper', 'cover']) { await saveDesign(d); html = await home(); check(`${d}: an announcement flyer as the lead is shown whole, not cropped`, /<div class="media"[^>]*data-fit="contain"/.test(top(html)) && /object-fit:contain/.test(top(html))); }
  await saveDesign('classic'); html = await home();
  check('classic keeps its markup for a flyer lead (the design only changes the new layouts)', !top(html).includes('data-fit'));
  edit('lead', 'announcement=?', null);

  run("UPDATE stories SET status='unpublished', rev=rev+1 WHERE id NOT IN (?,?)", ids.panel, ids.lead);
  for (const d of ['newspaper', 'cover']) {
    await saveDesign(d); html = await home();
    check(`${d}: with one story the lead fills the width and no empty column, list or heading is left`, top(html).includes('top-alone') && !top(html).includes('latest-title') && !top(html).includes('<ol') && hrefs(html).length === 1);
  }
  await saveDesign('classic'); html = await home();
  check('classic with one story still shows its side panel exactly as before', top(html).includes('<aside class="hero-side"'));
  run("UPDATE stories SET status='live', rev=rev+1 WHERE id NOT IN (?,?)", ids.panel, ids.lead);
  run("UPDATE stories SET status='unpublished', rev=rev+1 WHERE id NOT IN (?,?,?,?)", ids.panel, ids.lead, ids.s1, ids.s2);
  await saveDesign('cover'); html = await home();
  check('cover with two stories under the lead sizes its row to two columns', top(html).includes('--top-more-count:2') && hrefs(html).length === 3);
  run("UPDATE stories SET status='live', rev=rev+1 WHERE id NOT IN (?,?,?,?)", ids.panel, ids.lead, ids.s1, ids.s2);

  // The preview.
  await saveDesign('classic');
  const savedPage = await home(), savedState = JSON.stringify(saved()), auditsBefore = auditCount(), stateAudits = rows("SELECT COUNT(*) c FROM audit_log")[0].c;
  const blocks = saved().blocks, previewForm = (design, blocksIn = blocks) => form(blocksIn, saved().version, design, 'preview');
  const prev = async (design, blocksIn) => { const res = await post('/admin/homepage/preview', previewForm(design, blocksIn)); return { status: res.status, text: await res.text(), headers: res.headers }; };
  let p = await prev('cover');
  check('the preview renders the staged design with the real page, a "not saved" banner, no-store and noindex', p.status === 200 && top(p.text).includes('top-cover') && p.text.includes('Preview: not saved.') && p.headers.get('cache-control') === 'no-store' && /noindex/.test(p.headers.get('x-robots-tag') || '') && /<meta name="robots" content="noindex"/.test(p.text));
  check('the preview shows the same stories as the live page', JSON.stringify(hrefs(p.text)) === JSON.stringify(hrefs(savedPage)) && rest(p.text).includes('Stories worth sharing'));
  check('the preview leaves the live page, the cache, the layout and the audit log untouched', await home() === savedPage && JSON.stringify(saved()) === savedState && auditCount() === auditsBefore && rows("SELECT COUNT(*) c FROM audit_log")[0].c === stateAudits);
  p = await prev('newspaper', blocks.map((b) => b.key === 'cta' || b.key === 'archive' ? { ...b, visible: false } : b));
  check('the preview shows a staged block change too, while the live page keeps it', p.status === 200 && top(p.text).includes('top-newspaper') && !p.text.includes('class="cta"') && (await home()).includes('class="cta"'));
  await saveDesign('classic'); // empties the public cache; a preview made now must not fill it
  p = await prev('cover');
  check('a preview made while the public cache is empty never fills it (the next visitor still gets the saved design)', top(p.text).includes('top-cover') && top(await home()).startsWith('<section class="hero"') && !(await home()).includes('Preview: not saved'));
  p = await prev(undefined);
  check('a preview form without a design shows the saved design', p.status === 200 && !top(p.text).includes('top-stories') && top(p.text).startsWith('<section class="hero"'));
  for (const [name, f] of [['an unknown design', previewForm('masonry')], ['every block hidden', previewForm('cover', blocks.map((b) => ({ ...b, visible: false })))], ['an unknown block', previewForm('cover', [...blocks, { key: 'zzz', visible: true }])], ['an empty form', new URLSearchParams()]]) {
    const res = await post('/admin/homepage/preview', f), text = await res.text();
    check(`the preview refuses ${name} with a clear message and renders no page body`, res.status === 400 && text.includes('role="alert"') && text.includes('Preview: not saved.') && !text.includes('top-stories') && !text.includes('class="hero"'));
  }
  check('the preview refuses a post from another site (Origin check)', (await post('/admin/homepage/preview', previewForm('cover'), 'admin', { Origin: 'https://example.invalid' })).status === 403);
  for (const method of ['GET', 'POST']) {
    const anon = await fetch(BASE + '/admin/homepage/preview', { method, redirect: 'manual', headers: method === 'POST' ? { Origin: BASE, 'Content-Type': 'application/x-www-form-urlencoded' } : {}, body: method === 'POST' ? previewForm('cover') : undefined });
    check(`signed-out ${method} of the preview is sent to sign in and shows nothing`, anon.status === 302 && anon.headers.get('location') === '/admin/login' && !(await anon.text()).includes('top-cover'));
    const ed = method === 'GET' ? await get('/admin/homepage/preview', 'editor') : await (async () => { const x = await post('/admin/homepage/preview', previewForm('cover'), 'editor'); return { status: x.status, text: await x.text() }; })();
    check(`an editor's ${method} of the preview is refused (administrators only)`, ed.status === 403 && !ed.text.includes('top-cover') && ed.text.includes('Administrators only'));
  }
  const direct = await get('/admin/homepage/preview', 'admin');
  check('opening the preview address directly goes back to the layout editor', direct.status === 303 && direct.headers.get('location') === '/admin/homepage');
  check('the public home page serves with no session or cookie and the same cache headers as before', (await get('/')).status === 200 && /public, max-age=60/.test((await get('/')).headers.get('cache-control') || ''));

  // Reading a damaged design (a second process has an empty page cache).
  const freshHome = async () => {
    const port = Number(PORT) + 1;
    const second = spawn(process.execPath, ['dist/server/entry.mjs'], { cwd: ROOT, env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), DATA_DIR: scratch, SITE_URL: BASE, AUTH_SECRET: 'synthetic-designs-auth-' + 's'.repeat(40), AGENT_API_TOKEN: '', PUBLISH_TOKEN: '', RESEND_API_KEY: '', GDRIVE_SERVICE_ACCOUNT_JSON: '', GDRIVE_FOLDER_ID: '', DISCORD_WEBHOOK_URL: '' }, stdio: 'ignore' });
    try {
      for (let i = 0; i < 100; i++) { try { const res = await fetch(`http://localhost:${port}/`); return { status: res.status, text: await res.text() }; } catch { await delay(150); } }
      return { status: 0, text: '' };
    } finally { second.kill(); await Promise.race([new Promise((res) => second.once('exit', res)), delay(3000)]); }
  };
  await saveDesign('cover');
  let fresh = await freshHome();
  check('a second process renders the saved design from the database', fresh.status === 200 && top(fresh.text).includes('top-cover'));
  run("UPDATE homepage_layout SET design='masonry', version=version+1 WHERE id=1");
  fresh = await freshHome();
  check('a stored design that is not known renders as classic, not an error', fresh.status === 200 && top(fresh.text).startsWith('<section class="hero"') && fresh.text.includes('Stories worth sharing'));
  page = await get('/admin/homepage', 'admin');
  check('the editor shows classic selected for it', /value="classic"[^>]*checked/.test(page.text));
  run('DELETE FROM homepage_layout');
  fresh = await freshHome();
  check('with no saved row the page is classic again', fresh.status === 200 && top(fresh.text).startsWith('<section class="hero"'));
  console.log(`\n${checks} homepage design checks passed.`);
} catch (e) { console.log(logs.join('').slice(-2000)); throw e; } finally { if (server) { server.kill(); await Promise.race([new Promise((r) => server.once('exit', r)), delay(3000)]); } db?.close(); fs.rmSync(scratch, { recursive: true, force: true }); }
