// What issue #264 added to pages, taken out before a suite compares this build with an older release: the extra link
// preview tags, the breadcrumb, publisher and event data, and the story editor's "Search and sharing" group. Nothing else
// is removed; scripts/test-search-details.mjs looks at these themselves.
export function withoutSearchDetails(html) {
  const events = html.includes('"@type":"Event"');
  let out = html
    .replace(/<meta name="twitter:(?:title|description|image|image:alt)" content="[^"]*">/g, '')
    .replace(/<meta property="og:image:(?:width|height|alt)" content="[^"]*">/g, '')
    .replace(/<script type="application\/ld\+json">\{"@context":"https:\/\/schema\.org","@type":"(?:BreadcrumbList|Organization|Event)"(?:(?!<\/script>)[\s\S])*<\/script>/g, '')
    .replace(/<details class="ed-group" data-group="search"(?:(?!<\/details>)[\s\S])*<\/details>/g, '');
  // An event with a date and a real place is now described as an Event instead of a NewsArticle. This build's page is told
  // by its Event block; the older one's by the same details as readers see them (the suites' only events without a place
  // are "Zoom"). Any other story whose article data went missing is still noticed.
  const place = /<aside id="announcement-details"[^>]*aria-label="Event details"(?:(?!<\/aside>)[\s\S])*<strong>When:<\/strong>(?:(?!<\/aside>)[\s\S])*<strong>Where:<\/strong> ([^<]*)/.exec(html)?.[1];
  if (events || (place && !/zoom|online/i.test(place))) out = out.replace(/<script type="application\/ld\+json">\{"@context":"https:\/\/schema\.org","@type":"NewsArticle"(?:(?!<\/script>)[\s\S])*<\/script>/g, '');
  return out;
}
