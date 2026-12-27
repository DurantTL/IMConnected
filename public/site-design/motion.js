// Motion choices (issue #283): loaded only when something differs from "As it is today", before the site's own scripts.
// Without it (no JavaScript, or a failed load) every page is complete and still: nothing is hidden waiting for this file.
(() => {
  const root = document.documentElement;
  const real = window.matchMedia.bind(window);
  const reduce = real('(prefers-reduced-motion: reduce)');
  if (root.hasAttribute('data-mo-still')) {
    // A still page: the site's own scripts behave as they do for a reader who asked for less motion.
    window.matchMedia = (query) => {
      if (!/prefers-reduced-motion/.test(query)) return real(query);
      return real(/no-preference/.test(query) ? 'not all' : 'all');
    };
  }
  // iOS Safari only applies :active styles when a touch listener exists.
  document.addEventListener('touchstart', () => {}, { passive: true });

  const enter = root.getAttribute('data-mo-enter');
  const words = root.hasAttribute('data-mo-words');
  if (root.hasAttribute('data-mo-still') || (!words && (!enter || enter === 'none'))) return;

  const TARGETS = '[data-reveal], .block-head, .home-news-heading, .home-part, .topic-directory, section[aria-labelledby=featured-title], .area-col, .cta, .board-card, .issue-block-head, #article-body .story-pullquote, #article-body .story-factbox, #article-body .story-timeline li';
  const FROM = { fade: '', rise: 'translateY(40px)', slide: 'translateX(-40px)', grow: 'scale(.92)' };
  const STILL_HERE = () => !reduce.matches && !document.hidden;

  /** Once per page view: going back, forward or reloading restores the reader's place, so nothing replays. */
  const fresh = () => { const n = performance.getEntriesByType('navigation')[0]; return !n || n.type === 'navigate'; };

  function headline() {
    const found = Array.from(document.querySelectorAll('main h1:not(.sr-only), main .featured-copy h2, main .card.lead h2'))
      .filter((h) => { const box = h.getBoundingClientRect(); return box.height > 0 && box.top < innerHeight; }).slice(0, 2);
    for (const heading of found) {
      const before = Array.from(heading.childNodes).map((n) => n.cloneNode(true));
      let i = 0;
      const texts = [];
      const walker = document.createTreeWalker(heading, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) texts.push(walker.currentNode);
      for (const text of texts) {
        const parts = text.data.split(/(\s+)/);
        const out = document.createDocumentFragment();
        for (const part of parts) {
          if (!part || /^\s+$/.test(part)) { out.append(part); continue; }
          const span = document.createElement('span');
          span.className = 'mo-word';
          span.style.setProperty('--i', String(Math.min(i++, 14)));
          span.textContent = part;
          out.append(span);
        }
        text.replaceWith(out);
      }
      const last = heading.querySelectorAll('.mo-word');
      if (!last.length) continue;
      let done = false;
      const restore = () => { if (done) return; done = true; heading.replaceChildren(...before); };
      last[last.length - 1].addEventListener('animationend', restore);
      setTimeout(restore, 2000);
      addEventListener('beforeprint', restore);
    }
  }

  function entrances() {
    if (!enter || !(enter in FROM) || typeof IntersectionObserver !== 'function' || typeof Element.prototype.animate !== 'function') return;
    const all = Array.from(document.querySelectorAll(`main :is(${TARGETS})`));
    const below = all.filter((el) => !all.some((other) => other !== el && other.contains(el)))
      .filter((el) => { const box = el.getBoundingClientRect(); return box.height > 0 && box.top >= innerHeight; });
    if (!below.length) return;
    const easing = getComputedStyle(root).getPropertyValue('--ease-out').trim() || 'ease-out';
    const duration = enter === 'grow' ? 900 : 700;
    const from = FROM[enter];
    // What takes a click is never moved: a link or button lets what is inside it move instead.
    const movers = (el) => (el.matches('a, button, summary') ? Array.from(el.children) : [el]);
    const waiting = new Map();
    const running = new Set();
    const release = (el) => {
      for (const [mover, hold] of waiting.get(el) || []) { if (hold) hold.cancel(); mover.removeAttribute('data-motion'); }
      waiting.delete(el);
    };
    const observer = new IntersectionObserver((entries) => {
      let at = 0;
      for (const entry of entries) {
        if (!entry.isIntersecting || !waiting.has(entry.target)) continue;
        const el = entry.target;
        observer.unobserve(el);
        release(el);
        if (!STILL_HERE() || at >= 5) continue;
        const delay = at++ * 90;
        const near = (entry.rootBounds ? entry.rootBounds.bottom : innerHeight) - entry.boundingClientRect.top < 120;
        for (const mover of movers(el)) {
          mover.setAttribute('data-motion', '');
          // Fading starts faint but never invisible; other ways fade only what has just come over the edge.
          const start = enter === 'fade' ? 0.15 : near ? 0.35 : 1;
          const animation = mover.animate([{ transform: from || 'none', opacity: start }, { transform: 'none', opacity: 1 }], { duration, delay, easing, fill: 'backwards' });
          running.add(animation);
          const over = () => { running.delete(animation); mover.removeAttribute('data-motion'); };
          animation.finished.then(over, over);
        }
      }
    }, { rootMargin: '0px 0px -40px 0px' });
    for (const el of below) {
      const held = movers(el).map((mover) => {
        if (!from) return [mover, null];
        const hold = mover.animate([{ transform: from }, { transform: from }], { duration: 1, fill: 'both' });
        hold.pause();
        mover.setAttribute('data-motion', '');
        return [mover, hold];
      });
      waiting.set(el, held);
      observer.observe(el);
    }
    const stop = () => {
      observer.disconnect();
      for (const el of Array.from(waiting.keys())) release(el);
      for (const animation of running) animation.cancel();
      running.clear();
    };
    reduce.addEventListener('change', () => { if (reduce.matches) stop(); });
    addEventListener('beforeprint', stop);
    document.addEventListener('visibilitychange', () => { if (document.hidden) for (const animation of running) animation.finish(); });
    // Keyboard focus is shown in place at once, never on a waiting or moving item.
    document.addEventListener('focusin', (event) => {
      for (const el of Array.from(waiting.keys())) if (el.contains(event.target)) { observer.unobserve(el); release(el); }
      for (const animation of running) if (animation.effect.target.contains(event.target) || event.target.contains(animation.effect.target)) animation.finish();
    });
  }

  function start() {
    if (!STILL_HERE() || !fresh()) return;
    if (words) headline();
    entrances();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
