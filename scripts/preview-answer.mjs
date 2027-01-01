// The editor's preview (issue #347) is the whole story page. `doc` is all of it; `article` is the story itself, for checks
// about what the draft's own content put there (the page's header, footer and scripts are the site's).
export function previewData(status, text) {
  const ok = status === 200 && text.includes('id="article-body"');
  const from = text.indexOf('<article'), to = text.indexOf('</article>');
  return { ok, doc: ok ? text : '', article: ok ? text.slice(from, to) : '' };
}
export const previewAnswer = async (res) => previewData(res.status, await res.text());
