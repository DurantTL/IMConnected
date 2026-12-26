// Inlined into story pages that have an uploaded video (issue #258), and only those. One thing plays at a time (recordings and
// "Listen to this story" included). A silent loop starts by itself only while it is on screen, and never for a reader who asks
// for less motion or to save data; its button pauses it for good.
(() => {
  const videos = [...document.querySelectorAll('[data-clip-module] video')];
  if (!videos.length) return;
  const quiet = (p) => p.muted && p.hasAttribute('data-loop');
  const others = () => [...document.querySelectorAll('audio, video')];
  // Captions are turned on at the first Play, not in the markup: a default track is fetched before anyone presses Play.
  // Once only, so a reader who turns them off keeps them off.
  const captioned = new WeakSet();
  // Starting anything with sound stops everything else with sound. A muted loop is not in the way.
  document.addEventListener('play', (e) => {
    const track = e.target.textTracks?.[0];
    if (track && !captioned.has(e.target)) { captioned.add(e.target); track.mode = 'showing'; }
    if (quiet(e.target)) return;
    for (const p of others()) if (p !== e.target && !quiet(p)) p.pause();
    if (e.target.closest('[data-clip-module]')) document.querySelector('[data-listen-stop]:not([hidden])')?.click();
  }, true);
  document.addEventListener('click', (e) => {
    if (e.target.closest?.('[data-listen-start], [data-listen-pause], [data-listen-try], [data-load-video]')) for (const v of videos) if (!quiet(v)) v.pause();
  }, true);
  const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches || !!navigator.connection?.saveData;
  for (const v of videos) {
    if (!v.hasAttribute('data-loop')) continue;
    const button = v.parentElement.querySelector('.story-clip-pause');
    // `held`: the reader paused it (or asked for less), so it never starts by itself again.
    let held = still(), seen = false;
    const label = () => { button.textContent = v.paused ? 'Play video' : 'Pause video'; };
    const start = () => v.play().catch(() => {});
    button.hidden = false;
    button.addEventListener('click', () => { held = !v.paused; if (v.paused) start(); else v.pause(); });
    v.addEventListener('play', () => { held = false; label(); });
    v.addEventListener('pause', () => { if (seen) held = true; label(); }); // paused by the reader, not by scrolling away
    label();
    new IntersectionObserver((entries) => {
      seen = entries.at(-1).isIntersecting;
      if (!seen) { if (!v.paused) v.pause(); } else if (!held && !still()) start();
    }, { threshold: 0.25 }).observe(v);
    matchMedia('(prefers-reduced-motion: reduce)').addEventListener('change', () => { if (still()) v.pause(); else if (seen && !held) start(); });
  }
  window.addEventListener('beforeprint', () => { for (const d of document.querySelectorAll('.story-clip-transcript')) d.open = true; });
})();
