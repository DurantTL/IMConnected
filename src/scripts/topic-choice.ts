// The editor's "Topics and series" group (issue #190): at most five topics can be ticked, and after each save the boxes
// remember what was stored (so the next change is measured from it) and say what the server said.
const form = document.getElementById('draft-form');
const topics = document.querySelector<HTMLFieldSetElement>('[data-topics]');
const series = document.querySelector<HTMLFieldSetElement>('[data-series]');
const note = (box: HTMLElement, selector: string) => box.querySelector<HTMLElement>(selector)!;
const say = (el: HTMLElement, text: string) => { if (el.textContent !== text) el.textContent = text; };

if (topics) {
  const boxes = () => Array.from(topics.querySelectorAll<HTMLInputElement>('input[name="topic"]'));
  const was = topics.querySelector<HTMLInputElement>('input[name="topicsWas"]')!;
  const max = Number(topics.dataset.max);
  const limit = () => {
    const full = boxes().filter((b) => b.checked).length >= max;
    for (const b of boxes()) b.disabled = full && !b.checked;
  };
  let kept = '';
  topics.addEventListener('change', () => { kept = ''; limit(); });
  limit();
  form?.addEventListener('editor:topics', (e) => {
    const s = (e as CustomEvent<{ offered: string[]; note: string; posted: string[]; refused?: boolean }>).detail;
    if (s.refused) {
      // Back to what is stored, unless the ticks changed while the save was on its way.
      if (boxes().filter((b) => b.checked).map((b) => b.value).join() === s.posted.join()) for (const b of boxes()) b.checked = s.offered.includes(b.value);
      was.value = s.offered.join(',');
      kept = s.note;
    } else was.value = s.posted.join(',');
    limit();
    say(note(topics, '[data-topics-note]'), kept || s.note);
  });
}

if (series) {
  const menu = series.querySelector<HTMLSelectElement>('select[name="series"]')!;
  const part = series.querySelector<HTMLInputElement>('input[name="seriesPart"]')!;
  const was = series.querySelector<HTMLInputElement>('input[name="seriesWas"]')!;
  const partWas = series.querySelector<HTMLInputElement>('input[name="seriesPartWas"]')!;
  let kept = '';
  for (const el of [menu, part]) el.addEventListener('input', () => { kept = ''; });
  menu.addEventListener('change', () => { if (!menu.value) part.value = ''; }); // no series, so no part number
  form?.addEventListener('editor:series', (e) => {
    const s = (e as CustomEvent<{ offered: string; part: string; note: string; posted: string | null; postedPart: string | null; refused?: boolean }>).detail;
    // Untouched since the save was sent: show what is stored (a blank part gets its number).
    if (menu.value === (s.posted ?? '') && part.value === (s.postedPart ?? '')) {
      menu.value = s.offered;
      part.value = s.part;
    }
    was.value = s.offered;
    partWas.value = s.part;
    if (s.refused) kept = s.note;
    say(note(series, '[data-series-note]'), kept || s.note);
  });
}
