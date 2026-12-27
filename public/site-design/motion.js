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

  /* What the reader is doing with the pointer: a pressed word or block stays where it is until the press is over. */
  let pressed = null, byPointer = false, letGo = 0;
  const onRelease = new Set();
  const released = (wait) => { clearTimeout(letGo); letGo = setTimeout(() => { letGo = 0; pressed = null; for (const run of [...onRelease]) run(); }, wait); };
  addEventListener('pointerdown', (e) => { clearTimeout(letGo); letGo = 0; pressed = e.target; byPointer = true; }, true);
  // The click comes just after the release (a little later by touch), so the release waits for it.
  addEventListener('click', () => { if (pressed) released(0); }, true);
  for (const type of ['pointerup', 'pointercancel', 'dragend']) addEventListener(type, () => { if (pressed) released(350); }, true);
  addEventListener('pointermove', (e) => { if (pressed && !e.buttons && !letGo) released(350); }, true); // released outside the window; further moves don't put it off
  addEventListener('keydown', () => { byPointer = false; }, true);

  // Languages written without spaces between words have no words to show one by one.
  const NO_SPACES = /[\u0E00-\u0EFF\u1000-\u109F\u1780-\u17FF\u3040-\u30FF\u3400-\u9FFF\uF900-\uFAFF]/;

  function headline() {
    const found = Array.from(document.querySelectorAll('main h1:not(.sr-only), main .featured-copy h2, main .card.lead h2'))
      .filter((h) => { const box = h.getBoundingClientRect(); return box.height > 0 && box.top < innerHeight && !NO_SPACES.test(h.textContent); }).slice(0, 2);
    for (const heading of found) {
      let i = 0;
      const texts = [];
      const walker = document.createTreeWalker(heading, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) texts.push(walker.currentNode);
      for (const text of texts) {
        const out = document.createDocumentFragment();
        for (const part of text.data.split(/(\s+)/)) {
          if (!part || /^\s+$/.test(part)) { out.append(part); continue; }
          // An ordinary inline span: it only fades, so every line breaks exactly where it did.
          const span = document.createElement('span');
          span.className = 'mo-word';
          span.style.setProperty('--i', String(Math.min(i++, 14)));
          span.textContent = part;
          out.append(span);
        }
        text.replaceWith(out);
      }
      const all = Array.from(heading.querySelectorAll('.mo-word'));
      if (!all.length) continue;
      const selected = () => { const s = getSelection(); return !!s && !s.isCollapsed && s.rangeCount > 0 && s.getRangeAt(0).intersectsNode(heading); };
      // Taken off again word by word, never while the pointer is down or the reader has some of it selected.
      let over = false;
      const tidy = () => {
        if (over) return;
        if (pressed || selected()) { setTimeout(tidy, 400); return; }
        over = true;
        for (const span of all) if (span.isConnected) span.replaceWith(...span.childNodes);
        heading.normalize();
      };
      // A press anywhere shows every word at once; the spans stay until it is over.
      addEventListener('pointerdown', () => { heading.classList.add('mo-said'); setTimeout(tidy, 400); }, { once: true, capture: true });
      all[all.length - 1].addEventListener('animationend', tidy);
      setTimeout(tidy, 2000);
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
    // A block the reader is pressing stays put until the press is over, or the link would slide out from under the pointer.
    // At this exact moment: a plain pause() only takes hold a frame later.
    const hold = (animation) => { const now = animation.currentTime; animation.pause(); animation.currentTime = now; };
    const touches = (animation) => !!pressed && (animation.effect.target.contains(pressed) || pressed.contains(animation.effect.target));
    const release = (el) => {
      for (const [mover, wait] of waiting.get(el) || []) { if (wait) wait.cancel(); mover.removeAttribute('data-motion'); }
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
        // Only what has just come over the edge fades: something already well on screen (after a jump) never dims.
        const near = (entry.rootBounds ? entry.rootBounds.bottom : innerHeight) - entry.boundingClientRect.top < 120;
        if (!near && !from) continue;
        const delay = at++ * 90;
        for (const mover of movers(el)) {
          mover.setAttribute('data-motion', '');
          // Faint at first, never invisible.
          const start = enter === 'fade' ? 0.15 : near ? 0.35 : 1;
          const animation = mover.animate([{ transform: from || 'none', opacity: start }, { transform: 'none', opacity: 1 }], { duration, delay, easing, fill: 'backwards' });
          running.add(animation);
          if (touches(animation)) hold(animation);
          const over = () => { running.delete(animation); mover.removeAttribute('data-motion'); };
          animation.finished.then(over, over);
        }
      }
    }, { rootMargin: '0px 0px -40px 0px' });
    for (const el of below) {
      const held = movers(el).map((mover) => {
        if (!from) return [mover, null];
        const wait = mover.animate([{ transform: from }, { transform: from }], { duration: 1, fill: 'both' });
        wait.pause();
        mover.setAttribute('data-motion', '');
        return [mover, wait];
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
    addEventListener('pointerdown', () => { for (const animation of running) if (touches(animation)) hold(animation); }, true);
    onRelease.add(() => { for (const animation of running) if (animation.playState === 'paused') animation.play(); });
    // Keyboard focus is shown in place at once, never on a waiting or moving item. Focus from a press is left alone.
    document.addEventListener('focusin', (event) => {
      if (byPointer || !event.target.matches(':focus-visible')) return;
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
