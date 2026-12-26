// Interactive page parts, made with React. index.html loads this file (and React) only when a page uses one.
// Each part receives: main, acc (colors), font, stories [{id,title,dek,art,grp}], groups [{k,name}], open(id), calm (less motion).
{
const { useState, useEffect, useRef } = React, h = React.createElement;
const Pic = ({ svg, style }) => h('div', { className: 'th', style, dangerouslySetInnerHTML: { __html: svg } }); // our own drawings only
const Btn = p => h('button', { type: 'button', className: 'xb', ...p });
const head = font => ({ fontFamily: `'${font}',Georgia,serif` });

function Slider({ stories, font, open, calm }) {
  const box = useRef(), [at, setAt] = useState(0);
  const to = i => { const n = Math.max(0, Math.min(stories.length - 1, i)), el = box.current.children[n]; box.current.scrollTo({ left: el.offsetLeft - box.current.offsetLeft, behavior: calm ? 'auto' : 'smooth' }); setAt(n); };
  const seen = () => { const b = box.current, w = b.children[0].offsetWidth + 16; setAt(Math.min(stories.length - 1, Math.round(b.scrollLeft / w))); };
  return h('div', null,
    h('div', { className: 'xs', ref: box, tabIndex: 0, role: 'group', 'aria-label': 'Stories, scroll sideways', onScroll: seen, onKeyDown: e => { if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { e.preventDefault(); to(at + (e.key === 'ArrowRight' ? 1 : -1)); } } },
      stories.map((s, i) => h('button', { key: s.id, type: 'button', className: 'xcard' + (i === at ? ' now' : ''), onClick: () => open(s.id) }, h(Pic, { svg: s.art }), h('strong', { style: head(font) }, s.title), h('span', null, s.dek)))),
    h('div', { className: 'xrow' }, h('span', { 'aria-live': 'polite', style: { marginInlineEnd: 'auto' } }, `${at + 1} of ${stories.length}`), h(Btn, { onClick: () => to(at - 1), disabled: !at }, 'Previous'), h(Btn, { onClick: () => to(at + 1), disabled: at === stories.length - 1 }, 'Next')));
}

function Flip({ stories, main, on, font, name, month }) {
  const pages = [h('div', { className: 'xcover', style: { background: main, color: on } }, h('b', { style: head(font) }, name), h(Pic, { svg: stories[0].art }), h('span', null, month)),
    ...stories.slice(0, 5).flatMap((s, i) => [h('div', { className: 'xpage' }, h(Pic, { svg: s.art, style: { flex: 1, aspectRatio: 'auto', minHeight: 0 } }), h('small', null, i * 2 + 2)), h('div', { className: 'xpage' }, h('h4', { style: head(font) }, s.title), h('p', null, s.dek), h('p', null, s.body), h('small', null, i * 2 + 3))]).slice(0, 9),
    h('div', { className: 'xcover', style: { background: main, color: on, justifyContent: 'center', textAlign: 'center' } }, h('b', { style: head(font) }, 'See you next month'))];
  if (pages.length % 2) pages.splice(pages.length - 1, 0, h('div', { className: 'xpage' }));
  const sheets = []; for (let i = 0; i < pages.length; i += 2) sheets.push([pages[i], pages[i + 1]]);
  const [n, setN] = useState(0), go = d => setN(x => Math.max(0, Math.min(sheets.length, x + d)));
  const where = n === 0 ? 'Cover' : n === sheets.length ? 'Back cover' : `Pages ${n * 2} and ${n * 2 + 1}`;
  return h('div', null, h('div', { className: 'xbook', style: { translate: n === 0 ? '-25%' : n === sheets.length ? '25%' : '0' } }, sheets.map(([a, b], i) => h('div', { key: i, className: 'xsheet', 'aria-hidden': !(i === n || i === n - 1), style: { transform: `rotateY(${i < n ? -180 : 0}deg)`, zIndex: i < n ? i : sheets.length - i } }, h('div', { className: 'xf', onClick: () => go(1) }, a), h('div', { className: 'xf xback', onClick: () => go(-1) }, b)))),
    h('div', { className: 'xrow' }, h('span', { 'aria-live': 'polite', style: { marginInlineEnd: 'auto' } }, where), h(Btn, { onClick: () => go(-1), disabled: !n }, 'Turn back'), h(Btn, { onClick: () => go(1), disabled: n === sheets.length }, 'Turn page')));
}

const LAND = ['6,14 74,6 92,40 66,72 10,64', '78,6 168,12 160,58 96,42', '70,76 94,46 160,62 150,112 82,116', '10,68 66,76 78,118 60,150 8,140', '172,12 234,20 230,84 164,64', '154,116 164,68 230,88 222,146 150,150'];
function Terr({ groups, stories, main, acc, font, open }) {
  const g = groups.slice(0, 6), [k, setK] = useState(g[0]?.k), list = stories.filter(s => s.grp === k), cur = g.find(x => x.k === k);
  return h('div', { className: 'g2w' },
    h('svg', { viewBox: g.length < 4 ? '0 0 174 124' : '0 0 240 156', className: 'xmap', role: 'group', 'aria-label': 'Map' }, g.map((x, i) => { const p = LAND[i].split(' ').map(q => q.split(',').map(Number)), cx = p.reduce((a, q) => a + q[0], 0) / p.length, cy = p.reduce((a, q) => a + q[1], 0) / p.length;
      return h('g', { key: x.k, role: 'button', tabIndex: 0, 'aria-pressed': x.k === k, 'aria-label': x.name, onClick: () => setK(x.k), onKeyDown: e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setK(x.k); } }, className: x.k === k ? 'now' : '' }, h('polygon', { points: LAND[i], fill: x.k === k ? acc : main }), h('circle', { cx, cy, r: 4, fill: x.k === k ? main : acc })); })),
    h('div', { key: k, className: 'xin', 'aria-live': 'polite' }, h('h4', { style: { ...head(font), fontSize: 24 } }, cur?.name), h('p', null, h('small', null, `${list.length} ${list.length === 1 ? 'story' : 'stories'}. Choose another area on the map.`)), list.slice(0, 3).map(s => h('button', { key: s.id, type: 'button', className: 'xlink', onClick: () => open(s.id) }, s.title))));
}

