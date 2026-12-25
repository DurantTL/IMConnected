// The story editor's and story renderers' messages, said about a page (issue #189). Pure; used on the server and in the page
// editor. Only for the site's own fixed messages, never for anything a person typed.
export const pageWords = (message: string): string =>
  message.replace(/\b([Ss])tory\b/g, (_m, s: string) => (s === 'S' ? 'Page' : 'page')).replace(/\bstories\b/g, 'pages');

/** The names the renderers give a gallery and an unnamed photo link on a page. */
export const PAGE_LABELS = { gallery: 'Photo gallery', enlarge: 'Enlarge photo' };
