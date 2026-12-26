// Search, Help and the tour of the new dashboard (issue #253). Plain JavaScript, put into the new shell only
// (NewShell.astro reads this file as text), so the current dashboard is sent none of it. Without it, Search and Help are
// ordinary links to their own pages. Everything is built as elements and text, never from strings of markup.
(function () {
  // By tag as well: a heading in a draft shown on the page could have the same id.
  var find = document.querySelector('dialog#nd-find'), help = document.querySelector('dialog#nd-help');
  if (!find || !find.showModal) return;
  var input = find.querySelector('input'), list = find.querySelector('[data-find-results]'), said = find.querySelector('[role=status]');
  var user = find.getAttribute('data-user'), timer = 0, busy = false, shown = null, drawn = null, from = null;

  function el(tag, text, props) {
    var node = document.createElement(tag);
    if (text) node.textContent = text;
    for (var key in props || {}) node.setAttribute(key, props[key]);
    return node;
  }
  var seen = function (node) { return !!node && node.getClientRects().length > 0; };

  // ---- opening and closing: focus goes back where it was ----
  function open(dialog) {
    var at = document.activeElement;
    from = at && at !== document.body ? at : null;
    dialog.showModal();
  }
  [find, help].forEach(function (dialog) {
    dialog.addEventListener('close', function () {
      // A control inside the phone's "More", which has closed meanwhile, can't take focus: its button does.
      var shut = from && from.closest('details:not([open])'), back = shut ? shut.querySelector('summary') : from;
      if (back && back.isConnected) back.focus({ preventScroll: true });
    });
    // Keys typed here are not for the page behind ("/" in an editor, Escape for a panel). Escape closes the dialog, also
    // from a search box, where it would otherwise only empty the box.
    dialog.addEventListener('keydown', function (e) {
      e.stopPropagation();
      if (e.key === 'Escape' && !e.isComposing) { e.preventDefault(); dialog.close(); }
    });
    // Only a press that starts and ends beside the dialog closes it: not its own edge, nor letting go after marking text.
    var beside = false;
    function outside(e) { var r = dialog.getBoundingClientRect(); return e.target === dialog && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom); }
    dialog.addEventListener('mousedown', function (e) { beside = outside(e); });
    dialog.addEventListener('click', function (e) {
      if ((beside && outside(e)) || e.target.closest('[data-close]')) return dialog.close();
      // Following a link leaves the dialog (a link to a place on this same page would otherwise stay behind it).
      if (e.target.closest('a[href]:not([data-help-nav])') && !(e.ctrlKey || e.metaKey || e.shiftKey)) { from = null; dialog.close(); }
    });
  });

  // ---- search: asked only while someone types, one request at a time ----
  function results() { return Array.prototype.slice.call(list.querySelectorAll('a, button')); }
  function draw(data) {
    var total = 0;
    list.textContent = '';
    data.groups.forEach(function (group) {
      list.appendChild(el('h3', group.label, { id: 'nd-found-' + group.id }));
      var ul = list.appendChild(el('ul', '', { 'aria-labelledby': 'nd-found-' + group.id }));
      group.items.forEach(function (item) {
        total++;
        var li = ul.appendChild(el('li')), control;
        if (item.kind) {
          var form = li.appendChild(el('form', '', { method: 'post', action: '/api/admin/drafts/new' }));
          form.appendChild(el('input', '', { type: 'hidden', name: 'kind', value: item.kind }));
          control = form.appendChild(el('button', '', { type: 'submit' }));
        } else control = li.appendChild(el('a', '', { href: item.href }));
        control.appendChild(el('strong', item.label));
        if (item.note) control.appendChild(el('small', item.note));
      });
    });
    if (data.more) list.appendChild(el('a', 'See every matching item in Content', { href: data.more, class: 'nd-more' }));
    said.textContent = total === 0 ? 'Nothing matches. Try another word.' : data.more ? total + ' shown. There are more stories in Content.' : total === 1 ? '1 result' : total + ' results';
  }
  function clear() { drawn = null; list.textContent = ''; said.textContent = ''; }
  function ask() {
    var q = input.value.trim();
    if (busy || q === shown || !find.open) return;
    if (!q) { shown = q; clear(); return; }
    busy = true;
    var stop = new AbortController(), limit = setTimeout(function () { stop.abort(); }, 10000);
    fetch('/api/admin/find?q=' + encodeURIComponent(q), { headers: { Accept: 'application/json', 'X-Page-User': user }, redirect: 'manual', signal: stop.signal })
      .then(function (res) { return res.json(); })
      .then(function (data) {
        if (!data.ok) throw new Error();
        // An answer to words since changed is never shown.
        if (input.value.trim() === q) { shown = drawn = q; draw(data); }
      })
      .catch(function () {
        if (input.value.trim() !== q) return;
        shown = q;
        clear();
        said.textContent = 'Search didn’t work. Press Enter to try it on its own page.';
      })
      .then(function () { clearTimeout(limit); busy = false; if (input.value.trim() !== q) ask(); });
  }
  input.addEventListener('input', function () { clearTimeout(timer); timer = setTimeout(ask, 200); });
  find.addEventListener('keydown', function (e) {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    var all = results(), at = all.indexOf(document.activeElement);
    if (!all.length || (at < 0 && document.activeElement !== input)) return;
    e.preventDefault();
    var next = e.key === 'ArrowDown' ? at + 1 : at - 1;
    (next < 0 ? input : all[Math.min(next, all.length - 1)]).focus();
  });
  find.querySelector('form').addEventListener('submit', function (e) {
    // Enter opens the first result of the words now in the box; with none yet, the form goes to the search page.
    var first = shown === input.value.trim() && list.querySelector('a, button');
    if (!input.value.trim()) return e.preventDefault();
    if (!first) return;
    e.preventDefault();
    if (first.tagName === 'A') first.click(); else first.focus();
  });
  function search() {
    open(find);
    shown = null;
    input.focus();
    input.select();
    // Results stay only for the words they were found with; for others it asks again.
    if (drawn !== null && drawn === input.value.trim()) shown = drawn;
    else { clear(); ask(); }
  }
  document.addEventListener('keydown', function (e) {
    if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.repeat || e.defaultPrevented || String(e.key).toLowerCase() !== 'k') return;
    if (document.querySelector('dialog[open]')) return;
    // In the story and page editors, Ctrl+K in the words means "add a link".
    if (document.body.classList.contains('adm-compact') && e.target.closest && e.target.closest('input, textarea, select, [contenteditable], iframe')) return;
    e.preventDefault();
    search();
  });

  // ---- help: a panel on wide screens, the Help page itself on a phone ----
  var body = help.querySelector('[data-help-body]');
  function load(url, focus) {
    var stop = new AbortController(), limit = setTimeout(function () { stop.abort(); }, 10000);
    return fetch(url, { redirect: 'manual', signal: stop.signal })
      .then(function (res) { if (!res.ok) throw new Error(); return res.text(); })
      .then(function (text) {
        var got = new DOMParser().parseFromString(text, 'text/html').getElementById('help-body');
        if (!got) throw new Error();
        body.textContent = '';
        body.appendChild(document.importNode(got, true));
        offerTour(body);
        if (!help.open) { if (document.querySelector('dialog[open]')) return; open(help); }
        (body.querySelector(focus) || help).focus();
      })
      .catch(function () { location.assign(url); })
      .then(function () { clearTimeout(limit); });
  }
  function offerTour(root) { Array.prototype.forEach.call(root.querySelectorAll('[data-tour]'), function (b) { b.hidden = false; }); }
  offerTour(document);
  help.addEventListener('submit', function (e) {
    e.preventDefault();
    load(e.target.getAttribute('action') + '?' + new URLSearchParams(new FormData(e.target)), '#help-q');
  });

  document.addEventListener('click', function (e) {
    if (e.defaultPrevented || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || !e.target.closest) return;
    var link = e.target.closest('[data-find], [data-help], [data-help-nav], [data-tour]');
    if (!link) return;
    if (link.hasAttribute('data-find')) { e.preventDefault(); search(); }
    else if (link.hasAttribute('data-tour')) { if (help.open) { from = null; help.close(); } start(); }
    else if (help.contains(link)) { e.preventDefault(); load(link.href, '#help-q'); }
    else if (link.hasAttribute('data-help') && location.pathname !== '/admin/help' && window.matchMedia('(min-width: 640px)').matches) { e.preventDefault(); load(link.href, '#help-q'); }
  });

  // ---- the tour: started by the person, about the parts they can see ----
  var card = null, stops = [], at = 0;
  var STOPS = [
    { in: ['.adm-side nav'], title: 'The menu', text: 'Every part of the dashboard you use is listed here.' },
    { in: ['.nd-bar-more summary'], title: 'The menu', text: '“More” holds the whole menu.' },
    { in: ['.nd-new > summary', '.nd-bar-new summary'], title: 'New', text: 'Start something new here.' },
    { in: ['.adm-side [data-group=review] > a', '.nd-bar-second a[href="/admin/review"]'], title: 'Review', text: 'Drafts waiting for you, one at a time.' },
    { in: ['.adm-side [data-group=content] > a', '.nd-bar-content a'], title: 'Content', text: 'Stories, announcements and events in one list.' },
    { in: ['.adm-top [data-help]'], title: 'Help', text: 'Short guides, whenever you want them. This tour is here too.' },
  ];
  function target(stop) {
    for (var i = 0; i < stop.in.length; i++) { var node = document.querySelector(stop.in[i]); if (seen(node)) return node; }
    return null;
  }
  function unmark() { Array.prototype.forEach.call(document.querySelectorAll('.nd-spot'), function (n) { n.classList.remove('nd-spot'); }); }
  function end() {
    unmark();
    if (!card) return;
    // Focus moves only if the tour had it: someone may be typing beside it.
    var had = card.contains(document.activeElement) || document.activeElement === document.body;
    card.remove();
    card = null;
    var back = document.querySelector('.adm-top [data-help]');
    if (had && seen(back)) back.focus({ preventScroll: true });
  }
  function step(to) {
    at = to;
    if (at >= stops.length) return end();
    var stop = stops[at], node = target(stop);
    unmark();
    if (node) { node.classList.add('nd-spot'); node.scrollIntoView({ block: 'nearest' }); }
    card.querySelector('small').textContent = (at + 1) + ' of ' + stops.length;
    card.querySelector('h2').textContent = stop.title;
    card.querySelector('p').textContent = stop.text;
    card.querySelector('[data-back]').hidden = at === 0;
    card.querySelector('[data-next]').textContent = at === stops.length - 1 ? 'Finish' : 'Next';
  }
  function start() {
    end();
    stops = STOPS.filter(target);
    card = el('div', '', { class: 'nd-tour', role: 'dialog', 'aria-labelledby': 'nd-tour-title' });
    var words = card.appendChild(el('div', '', { 'aria-live': 'polite', 'aria-atomic': 'true' }));
    words.appendChild(el('small'));
    words.appendChild(el('h2', '', { id: 'nd-tour-title' }));
    words.appendChild(el('p'));
    var acts = card.appendChild(el('div', '', { class: 'nd-tour-acts' }));
    var add = function (label, name, run) { var b = acts.appendChild(el('button', label, { type: 'button', class: 'cms-btn secondary' })); b.setAttribute('data-' + name, ''); b.addEventListener('click', run); return b; };
    add('Skip the tour', 'skip', end);
    add('Back', 'back', function () { step(at - 1); });
    add('Next', 'next', function () { step(at + 1); });
    card.addEventListener('keydown', function (e) { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); end(); } });
    document.body.appendChild(card);
    step(0);
    if (card) card.querySelector('[data-next]').focus({ preventScroll: true });
  }
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && card && !e.defaultPrevented) { e.preventDefault(); end(); } });
  // The menu and the bar swap places at 1024px.
  window.matchMedia('(min-width: 1024px)').addEventListener('change', end);
})();
