// What the guide shows now (issue #260): the saved words with the colors and lettering of the site as it is today.
import css from '../styles/global.css?raw';
import dark from '../../public/images/brand/imconnected-wordmark.svg?raw';
import light from '../../public/images/brand/imconnected-wordmark-ink.svg?raw';
import { readAppearance } from './appearance-store';
import { sections } from './sections';
import { organization } from './organization';
import { faces, swatches, themeTokens, type Guide, type GuideView } from './style-guide';

const data = (svg: string) => `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
/** `inline`: the logos travel inside the page (the saved copy). `wording`: the preferred-wording list is shown. */
export function currentGuideView(guide: Guide, { inline = false, wording = true } = {}): GuideView & { tokens: Record<string, string> } {
  const look = readAppearance();
  const tokens = themeTokens(css, look.theme, look.sectionAccents);
  return {
    guide, wording, tokens,
    colors: swatches(tokens, look.sectionAccents ? sections() : []),
    faces: faces(tokens),
    logos: { name: organization().name, dark: inline ? data(dark) : '/images/brand/imconnected-wordmark.svg', light: inline ? data(light) : '/images/brand/imconnected-wordmark-ink.svg' },
  };
}
