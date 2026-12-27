// Issue #283 changed one script on public pages: the entrance movement of src/scripts/site-motion.ts (a pressed block holds
// still until it is let go, and only keyboard focus ends its rise early). Before a suite compares this build with an older
// release, that one inline script becomes a marker on both sides. Its place, its number and everything else on the page
// must still be the same: any other script, a second copy or a missing one is noticed.
const ENTRANCE = /<script type="module">(?:(?!<\/script>)[\s\S])*?\[data-reveal\], \.block-head, \.home-news-heading, \.topic-directory, section\[aria-labelledby=featured-title\](?:(?!<\/script>)[\s\S])*?requestAnimationFrame\(\(\)\s*=>\s*setTimeout\([\w$]+\)\);?\s*<\/script>/g;
export function withoutEntranceScript(html) {
  let found = 0;
  return html.replace(ENTRANCE, () => (++found === 1 ? '<!-- the entrance script -->' : '<!-- a second entrance script -->'));
}
