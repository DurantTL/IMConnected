// What the guide shows now (issue #260): the saved words with the colors and lettering of the site as it is today.
import css from '../styles/global.css?raw';
import dark from '../../public/images/brand/imconnected-wordmark.svg?raw';
import light from '../../public/images/brand/imconnected-wordmark-ink.svg?raw';
import { readAppearance } from './appearance-store';
import { sections } from './sections';
import { organization } from './organization';
import { HEAD_FONTS, TEXT_FONTS } from './site-fonts';
import { faces, swatches, themeTokens, type Guide, type GuideView } from './style-guide';

const data = (svg: string) => `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
/** The lettering chosen on the Appearance screen (issue #282) in place of today's, where one is chosen. */
function chosenFaces(today: ReturnType<typeof faces>, design?: { headFont?: string; textFont?: string }) {
  // The stack names the site's own copy of the font (loaded on the public pages); elsewhere the reader's own shows.
  const face = (list: typeof HEAD_FONTS, key?: string) => { const f = list.find((x) => x.key === key); return f && { name: f.label, stack: `'sd-${f.key}', ${f.kind === 'sans' ? 'sans-serif' : 'serif'}` }; };
  const head = face(HEAD_FONTS, design?.headFont), text = face(TEXT_FONTS, design?.textFont);
  if (!head && !text) return today;
  const [sans, serif] = today;
  return [
    ...(head ? [{ ...head, used: 'Headlines.' }] : []),
    ...(text ? [{ ...text, used: 'The words of a story, summaries, key points, menus, buttons, labels and forms.' }] : [sans, serif].filter(Boolean)),
  ];
}
/** `inline`: the logos travel inside the page (the saved copy). `wording`: the preferred-wording list is shown. */
export function currentGuideView(guide: Guide, { inline = false, wording = true } = {}): GuideView & { tokens: Record<string, string> } {
  const look = readAppearance();
  const tokens = themeTokens(css, look.theme, look.sectionAccents);
  return {
    guide, wording, tokens,
    colors: swatches(tokens, look.sectionAccents ? sections() : []),
    faces: chosenFaces(faces(tokens), look.design),
    logos: { name: organization().name, dark: inline ? data(dark) : '/images/brand/imconnected-wordmark.svg', light: inline ? data(light) : '/images/brand/imconnected-wordmark-ink.svg' },
  };
}