function Compare({ before, after }) {
  const [v, setV] = useState(50);
  return h('div', { className: 'xcmp' }, h(Pic, { svg: after }), h(Pic, { svg: before, style: { clipPath: `inset(0 ${100 - v}% 0 0)`, filter: 'grayscale(1) contrast(.7) brightness(.85)' } }), h('i', { style: { left: v + '%' } }), h('b', { style: { left: 12 } }, 'Before'), h('b', { style: { right: 12 } }, 'After'),
    h('input', { type: 'range', min: 0, max: 100, value: v, 'aria-label': 'Slide between before and after', onChange: e => setV(+e.target.value) }));
}

function Poll({ main, font, q, answers }) {
  const base = Object.fromEntries(answers.map((a, i) => [a, [42, 61, 35, 28, 19, 12, 9, 5][i]])), [mine, setMine] = useState('');
  const tot = Object.values(base).reduce((a, b) => a + b, 0) + (mine ? 1 : 0);
  return h('div', null, h('h4', { style: { ...head(font), fontSize: 22, marginBottom: 12 } }, q), Object.entries(base).map(([t, n]) => { const p = Math.round((n + (mine === t)) / tot * 100);
    return h('button', { key: t, type: 'button', className: 'xpoll', 'aria-pressed': mine === t, onClick: () => setMine(t) }, h('i', { style: { width: mine ? p + '%' : 0, background: main } }), h('span', null, t), mine && h('strong', null, p + '%')); }), h('small', null, mine ? `${tot} sample votes. You can change yours.` : 'Vote to see the results.'));
}

const QUIZ = [['Who built the ark?', ['Moses', 'Noah', 'David'], 1, 'Genesis 6'], ['How many apostles did Jesus choose?', ['7', '10', '12'], 2, 'Luke 6:13'], ['What did David use against Goliath?', ['A sling and a stone', 'A sword', 'A spear'], 0, '1 Samuel 17']];
function Quiz({ acc, font, calm }) {
  const [i, setI] = useState(0), [pick, setPick] = useState(-1), [pts, setPts] = useState(0);
  if (i === QUIZ.length) return h('div', { className: 'xin', style: { textAlign: 'center', position: 'relative' } }, !calm && pts > 1 && Array.from({ length: 24 }, (_, n) => h('i', { key: n, className: 'xconf', style: { left: (n * 41) % 100 + '%', background: n % 2 ? acc : '#e9785f', animationDelay: n % 6 * 60 + 'ms' } })), h('h4', { style: { ...head(font), fontSize: 30 } }, `${pts} out of ${QUIZ.length}`), h('p', { style: { margin: '6px 0 14px' } }, pts === QUIZ.length ? 'You got them all.' : 'Nice try. Have another go.'), h(Btn, { onClick: () => { setI(0); setPick(-1); setPts(0); } }, 'Play again'));
  const [q, as, right, ref] = QUIZ[i];
  return h('div', { key: i, className: 'xin' }, h('small', null, `Question ${i + 1} of ${QUIZ.length}`), h('h4', { style: { ...head(font), fontSize: 22, margin: '2px 0 12px' } }, q), h('div', { className: 'g3w' }, as.map((a, n) => h('button', { key: a, type: 'button', disabled: pick >= 0, className: 'xans' + (pick < 0 ? '' : n === right ? ' yes' : n === pick ? ' no' : ''), onClick: () => { setPick(n); if (n === right) setPts(pts + 1); } }, a))),
    h('div', { className: 'xrow', 'aria-live': 'polite' }, h('span', { style: { marginInlineEnd: 'auto' } }, pick < 0 ? '' : `${pick === right ? 'Correct.' : `It’s “${as[right]}.”`} Read ${ref}.`), pick >= 0 && h(Btn, { onClick: () => { setI(i + 1); setPick(-1); } }, i === QUIZ.length - 1 ? 'See your score' : 'Next question')));
}

