// Pure rules of the motion choices: today's look carries nothing, sets fill only their own fields, versions match files.
import { check, read, sha } from '../motion-parts-fixture.mjs';
import { DESIGN_FIELDS, MOTION_SETS, STYLE_SETS, MOTION_CSS_VERSION, MOTION_JS_VERSION, designAttrs, designStylesheets, designHead, motionScript, motionReplaces, motionSetOf, setOf, mergeGroup, normalizeDesign, readDesign, designJson } from '../../src/lib/site-design.ts';

export default async function rules() {
  check('rules: today’s look has no attribute, stylesheet or script, and replaces nothing', JSON.stringify(designAttrs({})) === '{}' && designStylesheets({}).length === 0 && motionScript({}) === undefined && Object.values(motionReplaces({})).every((v) => !v));
  check('rules: five motion choices in the order asked, today’s first and empty', MOTION_SETS.map((s) => s.label).join() === 'As it is today,None,Gentle,Lively,Cinematic' && JSON.stringify(MOTION_SETS[0].design) === '{}');
  for (const set of MOTION_SETS) {
    check(`rules: ${set.label} is valid, recognized, and leaves fonts and styles alone`, JSON.stringify(normalizeDesign(set.design)) === JSON.stringify(set.design) && motionSetOf(set.design) === set.key && setOf(set.design) === 'today');
  }
  const style = STYLE_SETS[2], cinematic = MOTION_SETS[4].design;
  const both = mergeGroup(style.design, cinematic, true);
  check('rules: a motion choice keeps the style set and the other way round', setOf(both) === style.key && motionSetOf(both) === 'cinematic' && motionSetOf(mergeGroup(both, {}, false)) === 'cinematic' && setOf(mergeGroup(both, {}, true)) === style.key && motionSetOf(mergeGroup(both, {}, true)) === 'today');
  const attrs = designAttrs(cinematic);
  check('rules: motion uses data-mo attributes only', Object.keys(attrs).every((k) => k === 'data-mo' || k.startsWith('data-mo-')) && designStylesheets(cinematic).join() === `/site-design/motion.css?v=${MOTION_CSS_VERSION}` && motionScript(cinematic) === `/site-design/motion.js?v=${MOTION_JS_VERSION}`);
  check('rules: the versions are those of the files', sha(read('public/site-design/motion.css')).startsWith(MOTION_CSS_VERSION) && sha(read('public/site-design/motion.js')).startsWith(MOTION_JS_VERSION));
  const kept = readDesign(JSON.stringify({ moEnter: 'spin', moNew: 'x', moWords: 'on' }));
  check('rules: a newer motion value is kept as unknown and read as today’s', !kept.design.moEnter && kept.design.moWords === 'on' && designJson(kept.design, kept.unknown, false).includes('"moEnter":"spin"'));
  let refused = 0;
  for (const bad of [{ moEnter: 'spin' }, { moStill: 'yes' }, { moGrow: 'on' }]) try { normalizeDesign(bad); } catch { refused++; }
  check('rules: unknown motion values are refused when saving', refused === 3);

  // What is taken out of a built page, on the built search page.
  const built = read('dist/client/search/index.html');
  const has = (html) => ({ entrances: html.includes('[data-reveal]') && /<script type="module">/.test(html) && html.includes('motion=') === false && /<script type="module">[^\n]*?\[data-reveal\]/.test(html), transitions: html.includes('@view-transition'), grow: html.includes("'story-photo'") });
  const before = has(built);
  check('rules: a built page has today’s three movements to begin with', before.entrances && before.transitions && before.grow, JSON.stringify(before));
  check('rules: today’s look changes nothing on a built page', designHead(built, {}) === built);
  const still = designHead(built, { moStill: 'still' }), after = has(still);
  check('rules: None takes all three out and keeps every other script', !after.entrances && !after.transitions && !after.grow && (still.match(/<script/g).length === built.match(/<script/g).length - 2 + 1), `${JSON.stringify(after)} ${still.match(/<script/g).length} ${built.match(/<script/g).length}`);
  const lively = has(designHead(built, MOTION_SETS[3].design));
  check('rules: a chosen entrance replaces only today’s entrance', !lively.entrances && lively.transitions && lively.grow);
  const noGrow = has(designHead(built, { moGrow: 'off' }));
  check('rules: photo growing off replaces only that script', noGrow.entrances && noGrow.transitions && !noGrow.grow);
}
