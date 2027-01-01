// The pages built ahead of time (/submit/, /search/, /confirm/, 404) are built with every feature on, because the build
// never opens the database. The server takes out what is off while sending them (theme-static.ts, issue #296), as it
// does for the theme and the organization. Pure string work on markup this repository wrote.
import { pathIsOff, type FeatureKey } from './features-rules.ts';

const LINK = '<a\\b[^>]*?\\bhref="(/[^"]*)"[^>]*>(?:(?!</a>)[\\s\\S])*</a>';

export function stampFeatures(html: string, off: readonly FeatureKey[]): string {
  if (!off.length) return html;
  const drop = (whole: string, href: string) => (pathIsOff(href.split(/[?#]/)[0], off, 'site') ? '' : whole);
  // A whole paragraph that belongs to one feature goes with it, with the space before it (issue #334).
  let out = off.reduce((page, key) => page.replace(new RegExp(`\\s*<p\\b[^>]*\\bdata-needs-feature="${key}"[^>]*>(?:(?!</p>)[\\s\\S])*</p>`, 'g'), ''), html);
  out = out.replace(new RegExp(`<li\\b[^>]*>\\s*${LINK}\\s*</li>`, 'g'), drop).replace(new RegExp(LINK, 'g'), drop);
  // The public form (issue #123's "What are you sending?"): only what is on is offered. Without a choice it is a story.
  const gone = (['announcement', 'event'] as const).filter((kind) => off.includes(`${kind}s`));
  if (!gone.length) return out;
  for (const kind of gone) out = out.replace(new RegExp(`<label\\b[^>]*>\\s*<input[^>]*\\bname="kind"[^>]*\\bvalue="${kind}"[^>]*>(?:(?!</label>)[\\s\\S])*</label>`), '');
  const hide = (marker: string) => { out = out.replace(marker, `${marker} hidden`); };
  if (gone.includes('event')) hide('id="event-fields"');
  if (gone.length === 2) { out = out.replace(/<fieldset([^>]*)>(\s*<legend\b[^>]*>What are you sending\?)/, '<fieldset$1 hidden>$2'); hide('data-types="announcement event"'); }
  // The page's description names what can be sent.
  const sent = gone.length === 2 ? 'stories' : gone[0] === 'event' ? 'stories and announcements' : 'stories and events';
  return out.replaceAll('stories, announcements and events', sent);
}
