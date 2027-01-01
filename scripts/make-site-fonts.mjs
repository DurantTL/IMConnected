// Makes the fonts of the site design choices (issue #282): public/site-design/fonts/ and src/lib/site-fonts.ts.
// Run by hand when the list changes; the output is committed, so the site never fetches a font from elsewhere.
//   node scripts/make-site-fonts.mjs <dir>
// <dir> holds the unpacked npm packages as <dir>/<key>/package (from `npm pack @fontsource/<key>`) and
// <dir>/metrics/package (from `npm pack @capsizecss/metrics`). Only latin and latin-ext are taken.
import fs from 'node:fs';
import path from 'node:path';

const SRC = process.argv[2];
if (!SRC) { console.error('Usage: node scripts/make-site-fonts.mjs <dir>'); process.exit(1); }
const OUT = path.resolve('public/site-design/fonts');

// key, name shown, kind. `scale` enlarges a face that is small for its size, so headlines read at the site's sizes.
const HEAD = [
  ['source-serif-4', 'Source Serif', 'serif'], ['playfair-display', 'Playfair', 'serif'], ['merriweather', 'Merriweather', 'serif'], ['lora', 'Lora', 'serif'],
  ['fraunces', 'Fraunces', 'serif'], ['newsreader', 'Newsreader', 'serif'], ['cormorant-garamond', 'Cormorant', 'serif', 1.14], ['libre-baskerville', 'Libre Baskerville', 'serif'],
  ['source-sans-3', 'Source Sans', 'sans'], ['libre-franklin', 'Libre Franklin', 'sans'], ['archivo', 'Archivo', 'sans'], ['montserrat', 'Montserrat', 'sans'],
  ['outfit', 'Outfit', 'sans'], ['work-sans', 'Work Sans', 'sans'], ['nunito', 'Nunito', 'sans'],
  ['bitter', 'Bitter', 'slab'], ['domine', 'Domine', 'slab'], ['zilla-slab', 'Zilla Slab', 'slab', 1.06],
  ['dm-serif-display', 'DM Serif Display', 'display'], ['abril-fatface', 'Abril Fatface', 'display'], ['oswald', 'Oswald', 'display'], ['bebas-neue', 'Bebas Neue (all capitals)', 'display', 1.14],
  ['caveat', 'Caveat', 'handwriting', 1.24],
];
const TEXT = [
  ['source-sans-3', 'Source Sans', 'sans'], ['noto-sans', 'Noto Sans', 'sans'], ['open-sans', 'Open Sans', 'sans'], ['atkinson-hyperlegible', 'Atkinson Hyperlegible (easy to read)', 'sans'],
  ['lato', 'Lato', 'sans'], ['work-sans', 'Work Sans', 'sans'], ['libre-franklin', 'Libre Franklin', 'sans'], ['nunito', 'Nunito', 'sans'],
  ['source-serif-4', 'Source Serif', 'serif'], ['lora', 'Lora', 'serif'], ['merriweather', 'Merriweather', 'serif'], ['newsreader', 'Newsreader', 'serif'], ['libre-baskerville', 'Libre Baskerville', 'serif'],
];
const HEAD_WEIGHTS = [['400', 'normal'], ['600', 'normal'], ['700', 'normal'], ['800', 'normal']];
const TEXT_WEIGHTS = [['400', 'normal'], ['400', 'italic'], ['600', 'normal'], ['700', 'normal']];
// Today's two faces, for the side that is not changed once a font is chosen (the Google link is then left out).
const TODAY = [['source-serif-4', 'Source Serif 4', [['400', 'normal'], ['400', 'italic'], ['600', 'normal'], ['700', 'normal']]], ['source-sans-3', 'Source Sans 3', [['400', 'normal'], ['500', 'normal'], ['600', 'normal'], ['700', 'normal']]]];

const metric = async (name) => (await import(path.resolve(SRC, 'metrics/package/dist/entireMetricsCollection.mjs'))).entireMetricsCollection[name];
const camel = (key) => ({ 'dm-serif-display': 'dMSerifDisplay' }[key] ?? key.replace(/-(\w)/g, (_, c) => c.toUpperCase()));
const pct = (n) => `${(n * 100).toFixed(2)}%`;

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(path.join(OUT, 'files'), { recursive: true });
fs.mkdirSync(path.join(OUT, 'licenses'), { recursive: true });

