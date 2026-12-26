// Inlined into story pages that have audio (issue #257), and only those. One thing plays at a time ("Listen to this story"
// and videos included), and while a recording plays, or is paused part way, out of sight, a small bar holds its controls.
(() => {
  const players = [...document.querySelectorAll('[data-audio-module] audio')];
  if (!players.length) return;
  const root = document.documentElement;
  const bar = document.createElement('div');
  bar.className = 'audio-bar';
  bar.hidden = true;
  bar.setAttribute('role', 'region');
  bar.setAttribute('aria-label', 'Audio player');
  const title = document.createElement('p');
  title.className = 'audio-bar-title';
  const button = (text, label, act) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = text;
    if (label) b.setAttribute('aria-label', label);
    b.addEventListener('click', act);
    return b;
  };
  let current = null, last = null;
  const away = new Set();
  const play = button('Pause', '', () => { if (current.paused) current.play().catch(() => {}); else current.pause(); });
  const back = button('Back 15s', 'Back 15 seconds', () => { current.currentTime = Math.max(0, current.currentTime - 15); });
  const close = button('Close', 'Close the audio player', () => { current.pause(); current = null; show(); });
  bar.append(title, play, back, close);
  document.body.append(bar);

  function show() {
    const on = !!current && away.has(current);
    if (current) {
      title.textContent = current.closest('[data-audio-module]').dataset.audioTitle;
      play.textContent = current.paused ? 'Play' : 'Pause';
    }
    if (bar.hidden === !on) return;
    const held = bar.contains(document.activeElement);
    bar.hidden = !on;
    root.style.scrollPaddingBottom = on ? `${bar.offsetHeight + 8}px` : '';
    document.body.style.paddingBottom = on ? `${bar.offsetHeight}px` : '';
    if (on) uncover(document.activeElement);
    else if (held) (current ?? last ?? players[0]).focus({ preventScroll: true });
  }
  // Nothing that has the focus stays behind the bar.
  function uncover(el) {
    if (bar.hidden || !el || el === document.body || bar.contains(el) || !el.matches(':focus-visible')) return;
    const hidden = el.getBoundingClientRect().bottom - bar.getBoundingClientRect().top;
    if (hidden > 0) window.scrollBy(0, hidden + 8);
  }
  document.addEventListener('focusin', (e) => uncover(e.target));

  const stopListening = () => document.querySelector('[data-listen-stop]:not([hidden])')?.click();
  const pauseAll = (except) => { for (const p of players) if (p !== except) p.pause(); };
  for (const player of players) {
    player.addEventListener('play', () => { current = last = player; pauseAll(player); stopListening(); show(); });
    player.addEventListener('pause', show);
    player.addEventListener('ended', () => { if (current === player) current = null; show(); });
    new IntersectionObserver((entries) => {
      if (entries.at(-1).isIntersecting) away.delete(player); else away.add(player);
      show();
    }).observe(player);
  }
  // Starting the reading voice or a video pauses the recording.
  document.addEventListener('click', (e) => { if (e.target.closest?.('[data-listen-start], [data-listen-pause], [data-listen-try], [data-load-video]')) pauseAll(); }, true);
  window.addEventListener('beforeprint', () => { for (const d of document.querySelectorAll('.story-audio-transcript')) d.open = true; });
})();