function Time({ main, on, font }) {
  const T = [['1901', 'The first issue', 'Eight pages, printed by hand and mailed to members.'], ['1948', 'Photographs arrive', 'Readers see their neighbors in print for the first time.'], ['1996', 'The first website', 'News reaches readers the same day.'], ['2026', 'One shared newsroom', 'Every conference writes in one place.']], [i, setI] = useState(0);
  return h('div', null, h('div', { className: 'xtime' }, h('i', { style: { width: i / (T.length - 1) * 100 + '%', background: main } }), T.map(([y], n) => h('button', { key: y, type: 'button', 'aria-pressed': n === i, onClick: () => setI(n), style: n <= i ? { background: main, color: on } : null }, y))), h('div', { key: i, className: 'xin', 'aria-live': 'polite' }, h('h4', { style: { ...head(font), fontSize: 26 } }, T[i][1]), h('p', null, T[i][2], ' ', h('small', null, 'Sample history'))));
}

function Marked({ text, words }) {
  if (!words.length) return text;
  return text.split(/([\p{L}\p{N}]+)/u).map((t, i) => words.includes(t.toLowerCase()) ? h('mark', { key: i }, t) : t);
}
function Search({ font, open, find, stories, mark, chips }) {
  const [q, setQ] = useState(''), [sec, setSec] = useState('');
  const r = q.trim() ? find(q) : { list: stories.map(s => ({ ...s, hit: [] })) }, secs = [...new Set(r.list.map(s => s.sec))], cur = secs.includes(sec) ? sec : '', l = r.list.filter(s => !cur || s.sec === cur), hit = l.slice(0, 4);
  return h('div', null, h('input', { type: 'search', className: 'xq', id: 'x-search', value: q, placeholder: 'Search stories', 'aria-label': 'Search stories', onChange: e => setQ(e.target.value) }),
    chips && secs.length > 1 && h('div', { className: 'xchips', role: 'group', 'aria-label': 'Section' }, ['', ...secs].map(s => h('button', { key: s, type: 'button', className: 'xb', 'aria-pressed': cur === s, onClick: () => setSec(s) }, h('span', null, s || 'All')))),
    h('p', { 'aria-live': 'polite', style: { margin: '8px 0' } }, h('small', null, q.trim() ? `${l.length} found${r.fix ? `, showing results for “${r.fix}”` : ''}` : 'Results appear as you type')),
    q.trim() && !l.length ? h('p', null, 'Try fewer words, or a more general one.') : h('div', { className: 'g2w' }, hit.map(s => h('button', { key: s.id, type: 'button', className: 'xhit xin', onClick: () => open(s.id) }, h(Pic, { svg: s.art }), h('span', null, h('strong', { style: { ...head(font), display: 'block' } }, h(Marked, { text: s.title, words: mark ? s.hit : [] })), h('small', null, h(Marked, { text: s.dek, words: mark ? s.hit : [] })))))));
}

function Count({ items, font, color, calm }) {
  const box = useRef(), [p, setP] = useState(calm ? 1 : 0);
  useEffect(() => { if (calm) return; let raf; const io = new IntersectionObserver(([e]) => { if (!e.isIntersecting) return; io.disconnect(); const t0 = performance.now(), step = t => { const x = Math.min(1, (t - t0) / 1200); setP(1 - (1 - x) ** 3); if (x < 1) raf = requestAnimationFrame(step); }; raf = requestAnimationFrame(step); }); io.observe(box.current); return () => { io.disconnect(); cancelAnimationFrame(raf); }; }, []);
  return h('div', { ref: box, className: 'g3w', style: { textAlign: 'center' } }, items.map(([n, t]) => h('div', { key: t }, h('strong', { style: { ...head(font), fontSize: 46, lineHeight: 1, color, display: 'block' }, 'aria-hidden': true }, Math.round(n * p)), h('span', { className: 'sr' }, n), h('p', null, t))));
}

const PARTS = { slider: Slider, flip: Flip, map: Terr, compare: Compare, poll: Poll, quiz: Quiz, time: Time, search: Search, count: Count };
window.Extras = { mount(el, name, props) { const root = ReactDOM.createRoot(el); root.render(h(PARTS[name], props)); return () => root.unmount(); } };
}