/** The @font-face rules of one family (only the weights it has), copying its files. */
function faces(key, family, weights, scale = 1, files = '../files') { // `files`: the way to the font files from the stylesheet's folder
  const dir = path.join(SRC, key, 'package');
  const css = fs.readFileSync(path.join(dir, 'index.css'), 'utf8') + weights.map(([w, s]) => { const f = path.join(dir, `${w}${s === 'italic' ? '-italic' : ''}.css`); return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : ''; }).join('');
  let out = '';
  for (const [weight, style] of weights) for (const sub of ['latin-ext', 'latin']) {
    const file = `${key}-${sub}-${weight}-${style}.woff2`;
    if (!fs.existsSync(path.join(dir, 'files', file))) continue;
    const block = css.split('@font-face').find((b) => b.includes(file));
    const range = /unicode-range:\s*([^;]+);/.exec(block ?? '')?.[1];
    if (!range) throw new Error(`no unicode-range for ${file}`);
    fs.copyFileSync(path.join(dir, 'files', file), path.join(OUT, 'files', file));
    out += `@font-face{font-family:'${family}';font-style:${style};font-weight:${weight};font-display:swap;src:url(${files}/${file}) format('woff2');unicode-range:${range}${scale === 1 ? '' : `;size-adjust:${pct(scale)}`}}\n`;
  }
  fs.copyFileSync(path.join(dir, 'LICENSE'), path.join(OUT, 'licenses', `${key}.txt`));
  return out;
}
/** A local face sized like the web font, so the page does not jump when it arrives. */
async function fallback(key, kind, scale = 1) {
  const m = await metric(camel(key)), local = kind === 'sans' ? ['arial', 'Arial'] : ['timesNewRoman', 'Times New Roman'];
  const l = await metric(local[0]);
  if (!m || !l) throw new Error(`no metrics for ${key}`);
  const adjust = (m.xWidthAvg / m.unitsPerEm) / (l.xWidthAvg / l.unitsPerEm) * scale, at = adjust / scale;
  return `@font-face{font-family:'sd-${key}-fb';src:local('${local[1]}');size-adjust:${pct(adjust)};ascent-override:${pct(m.ascent / m.unitsPerEm / at)};descent-override:${pct(Math.abs(m.descent) / m.unitsPerEm / at)};line-gap-override:${pct(m.lineGap / m.unitsPerEm / at)}}\n`;
}
const generic = (kind) => (kind === 'sans' ? 'system-ui,sans-serif' : kind === 'handwriting' ? 'cursive' : 'Georgia,serif');
const stack = (key, kind) => `'sd-${key}','sd-${key}-fb',${generic(kind)}`;
const HEADER = '/* Made by scripts/make-site-fonts.mjs (issue #282). Do not edit by hand. */\n';
const write = (key, name, text) => { fs.mkdirSync(path.join(OUT, key), { recursive: true }); fs.writeFileSync(path.join(OUT, key, name), HEADER + text); };

for (const [key, , kind, scale] of HEAD) write(key, 'head.css', faces(key, `sd-${key}`, HEAD_WEIGHTS, scale) + await fallback(key, kind, scale) + `:root[data-sd-head='${key}']{--sd-head:${stack(key, kind)}}\n`);
for (const [key, , kind] of TEXT) write(key, 'text.css', faces(key, `sd-${key}`, TEXT_WEIGHTS) + await fallback(key, kind) + `:root[data-sd-text='${key}']{--sans:${stack(key, kind)};--serif:${stack(key, kind)}}\n`);
fs.writeFileSync(path.join(OUT, 'today.css'), HEADER + TODAY.map(([key, family, weights]) => faces(key, family, weights, 1, 'files')).join(''));

const list = (rows) => rows.map(([key, label, kind]) => `  { key: '${key}', label: '${label}', kind: '${kind}' },`).join('\n');
fs.writeFileSync('src/lib/site-fonts.ts', `// Made by scripts/make-site-fonts.mjs (issue #282). Do not edit by hand.
// The fonts offered for the public site; their files are in public/site-design/fonts/ (OFL, licenses beside them).
export interface SiteFont { key: string; label: string; kind: 'serif' | 'sans' | 'slab' | 'display' | 'handwriting' }
export const HEAD_FONTS: readonly SiteFont[] = [
${list(HEAD)}
];
export const TEXT_FONTS: readonly SiteFont[] = [
${list(TEXT)}
];
`);
const files = fs.readdirSync(path.join(OUT, 'files'));
console.log(`${HEAD.length} headline and ${TEXT.length} text fonts, ${files.length} files, ${(files.reduce((n, f) => n + fs.statSync(path.join(OUT, 'files', f)).size, 0) / 1e6).toFixed(1)} MB`);
