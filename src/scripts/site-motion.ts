// Entrances for blocks below the first screen (issue #197). Content is never hidden waiting for this script:
// the server HTML and CSS show everything, and only items still below the fold when the script starts are
// moved down a little (never faded while they wait), then rise into place once as they are scrolled to.
// Reduced motion (checked live), printing and hidden tabs end all of it.
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
const TARGETS = '[data-reveal], .block-head, .home-news-heading, .topic-directory, section[aria-labelledby=featured-title], .area-col, .cta, .board-card, .issue-block-head';
// A story's pull quotes, fact boxes and timeline entries (issue #198); never ordinary text or questions and answers.
const MODULES = '#article-body .story-pullquote, #article-body .story-factbox, #article-body .story-timeline li';
const RISE = 'translateY(16px)';
const STAGGER_MS = 60;
const STAGGERED = 5; // at most this many items of one batch are staggered; the rest just appear in place

// iOS Safari only applies :active styles when a touch listener exists.
document.addEventListener('touchstart', () => {}, { passive: true });

function start(): void {
  if (reduceMotion.matches || document.hidden || typeof IntersectionObserver !== 'function' || typeof Element.prototype.animate !== 'function') return;
  // Once per page view: going back, forward or reloading restores the reader's place, so nothing replays.
  const navigation = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
  if (navigation && navigation.type !== 'navigate') return;

  const targets = /^\/admin(\/|$)/.test(location.pathname) ? TARGETS : `${TARGETS}, ${MODULES}`;
  const all = Array.from(document.querySelectorAll<HTMLElement>(`main :is(${targets})`));
  const below = all.filter((el) => !all.some((other) => other !== el && other.contains(el)))
    .filter((el) => { const box = el.getBoundingClientRect(); return box.height > 0 && box.top >= innerHeight; });
  if (!below.length) return;

  const tokens = getComputedStyle(document.documentElement);
  const enter = tokens.getPropertyValue('--dur-enter').trim(); // the built CSS may write 600ms as .6s
  const duration = (parseFloat(enter) || 0.6) * (enter.endsWith('ms') ? 1 : 1000);
  const easing = tokens.getPropertyValue('--ease-out').trim() || 'ease-out';
  const holds = new Map<Element, Animation>();
  const running = new Map<Element, Animation>();
  const release = (el: Element) => {
    holds.get(el)?.cancel();
    holds.delete(el);
    el.removeAttribute('data-motion');
  };

  const observer = new IntersectionObserver((entries) => {
    let at = 0;
    for (const entry of entries) {
      if (!entry.isIntersecting || !holds.has(entry.target)) continue;
      const el = entry.target;
      observer.unobserve(el);
      release(el);
      if (reduceMotion.matches || document.hidden || at >= STAGGERED) continue;
      el.setAttribute('data-motion', '');
      // Fade only what has just come over the edge: something already well in view (after a jump) never dims.
      const edge = entry.rootBounds?.bottom ?? innerHeight;
      const from = edge - entry.boundingClientRect.top < 80 ? 0.7 : 1;
      const animation = el.animate([{ transform: RISE, opacity: from }, { transform: 'none', opacity: 1 }], { duration, delay: at++ * STAGGER_MS, easing, fill: 'backwards' });
      running.set(el, animation);
      const done = () => { running.delete(el); el.removeAttribute('data-motion'); };
      animation.finished.then(done, done);
    }
  });

  for (const el of below) {
    const hold = el.animate([{ transform: RISE }, { transform: RISE }], { duration: 1, fill: 'both' });
    hold.pause();
    holds.set(el, hold);
    el.setAttribute('data-motion', '');
    observer.observe(el);
  }

  const stop = () => {
    observer.disconnect();
    for (const el of Array.from(holds.keys())) release(el);
    for (const animation of running.values()) animation.cancel();
    running.clear();
  };
  reduceMotion.addEventListener('change', () => { if (reduceMotion.matches) stop(); });
  window.addEventListener('beforeprint', stop);
  document.addEventListener('visibilitychange', () => { if (document.hidden) for (const animation of running.values()) animation.finish(); });
  // A block being pressed stays where it is until the click, or its link would slide out from under the pointer.
  let pressed: Node | null = null, byPointer = false, letGo = 0;
  const released = (wait: number) => { clearTimeout(letGo); letGo = window.setTimeout(() => { letGo = 0; pressed = null; for (const animation of running.values()) if (animation.playState === 'paused') animation.play(); }, wait); };
  addEventListener('pointerdown', (event) => { clearTimeout(letGo); letGo = 0; pressed = event.target as Node; byPointer = true; for (const [el, animation] of running) if (el.contains(pressed)) { const now = animation.currentTime; animation.pause(); animation.currentTime = now; } }, true); // set again, as pause() alone takes hold a frame later
  addEventListener('click', () => { if (pressed) released(0); }, true);
  for (const type of ['pointerup', 'pointercancel', 'dragend']) addEventListener(type, () => { if (pressed) released(350); }, true);
  addEventListener('pointermove', (event) => { if (pressed && !event.buttons && !letGo) released(350); }, true); // released outside the window; further moves don't put it off
  addEventListener('keydown', () => { byPointer = false; }, true);
  // Keyboard focus is shown in place at once, never on a waiting or moving item. Focus from a press is left alone.
  document.addEventListener('focusin', (event) => {
    const target = event.target as Element;
    if (byPointer || !target.matches(':focus-visible')) return;
    for (const el of holds.keys()) if (el.contains(target)) { observer.unobserve(el); release(el); }
    for (const [el, animation] of running) if (el.contains(target)) animation.finish();
  });
}
// Never ahead of the first paint: measuring the page and holding blocks would delay it on a slow phone.
// Only blocks below the first screen are touched, so setting them up a moment later shows nothing.
requestAnimationFrame(() => setTimeout(start));
