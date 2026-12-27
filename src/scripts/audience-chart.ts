// Audience (issue #279): reading one day off the chart, with a pointer or with the arrow keys. The page is complete
// without it: the table holds every day.
for (const figure of document.querySelectorAll<HTMLElement>('.au-chart')) {
  const plot = figure.querySelector<HTMLElement>('.au-plot')!;
  const cross = figure.querySelector<HTMLElement>('.au-cross')!;
  const out = figure.parentElement!.querySelector<HTMLElement>('.au-read')!;
  const points = JSON.parse(figure.dataset.points || '[]') as [string, number | null][];
  if (!points.length) continue;
  let at = points.length - 1;
  const show = (i: number): void => {
    at = Math.max(0, Math.min(points.length - 1, i));
    const [day, views] = points[at];
    cross.hidden = false;
    cross.style.left = `${points.length > 1 ? (at / (points.length - 1)) * 100 : 50}%`;
    cross.style.setProperty('--au-y', `${(196 - ((views ?? 0) / Number(figure.dataset.max)) * 192) / 2}%`);
    cross.classList.toggle('au-off', views === null);
    out.textContent = views === null ? `${day}: not counted` : `${day}: ${views.toLocaleString('en-US')} ${views === 1 ? 'page view' : 'page views'}${at === points.length - 1 ? ' so far' : ''}`;
  };
  const from = (e: PointerEvent): void => {
    const box = plot.getBoundingClientRect();
    show(Math.round(((e.clientX - box.left) / box.width) * (points.length - 1)));
  };
  plot.tabIndex = 0;
  plot.setAttribute('role', 'group');
  plot.setAttribute('aria-label', 'Chart of page views. Left and right arrows read each day.');
  plot.addEventListener('pointermove', from);
  plot.addEventListener('pointerdown', from);
  plot.addEventListener('focus', () => show(at));
  plot.addEventListener('keydown', (e) => {
    const move = { ArrowLeft: -1, ArrowRight: 1, PageDown: -7, PageUp: 7 }[e.key];
    if (move !== undefined) show(at + move);
    else if (e.key === 'Home') show(0);
    else if (e.key === 'End') show(points.length - 1);
    else return;
    e.preventDefault();
  });
}
