// The organization details on the prerendered pages (/submit/, /search/, /confirm/, 404; issue #255). They are built
// with the defaults, so theme-static.ts rewrites the default words as it sends them, and only when something was
// changed. Only the built pages' own words are in these files, never anything a person sent.
import { DEFAULT_ORGANIZATION as D, fromAcross, isDefaultOrganization, placeWords, type Organization } from './organization-rules.ts';
import { builtInBlurbs } from './section-settings.ts';
import { defaultChrome } from './site-chrome.ts';

const escape = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
/** The built pages' sentences that say "church". */
const PLACE_PHRASES = [
  'from your church, school or club', 'in your church, school, club or community', 'Church, school or club',
  'topic, church or person',
];

function replacements(org: Organization): [string, string][] {
  const was = defaultChrome(D), now = defaultChrome(org);
  const e = escape;
  const strip = (label: string, publisher: string, standard: boolean) =>
    standard ? `<span aria-hidden="true">${e(label)}</span><span class="sr-only">${e(publisher)}</span>` : `<span>${e(label)}</span>`;
  const link = now.footer.involvedLinks[2];
  const edition = (label: string) => `<span class="masthead-edition" data-chrome="edition">${e(label)}</span>`;
  const archive = 'Explore news, voices and stories of faith';
  const out: [string, string][] = [
    [edition(was.header.edition), now.header.edition ? edition(now.header.edition) : ''],
    [fromAcross(archive, D), e(fromAcross(archive, org))],
    [strip(was.header.stripText, D.publisher, true), strip(now.header.stripText, org.publisher, now.header.stripText === was.header.stripText)],
    [`data-chrome-link="topline">${was.header.topLineLinkLabel} `, `data-chrome-link="topline">${e(now.header.topLineLinkLabel)} `],
    [`${was.footer.intro.split(' A publication')[0]} A publication`, `${e(now.footer.intro.split(' A publication')[0])} A publication`],
    [`href="${D.publisherUrl}"`, `href="${e(org.publisherUrl)}"`],
    [`>${was.footer.involvedLinks[2].label}</a>`, `>${e(link.label)}</a>`],
    [D.description, e(org.description)],
    [D.publisher, e(org.publisher)],
    [D.tagline, e(org.tagline)],
    [D.contactEmail, e(org.contactEmail)],
    [D.name, e(org.name)],
    // The submit form's example headline names a town in the default area, so another area gets one that names none.
    ['Des Moines church hosts', e(placeWords(org.areaServed === D.areaServed ? 'Des Moines church hosts' : 'Local church hosts', org))],
    ...[...builtInBlurbs(), ...PLACE_PHRASES].map((p): [string, string] => [p, e(placeWords(p, org))]),
  ];
  return out.filter(([from, to]) => from !== to);
}

export function stampOrganization(html: string, org: Organization): string {
  if (isDefaultOrganization(org)) return html;
  const map = new Map(replacements(org));
  const words = map.size ? new RegExp([...map.keys()].sort((a, b) => b.length - a.length).map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'g') : null;
  // One pass over the words, so a new name that contains the old one is not replaced twice. Scripts are left alone but
  // for the zone the submit form counts "today" in (usableZone() allows nothing that could leave the quotes).
  return html.split(/(<script\b[^>]*>[\s\S]*?<\/script>)/).map((part, i) =>
    i % 2 ? part.replaceAll(`timeZone: '${D.timeZone}'`, `timeZone: '${org.timeZone}'`) : words ? part.replace(words, (found) => map.get(found)!) : part).join('');
}
