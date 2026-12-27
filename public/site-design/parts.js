// The parts a reader can use (issue #283): the sliding, turning and answering. Loaded only on a page that shows one, and
// all of them are set up at once, before a reader gets to them, so nothing on the page jumps later. The page is complete
// without this file. Nothing moves by itself.
(() => {
  const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  const make = (tag, cls, text) => { const el = document.createElement(tag); if (cls) el.className = cls; if (text !== undefined) el.textContent = text; return el; };
  const button = (words, run, cls) => { const b = make('button', cls ? `ip-btn ${cls}` : 'ip-btn', words); b.type = 'button'; b.addEventListener('click', run); return b; };
  // Kept focusable at the ends, so keyboard focus is never lost.
  const off = (b, is) => b.setAttribute('aria-disabled', String(is));
  const controls = (section, back, on) => { const bar = make('div', 'ip-controls'); const count = make('p', 'ip-count'); count.setAttribute('role', 'status'); bar.append(count, back, on); section.append(bar); return count; };
  /** Said by a screen reader, seen by nobody. */
  const quiet = (section) => { const p = make('p', 'sr-only'); p.setAttribute('role', 'status'); section.append(p); return (words) => { p.textContent = words; }; };
  const store = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* private window: asked again next time */ } }, drop: (k) => { try { localStorage.removeItem(k); } catch { /* nothing kept */ } } };
  /** A sideways swipe by touch or pen. */
  const swipe = (el, turn) => {
    let x = null, y = 0;
    el.addEventListener('pointerdown', (e) => { x = e.pointerType === 'mouse' ? null : e.clientX; y = e.clientY; });
    el.addEventListener('pointerup', (e) => { if (x === null) return; const dx = e.clientX - x; if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(e.clientY - y)) turn(dx < 0 ? 1 : -1); x = null; });
    el.addEventListener('pointercancel', () => { x = null; });
  };

  function slider(section) {
    const row = section.querySelector('[data-ip-row]');
    const items = [...row.children];
    let at = 0, aimed = -1;
    const left = (i) => items[i].offsetLeft - items[0].offsetLeft;
    const back = button('Previous', () => to(at - 1)), on = button('Next', () => to(at + 1));
    const count = controls(section, back, on);
    // How many are whole on the screen; one that only peeks in is not counted.
    const fit = () => { const step = items.length > 1 ? left(1) : 1; return Math.max(1, Math.min(items.length, Math.floor((row.clientWidth + step - items[0].offsetWidth) / step + .02))); };
    const last = () => items.length - fit();
    const show = () => {
      const many = fit(), end = Math.min(items.length, at + many);
      const words = many > 1 ? `Stories ${at + 1} to ${end} of ${items.length}` : `Story ${at + 1} of ${items.length}`;
      if (count.textContent !== words) count.textContent = words;
      off(back, at === 0);
      off(on, at >= last());
    };
    function to(i) {
      if (i < 0 || i > last()) return;
      at = aimed = i;
      row.scrollTo({ left: left(i), behavior: reduced() ? 'auto' : 'smooth' });
      show();
    }
    const atEnd = () => row.scrollLeft >= row.scrollWidth - row.clientWidth - 2;
    const settle = () => {
      if (aimed >= 0) { if (Math.abs(row.scrollLeft - left(aimed)) < 3 || atEnd()) aimed = -1; else return; }
      let best = 0;
      items.forEach((_, i) => { if (Math.abs(left(i) - row.scrollLeft) < Math.abs(left(best) - row.scrollLeft)) best = i; });
      at = atEnd() ? last() : Math.min(best, last());
      show();
    };
    row.addEventListener('scroll', settle, { passive: true });
    addEventListener('resize', () => { aimed = -1; settle(); });
    for (const type of ['pointerdown', 'wheel']) row.addEventListener(type, () => { aimed = -1; }, { passive: true });
    row.addEventListener('keydown', (e) => {
      if (e.target !== row || (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft')) return;
      e.preventDefault();
      to(at + (e.key === 'ArrowRight' ? 1 : -1));
    });
    show();
  }

  function flipbook(section) {
    const book = section.querySelector('[data-ip-book]');
    const pages = [...book.children];
    const wide = matchMedia('(min-width: 700px)');
    let spreads = [], at = 0;
    const back = button('Turn back', () => turn(-1)), on = button('Turn page', () => turn(1));
    const count = controls(section, back, on);
    back.after(count); // the place in the magazine stands between the two buttons, under the book
    function lay() {
      const first = spreads[at] ? spreads[at][0] : 0;
      // The cover and the last page stand alone; between them a wide screen shows two.
      spreads = [[0]];
      for (let i = 1; i < pages.length - 1; i += wide.matches ? 2 : 1) spreads.push(wide.matches && i + 1 < pages.length - 1 ? [i, i + 1] : [i]);
      spreads.push([pages.length - 1]);
      at = Math.max(0, spreads.findIndex((s) => s.includes(first)));
      show();
    }
    function show(way) {
      const open = spreads[at];
      if (book.contains(document.activeElement) && document.activeElement !== book) book.focus({ preventScroll: true });
      pages.forEach((page, i) => {
        page.classList.toggle('ip-off', !open.includes(i));
        page.classList.toggle('ip-alone', open.length === 1);
        page.classList.toggle('ip-right', open.length === 2 && open[1] === i);
        page.classList.remove('ip-turn-on', 'ip-turn-back');
      });
      if (way) { void book.offsetWidth; pages[way > 0 ? open[open.length - 1] : open[0]].classList.add(way > 0 ? 'ip-turn-on' : 'ip-turn-back'); }
      count.textContent = at === 0 ? 'Cover' : at === spreads.length - 1 ? 'Back page' : open.length === 2 ? `Pages ${open[0] + 1} and ${open[1] + 1} of ${pages.length}` : `Page ${open[0] + 1} of ${pages.length}`;
      off(back, at === 0);
      off(on, at === spreads.length - 1);
    }
    function turn(way) {
      if (at + way < 0 || at + way >= spreads.length) return;
      at += way;
      show(way);
    }
    book.classList.add('is-book');
    book.setAttribute('aria-label', 'Magazine. Use the arrow keys to turn the pages.');
    book.addEventListener('keydown', (e) => { if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { e.preventDefault(); turn(e.key === 'ArrowRight' ? 1 : -1); } });
    swipe(book, turn);
    wide.addEventListener('change', lay);
    lay();
  }

  function map(section) {
    const board = section.querySelector('[data-ip-board]'), box = section.querySelector('[data-ip-mapbox]'), say = quiet(section);
    const lists = [...section.querySelectorAll('[data-placelist]')];
    const buttons = [...board.querySelectorAll('[data-place]')].map((link) => {
      const b = make('button');
      b.type = 'button';
      b.dataset.place = link.dataset.place;
      b.dataset.level = link.dataset.level;
      b.append(...link.childNodes);
      link.replaceWith(b);
      b.addEventListener('click', () => { pick(b.dataset.place); say(`Showing ${b.querySelector('.ip-place').textContent}`); });
      return b;
    });
    board.setAttribute('aria-label', 'Choose a place');
    function pick(which) {
      for (const b of buttons) b.setAttribute('aria-pressed', String(b.dataset.place === which));
      for (const l of lists) l.classList.toggle('ip-off', l.dataset.placelist !== which);
    }
    section.querySelector('.ip-map').classList.add('is-picking');
    pick('0');
    // On a phone a wide map is moved sideways inside its own box: start where the most stories are.
    const chosen = buttons.find((b) => b.dataset.place === '0');
    if (box.scrollWidth > box.clientWidth) box.scrollLeft = chosen.getBoundingClientRect().left - box.getBoundingClientRect().left - (box.clientWidth - chosen.offsetWidth) / 2;
  }

  function compare(section) {
    const box = section.querySelector('[data-ip-compare]');
    const range = make('input');
    Object.assign(range, { type: 'range', min: '0', max: '100', value: '50', step: '2' });
    range.setAttribute('aria-label', 'Slide between before and after');
    const set = () => { box.style.setProperty('--at', `${range.value}%`); range.setAttribute('aria-valuetext', `${range.value}% before, ${100 - range.value}% after`); };
    range.addEventListener('input', set);
    const line = make('span', 'ip-split');
    line.setAttribute('aria-hidden', 'true');
    box.classList.add('is-slide');
    box.append(range, line);
    set();
  }

  function poll(section) {
    const box = section.querySelector('[data-ip-poll]');
    const form = box.querySelector('form');
    if (!form || form.querySelector('button').disabled) return;
    const status = box.querySelector('[data-poll-status]'), question = box.querySelector('.ip-question');
    const choices = [...form.querySelectorAll('.ip-choice span')].map((s) => s.textContent);
    const key = `imc.poll.${box.dataset.part}.${box.dataset.ipPoll}`;
    function results(totals, words) {
      const all = totals.reduce((a, b) => a + b, 0);
      const list = make('ul', 'ip-results');
      choices.forEach((c, i) => {
        const percent = all ? Math.round(((totals[i] || 0) / all) * 100) : 0;
        const li = make('li'), bar = make('span', 'ip-bar'), fill = make('i');
        bar.setAttribute('aria-hidden', 'true');
        fill.style.setProperty('--w', String(percent / 100));
        bar.append(fill);
        li.append(make('span', '', c), make('strong', '', `${percent}%`), bar);
        list.append(li);
      });
      const held = form.contains(document.activeElement);
      box.style.minHeight = `${box.offsetHeight}px`; // the page below stays where it is
      addEventListener('resize', () => { box.style.minHeight = ''; }, { once: true });
      form.replaceWith(list);
      status.textContent = `${words} ${all} vote${all === 1 ? '' : 's'}.`;
      if (held) { question.tabIndex = -1; question.focus({ preventScroll: true }); }
    }
    const totals = async () => {
      const answer = await (await fetch(`/api/poll?part=${encodeURIComponent(box.dataset.part)}`, { headers: { accept: 'application/json' } })).json();
      return answer.ok ? answer : null;
    };
    // One vote for each browser, remembered here only (this is a courtesy, not a lock).
    // The mark is the number of times the poll had been set back to zero: after another reset the browser is asked again.
    const mark = store.get(key);
    if (mark !== null) totals().then((a) => {
      if (!a) return;
      if (String(a.resets) !== mark) store.drop(key);
      else results(a.totals, a.closed ? 'This poll is closed.' : 'You have voted.');
    }, () => {});
    let busy = false;
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (busy) return;
      busy = true;
      status.textContent = 'Counting your vote…';
      try {
        const response = await fetch('/api/poll', { method: 'POST', headers: { accept: 'application/json' }, body: new URLSearchParams(new FormData(form)) });
        const answer = await response.json();
        if (answer.ok) { store.set(key, String(answer.resets)); results(answer.totals, 'Thank you for voting.'); }
        else status.textContent = answer.message || 'The vote could not be counted. Please try again.';
      } catch {
        status.textContent = 'The vote could not be counted. Please try again.';
      }
      busy = false;
    });
  }

  function quiz(section) {
    const box = section.querySelector('[data-ip-quiz]');
    const questions = [...box.querySelectorAll('.ip-questions > li')].map((li) => ({
      q: li.querySelector('.ip-question').textContent,
      answers: [...li.querySelectorAll('ul li')].map((a) => a.textContent),
      right: Number(li.dataset.right),
      note: li.querySelector('.ip-note')?.textContent || '',
    }));
    const play = make('div', 'ip-play');
    let at = 0, score = 0;
    function ask(focus) {
      const { q, answers, right, note } = questions[at];
      const heading = make('h3', 'ip-question', q), list = make('div', 'ip-answers'), said = make('p', 'ip-said'), bar = make('div', 'ip-controls');
      heading.tabIndex = -1;
      said.setAttribute('role', 'status');
      let done = false;
      const buttons = answers.map((words, i) => button(words, () => {
        if (done) return;
        done = true;
        if (i === right) score++;
        buttons.forEach((b, n) => {
          off(b, true);
          if (n === right) { b.classList.add('ip-right-answer'); b.append(make('span', '', '✓ Right answer')); }
          else if (n === i) { b.classList.add('ip-wrong-answer'); b.append(make('span', '', '✗ Your answer')); }
        });
        said.textContent = `${i === right ? 'Correct.' : `Not quite. The answer is “${answers[right]}”.`}${note ? ` ${note}` : ''}`;
        bar.append(button(at === questions.length - 1 ? 'See your score' : 'Next question', () => { at++; if (at < questions.length) ask(true); else end(); }, 'ip-main'));
      }));
      list.setAttribute('role', 'group');
      list.setAttribute('aria-label', 'Answers');
      list.append(...buttons);
      const asked = make('div', 'ip-asked'), after = make('div', 'ip-after');
      asked.append(make('p', 'ip-small', `Question ${at + 1} of ${questions.length}`), heading);
      after.append(said, bar);
      play.replaceChildren(asked, list, after);
      if (focus) heading.focus({ preventScroll: true });
    }
    function end() {
      const score_ = make('p', 'ip-score', `${score} of ${questions.length}`), bar = make('div', 'ip-controls');
      score_.tabIndex = -1;
      bar.append(button('Play again', () => { at = 0; score = 0; ask(true); }, 'ip-main'));
      play.replaceChildren(score_, make('p', '', score === questions.length ? 'You got them all.' : 'Thank you for playing. Try again?'), bar);
      score_.focus({ preventScroll: true });
    }
    box.classList.add('is-playing');
    box.append(play);
    ask(false);
  }

  const PARTS = { slider, flipbook, map, compare, poll, quiz };
  const sections = [...document.querySelectorAll('[data-ip]')].filter((s) => PARTS[s.dataset.ip]);
  const setUp = (section) => { try { PARTS[section.dataset.ip](section); } catch (e) { console.error(e); } };
  sections.forEach(setUp);
})();
