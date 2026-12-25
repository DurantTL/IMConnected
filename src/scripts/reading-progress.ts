// A thin bar at the top of the window showing how far through the article text the reader is (issue #198).
// Decorative (aria-hidden) and only for longer stories: at least a "2 min read" and a text at least two windows
// tall. Where the browser has scroll-driven animations the bar follows the text with no script per scroll;
// elsewhere a passive scroll listener sets the same transform once a frame. Hidden with reduced motion (it is
// movement, and the scrollbar already says where the reader is), in print, and while the focused control is
// under it. Never under /admin.
function init(): void {
  if (/^\/admin(\/|$)/.test(location.pathname)) return;
  const text = document.querySelector<HTMLElement>('.article #article-body');
  const minutes = parseInt(document.querySelector('.article-reading span')?.textContent ?? '', 10);
  if (!text || !(minutes >= 2) || typeof ResizeObserver !== 'function') return;

  const bar = document.createElement('div');
  bar.className = 'reading-progress';
  bar.setAttribute('aria-hidden', 'true');
  bar.hidden = true;
  const fill = document.createElement('span');
  bar.append(fill);
  const native = CSS.supports('animation-timeline: view()') && CSS.supports('timeline-scope: --a');
  if (native) bar.classList.add('is-native');
  document.body.append(bar);

  let frame = 0;
  const update = () => {
    frame = 0;
    if (bar.hidden) return;
    // Never over a focused control: a few pixels at the very top belong to it while it is there.
    const focused = document.activeElement;
    let covering = false;
    if (focused && focused !== document.body) {
      const box = focused.getBoundingClientRect();
      covering = box.height > 0 && box.height < innerHeight / 2 && box.top < 9 && box.bottom > -6;
    }
    bar.classList.toggle('is-covering', covering);
    if (native) return;
    const box = text.getBoundingClientRect();
    const done = Math.min(1, Math.max(0, -box.top / (box.height - innerHeight)));
    fill.style.transform = `scaleX(${done})`;
  };
  const later = () => { frame ||= requestAnimationFrame(update); };
  const measure = () => {
    const long = text.offsetHeight >= 2 * innerHeight;
    bar.hidden = !long;
    later();
  };
  new ResizeObserver(measure).observe(text);
  addEventListener('resize', measure);
  addEventListener('scroll', later, { passive: true });
  document.addEventListener('focusin', later);
  document.addEventListener('focusout', later);
}

init();
