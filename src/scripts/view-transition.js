// Issue #197: carries a story card's photo into the story's opening photo during the browser's own page
// cross-fade (and back again). Inlined into the head of public pages only (Base.astro), because
// `pagereveal` fires before deferred scripts. It only names one frame per page for the length of one
// transition; without it, or without browser support, the plain cross-fade (or a plain load) remains.
(() => {
  // Back, forward and reload restore the reader's place: the Feature photo does not settle again (story-design.css).
  try {
    const navigation = performance.getEntriesByType('navigation')[0];
    if (navigation && navigation.type !== 'navigate') document.documentElement.classList.add('imc-return');
  } catch { /* it settles again, nothing else */ }
  const NAME = 'story-photo';
  const KEY = 'imc.vt';
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const STORY = /^\/stories\/[^/]+\/?$/;
  const clean = (path) => path.replace(/\/+$/, '') || '/';
  const pathOf = (url) => { try { const u = new URL(url, location.href); return u.origin === location.origin ? clean(u.pathname) : ''; } catch { return ''; } };
  let named = null;
  let active = null;
  let clicked = null;

  let header = null;
  const clear = () => {
    if (named) { named.style.viewTransitionName = ''; named = null; }
    if (header) { header.style.viewTransitionName = ''; header = null; }
  };
  // A header scrolled out of view takes part in the ordinary cross-fade instead of staying put.
  const placeHeader = (transition) => {
    const element = document.querySelector('.site-header');
    if (!element || element.getBoundingClientRect().bottom > 0) return;
    element.style.viewTransitionName = 'none';
    header = element;
    transition.finished.then(clear, clear);
  };
  // On screen enough (a photo mostly below the fold would slide off the edge), cropped to fill (a whole-photo frame or flyer would change shape and jump), and not broken.
  // An image still arriving from the cache is fine: the new page's side of a transition is live.
  const usable = (img, frame) => {
    const box = frame.getBoundingClientRect();
    const seen = Math.min(box.bottom, innerHeight) - Math.max(box.top, 0);
    return !(img.complete && !img.naturalWidth) && box.width > 0 && box.height > 0 && seen >= box.height / 4
      && box.right > 0 && box.left < innerWidth && !frame.closest('[data-fit="contain"], .story-flyer') && getComputedStyle(img).objectFit !== 'contain';
  };
  const found = (img, frame) => ({ img, frame, src: img.getAttribute('src'), ratio: frame.getBoundingClientRect().width / frame.getBoundingClientRect().height });
  // A card (or the featured panel) linking to `story`: the one just clicked, else the first one on screen.
  const card = (story, src) => {
    const links = Array.from(document.querySelectorAll('a.card[href], a.featured-link[href]'));
    if (clicked && links.includes(clicked)) links.unshift(clicked);
    for (const link of links) {
      if (pathOf(link.href) !== story) continue;
      const frame = link.querySelector('.media');
      const img = frame && frame.querySelector('img');
      if (img && (!src || img.getAttribute('src') === src) && usable(img, frame)) return found(img, frame);
    }
    return null;
  };
  // The story page's opening photo.
  const lead = (src) => {
    for (const img of document.querySelectorAll('.article > figure img')) {
      const frame = img.parentElement.tagName === 'A' ? img.parentElement : img;
      if ((!src || img.getAttribute('src') === src) && usable(img, frame)) return found(img, frame);
    }
    return null;
  };
  const done = (transition) => { const over = () => { if (active === transition) active = null; }; transition.finished.then(over, over); };
  const name = (target, transition) => {
    target.frame.style.viewTransitionName = NAME;
    named = target.frame;
    transition.finished.then(clear, clear);
  };

  document.addEventListener('click', (event) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    clicked = event.target instanceof Element ? event.target.closest('a[href]') : null;
  }, true);

  addEventListener('pageswap', (event) => {
    clear();
    try {
      sessionStorage.removeItem(KEY);
      const transition = event.viewTransition;
      if (!transition || !event.activation) return;
      if (reduce.matches) { transition.skipTransition(); return; }
      active = transition;
      placeHeader(transition);
      const to = pathOf(event.activation.entry.url);
      const from = clean(location.pathname);
      let story = '';
      let source = null;
      if (STORY.test(to)) { source = card(to); story = to; }
      if (!source && STORY.test(from)) { source = lead(); story = from; }
      if (!source) return;
      name(source, transition);
      sessionStorage.setItem(KEY, JSON.stringify({ to, from, story, src: source.src, ratio: source.ratio, at: Date.now() }));
    } catch { /* the cross-fade alone is fine */ }
  });

  // A press late in the change ends it at once. An earlier one does nothing: the reader may still be aiming
  // at the old page. No press is ever passed on to the new page's controls.
  let revealed = 0;
  addEventListener('pointerdown', () => {
    if (!active || performance.now() - revealed < 150) return;
    active.skipTransition();
    active = null;
  }, true);

  addEventListener('pagereveal', (event) => {
    clear();
    active = null;
    revealed = performance.now();
    try {
      const transition = event.viewTransition;
      const sent = JSON.parse(sessionStorage.getItem(KEY) || 'null');
      sessionStorage.removeItem(KEY);
      if (!transition) return;
      if (reduce.matches) { transition.skipTransition(); return; }
      active = transition;
      done(transition);
      placeHeader(transition);
      if (!sent || sent.to !== clean(location.pathname) || Date.now() - sent.at > 10000) return;
      const target = sent.story === sent.to ? lead(sent.src) : card(sent.story, sent.src);
      // Very different shapes (a square thumbnail into a wide photo) would look wrong: cross-fade only.
      if (target && Math.max(target.ratio, sent.ratio) / Math.min(target.ratio, sent.ratio) <= 1.35) name(target, transition);
    } catch { /* the cross-fade alone is fine */ }
  });

  reduce.addEventListener('change', () => { if (reduce.matches && active) { active.skipTransition(); clear(); } });
})();
