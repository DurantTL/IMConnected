// The new editor's one side panel and phone view (issue #223). Nothing here saves, stores or copies anything: while the
// new editor is shown, the classic editor's own parts (cards, groups, lines) are moved into the header and the panel, and
// put back where they were when it is not. So there is still one field of each name, one form and one undo history.
import { walkStoryBlocks } from '../../lib/story-blocks';
import { editorBus } from '../editor-bus';
import { groupScope, isGroupOpen, revealEditorTarget, setGroup } from '../editor-groups';
import { readGroupState } from '../../lib/editor-groups';

/** The three tabs. History, a part's settings and the layouts are views inside the panel, opened from elsewhere. */
export const CANVAS_TABS = ['pictures', 'settings', 'review'];
const VIEWS = [...CANVAS_TABS, 'history', 'modules', 'module'];

export interface Panel {
  arrange(on: boolean, asked: boolean): void;
  /** The sheet (small screens) is put away, leaving the focus alone. */
  close(): void;
  /** Watches the story page itself, once it exists: a tap or the caret there puts the sheet away. */
  watch(frame: HTMLIFrameElement): void;
}

export function initPanel(root: HTMLElement, host: HTMLElement, form: HTMLFormElement, toggle: HTMLButtonElement): Panel | null {
  const sidebar = document.getElementById('ed-sidebar');
  const bar = document.getElementById('ed-bar');
  const actions = root.querySelector<HTMLElement>('.studio-mobile-actions');
  const tablist = sidebar?.querySelector<HTMLElement>('[role=tablist]');
  if (!sidebar || !bar || !actions || !tablist) return null;
  const byId = (id: string) => document.getElementById(id);
  const editable = !form.querySelector('fieldset')?.disabled;
  const small = window.matchMedia('(max-width: 1023px)');
  const q = new URLSearchParams(location.search);
  const startHash = location.hash.slice(1);
  let on = false;
  /** While the panel chooses its own starting view: the sheet stays as it is. */
  let quiet = false;

  const element = <K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, attrs: Record<string, string> = {}) => {
    const el = Object.assign(document.createElement(tag), props);
    for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, value);
    return el;
  };
  const button = (text: string, className: string, attrs: Record<string, string> = {}) => element('button', { type: 'button', textContent: text, className }, attrs);

  // ---- what only the new editor has: made once, and in the page only while it is shown ----
  // The classic editor's page stays as it was: even a hidden neighbour changes what its styles match.
  const own: { el: Element; put: () => void }[] = [];
  const add = (el: Element, put: () => void) => own.push({ el, put });
  const tab = (key: string, label: string) => button(label, 'ed-tab', { role: 'tab', id: `studio-tab-${key}`, 'data-studio-tab': key, 'aria-controls': `studio-panel-${key}`, 'aria-selected': 'false', tabindex: '-1' });
  const panel = (key: string, className = 'ed-tabpanel') => element('section', { className, id: `studio-panel-${key}`, hidden: true }, { role: 'tabpanel', 'data-studio-panel': key, 'aria-labelledby': `studio-tab-${key}` });

  const picturesTab = tab('pictures', 'Photos');
  const pictures = panel('pictures');
  const picturesBody = element('fieldset', { className: 'ed-flat', disabled: !editable });
  const flyerNote = element('p', { className: 'admin-note', textContent: 'The first photo is the flyer. It is shown whole, never cropped.' }, { 'data-flyer-note': '' });
  picturesBody.append(flyerNote);
  pictures.append(picturesBody);

  // Someone who may only submit has no Publish panel in the classic editor: their step goes in one here.
  const reviewCard = byId('review-card');
  const submitCard = reviewCard?.querySelector('[data-review-confirm]') ? reviewCard : null;
  const settingsTab = byId('studio-tab-settings')!;
  let ownReview: { tab: HTMLButtonElement; panel: HTMLElement } | null = null;
  if (submitCard && !byId('studio-panel-review')) {
    ownReview = { tab: tab('review', 'Publish'), panel: panel('review', 'ed-tabpanel studio-review') };
    ownReview.panel.append(element('h2', { className: 'ed-panel-title', textContent: 'Publishing', tabIndex: -1 }));
  }
  add(picturesTab, () => tablist.prepend(picturesTab));
  add(pictures, () => tablist.after(pictures));
  if (ownReview) {
    const { tab: reviewTab, panel: reviewPanel } = ownReview;
    add(reviewTab, () => settingsTab.after(reviewTab));
    add(reviewPanel, () => byId('studio-panel-settings')!.after(reviewPanel));
  }
  /** Puts the new editor's own parts in the page, or takes them all out again. */
  function ownParts(shown: boolean) {
    for (const { el, put } of own) if (shown) put(); else el.remove();
  }

  const close = button('Close', 'ed-btn ed-sheet-close');
  add(close, () => tablist.before(close));
  const backs: HTMLButtonElement[] = [];
  let lastTab = 'pictures';
  for (const key of ['history', 'modules', 'module']) {
    const view = byId(`studio-panel-${key}`);
    if (!view) continue;
    const back = button('‹ Back', 'ed-btn ed-view-back');
    back.addEventListener('click', () => { editorBus.showTab(lastTab); byId(`studio-tab-${lastTab}`)?.focus(); });
    add(back, () => view.prepend(back));
    backs.push(back);
  }

  // The header's second line: who is working on it, the other views, and the way back.
  const more = element('div', { className: 'ed-bar-more' });
  add(more, () => bar.append(more));
  const moreButton = (text: string, view: string) => {
    const b = button(text, 'ed-btn', { 'data-more': view, 'aria-controls': 'ed-sidebar' });
    b.addEventListener('click', () => { show(view, b); byId(`studio-panel-${view}`)?.querySelector<HTMLElement>('.ed-panel-title, h2')?.focus(); });
    more.append(b);
    return b;
  };
  if (byId('studio-panel-history')) moreButton('History', 'history');
  if (editable && byId('studio-panel-modules')) moreButton('Layouts and parts', 'modules');
  const phone = button('Phone view', 'ed-btn outline ed-phone-toggle', { 'aria-pressed': 'false' });
  more.append(phone);
  const page = host.querySelector<HTMLElement>('[data-canvas-page]')!;
  // A press must not take the caret out of the story.
  phone.addEventListener('pointerdown', (event) => event.preventDefault());
  phone.addEventListener('click', () => {
    const next = page.dataset.phone === undefined;
    if (next) page.dataset.phone = ''; else delete page.dataset.phone;
    phone.setAttribute('aria-pressed', String(next));
    // The page inside takes the new width; its bars and handles are placed again.
    requestAnimationFrame(() => { window.dispatchEvent(new Event('resize')); editorBus.canvas?.reveal(); });
  });

  // ---- the bottom bar on small screens ----
  const openers: HTMLButtonElement[] = [];
  const saveButton = byId('mobile-save-btn')!;
  const addOpener = (label: string, view: string) => {
    const b = button(label, 'cms-btn secondary ed-sheet-open', { 'data-sheet-open': view, 'aria-controls': 'ed-sidebar', 'aria-expanded': 'false' });
    b.addEventListener('click', () => {
      if (open && currentView() === view) { closeSheet(true); return; }
      show(view, b);
      byId(`studio-tab-${view}`)?.focus({ preventScroll: true });
    });
    add(b, () => saveButton.before(b));
    openers.push(b);
  };
  addOpener('Photos', 'pictures');
  addOpener('Details', 'settings');
  if (byId('studio-panel-review') || ownReview) addOpener('Publish', 'review');

  // ---- the sheet ----
  let open = false;
  let opener: HTMLElement | null = null;
  const sheet = () => on && small.matches;
  const currentView = () => root.dataset.activeTab ?? '';
  function mirror() {
    sidebar!.dataset.sheet = open ? 'open' : 'closed';
    for (const b of openers) b.setAttribute('aria-expanded', String(open && currentView() === b.dataset.sheetOpen));
  }
  /** Above the bottom bar, or above the on-screen keyboard when that is up, and never taller than what can be seen. */
  let keyboardWas = 0;
  function fit() {
    const view = window.visualViewport;
    const keyboard = sheet() && view ? Math.max(0, window.innerHeight - view.height - view.offsetTop) : 0;
    // Room to bring the last lines above the keyboard, and then the line being written is brought there.
    if (keyboard !== keyboardWas) {
      keyboardWas = keyboard;
      if (keyboard) root.style.setProperty('--ed-keyboard', `${keyboard}px`); else root.style.removeProperty('--ed-keyboard');
      if (keyboard && document.activeElement?.tagName === 'IFRAME') requestAnimationFrame(() => editorBus.canvas?.reveal());
    }
    if (!sheet() || !open) { sidebar!.style.removeProperty('bottom'); sidebar!.style.removeProperty('max-height'); return; }
    const under = Math.max(keyboard, actions!.offsetHeight);
    const seen = view?.height ?? window.innerHeight;
    sidebar!.style.bottom = `${under}px`;
    sidebar!.style.maxHeight = `${Math.max(160, Math.min(seen - (keyboard ? 8 : under + 8), seen * (keyboard ? 1 : .72)))}px`;
    const field = document.activeElement as HTMLElement | null;
    if (keyboard && field && sidebar!.contains(field)) field.scrollIntoView({ block: 'nearest' });
  }
  function openSheet(from: HTMLElement | null) {
    if (!sheet()) return;
    if (!open) opener = from ?? (document.activeElement as HTMLElement | null);
    open = true;
    mirror();
    fit();
  }
  function closeSheet(restore: boolean) {
    if (!open) return;
    open = false;
    mirror();
    fit();
    if (!restore) return;
    const fallback = openers.find((b) => b.dataset.sheetOpen === currentView()) ?? openers[0];
    const back = opener && opener !== document.body && opener.isConnected && opener.getClientRects().length && !sidebar!.contains(opener) ? opener : fallback;
    back?.focus({ preventScroll: true });
  }
  close.addEventListener('click', () => closeSheet(true));
  window.visualViewport?.addEventListener('resize', fit);
  window.visualViewport?.addEventListener('scroll', fit);
  window.addEventListener('resize', fit);
  small.addEventListener('change', () => { if (!small.matches) { open = false; } mirror(); fit(); });
  // Escape puts it away, unless something inside used the key.
  document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && open && !event.defaultPrevented && !event.isComposing) { event.preventDefault(); closeSheet(true); } });
  // Anything else being used means the sheet would be in the way of it: it must never lie over words being typed.
  const away = (event: Event) => {
    const target = event.target as Element | null;
    if (!open || !target?.closest) return;
    if (sidebar!.contains(target) || actions!.contains(target) || target.closest('#ed-dock')) return;
    closeSheet(false);
  };
  document.addEventListener('pointerdown', away, true);
  document.addEventListener('focusin', away);
  // A photo carried out of the sheet: it steps aside while in the hand (CSS), and stays away once something is dropped.
  let carried = '';
  new MutationObserver(() => {
    const dragging = document.documentElement.classList.contains('cv-dragging');
    if (dragging && open) carried = byId('story-blocks') ? (byId('story-blocks') as HTMLInputElement).value : '';
    else if (!dragging && carried) { if ((byId('story-blocks') as HTMLInputElement).value !== carried) closeSheet(false); carried = ''; }
  }).observe(document.documentElement, { attributeFilter: ['class'] });

  /** Opens a view, showing the sheet on a small screen. */
  function show(view: string, from: HTMLElement | null) {
    openSheet(from);
    editorBus.showTab(view);
  }

  editorBus.panel = {
    active: () => on,
    sheet,
    quiet: () => quiet,
    shown(view) {
      if (!on) return;
      if (CANVAS_TABS.includes(view)) lastTab = view;
      // A view that is not a tab leaves the tabs within the keyboard's reach, none of them chosen.
      else byId(`studio-tab-${lastTab}`)?.setAttribute('tabindex', '0');
      if (!quiet) openSheet(null);
      mirror();
      host.querySelector('[data-command="photos"]')?.setAttribute('aria-expanded', String(view === 'pictures' && (!sheet() || open)));
    },
  };

  // ---- moving the classic editor's parts, and putting them back ----
  let restores: (() => void)[] = [];
  function move(el: Element | null | undefined, into: Element, before: ChildNode | null = null) {
    if (!el) return;
    const mark = document.createComment('');
    el.before(mark);
    into.insertBefore(el, before);
    restores.push(() => mark.replaceWith(el));
  }
  /** A change of text or state, undone with the moves. */
  function set<T extends object, K extends keyof T>(target: T | null | undefined, key: K, value: T[K]) {
    if (!target) return;
    const old = target[key];
    target[key] = value;
    restores.push(() => { target[key] = old; });
  }
  const groups = () => byId('studio-panel-settings')?.querySelector<HTMLElement>('.ed-groups') ?? null;
  const kind = () => new FormData(form).get('announcementKind') ?? 'story';

  /** Words that name a part of the classic editor, said with the new editor's names while it is shown. */
  function rename(within: Element | null | undefined, from: string, to: string) {
    // Found again each time: the page script may have written the line afresh since.
    const swap = (a: string, b: string) => {
      for (const node of within?.childNodes ?? []) if (node.nodeType === 3 && node.textContent!.includes(a)) node.textContent = node.textContent!.replace(a, b);
    };
    swap(from, to);
    restores.push(() => swap(to, from));
  }
  function arrangeParts() {
    const settings = groups();
    const review = byId('studio-panel-review');
    move(byId('draft-work'), more, more.firstChild);
    move(toggle, more);
    move(byId('raw-html-warning'), host.parentElement!, host);
    move(byId('photos'), picturesBody);
    move(host.querySelector('[data-canvas-tray]'), picturesBody, byId('photos'));
    const photos = byId('photos');
    if (photos) {
      // The card is the whole Photos tab: it is open, and its heading is the panel's.
      const was = isGroupOpen(photos);
      setGroup(photos, true);
      restores.push(() => setGroup(photos, was));
      set(photos.querySelector<HTMLElement>('[data-card-toggle]'), 'hidden', true);
      const heading = byId('ed-photos-heading');
      if (heading) {
        heading.tabIndex = -1;
        // The tab already says Photos; this is the part where each one is described and arranged.
        const was = [...heading.childNodes];
        heading.textContent = 'Captions, crop and order';
        restores.push(() => heading.replaceChildren(...was));
      }
    }
    const tray = picturesBody.querySelector<HTMLElement>('[data-canvas-tray]');
    set(tray, 'hidden', !editable);
    set(tray?.querySelector<HTMLElement>('[data-tray-choose]'), 'textContent', 'Add photos onto the page');

    if (settings) {
      // Type first; what an announcement or event needs comes straight after it.
      const type = root.querySelector('[data-type-control]');
      move(type, settings, settings.firstChild);
      const keypoints = root.querySelector('#ed-details details[data-group="keypoints"]');
      const placement = settings.querySelector(':scope > details[data-group="placement"]');
      move(keypoints, settings, placement);
      placeAnnouncement();
      placeTyped();
      const state = readGroupState();
      for (const name of ['byline', 'church']) {
        const group = settings.querySelector<HTMLElement>(`:scope > details[data-group="${name}"]`);
        if (group && state.settings?.[name] === undefined) restores.push(openGroup(group));
      }
    }
    // The style guide's wording suggestions (issue #260) wait in Details, after what is filled in there.
    if (settings) move(byId('wording'), byId('studio-panel-settings')!);
    rename(root.querySelector('[data-review-author]'), 'in Story settings', 'in Details');
    rename(root.querySelector('[data-announcement-group] fieldset > .admin-note'), 'in Story details', 'at the top of Details');
    rename(root.querySelector('[data-live-group] .admin-note'), 'in Story details', 'at the top of Details');
    set(settingsTab, 'textContent', 'Details');
    set(settingsTab, 'ariaLabel', 'Details');
    set(byId('studio-panel-settings')?.querySelector<HTMLElement>('.ed-panel-title'), 'textContent', 'Details');
    set(byId('studio-panel-modules')?.querySelector<HTMLElement>('.ed-panel-title'), 'textContent', 'Layouts and parts');

    if (review) {
      const first = review.querySelector('.ed-panel-title')!.nextSibling;
      move(submitCard, review, first);
      move(root.querySelector('[data-review-back]'), review, first);
      move(byId('corrections-link'), review, first);
    }
  }
  /** Opens a group for the new editor. Returns how to leave it as it was, unless the person has opened or closed it since. */
  function openGroup(group: HTMLElement): () => void {
    const was = isGroupOpen(group);
    const chosen = () => readGroupState()[groupScope(group)]?.[group.dataset.group!];
    const before = chosen();
    setGroup(group, true);
    return () => { if (chosen() === before) setGroup(group, was); };
  }
  let announcementMoved: (() => void) | null = null;
  function placeAnnouncement() {
    const settings = groups();
    const group = root.querySelector<HTMLElement>('[data-announcement-group]');
    if (!settings || !group) return;
    const wanted = kind() === 'announcement' || kind() === 'event';
    flyerNote.hidden = !wanted;
    // Moving an element takes the focus off what is inside it (the event date, the moment Event is chosen).
    const focused = document.activeElement as HTMLElement | null;
    const hold = () => { if (focused && focused !== document.activeElement && group.contains(focused)) focused.focus({ preventScroll: true }); };
    if (wanted && !announcementMoved) {
      const mark = document.createComment('');
      group.before(mark);
      settings.querySelector(':scope > [data-type-control]')!.after(group);
      const closeAgain = openGroup(group);
      announcementMoved = () => { closeAgain(); mark.replaceWith(group); announcementMoved = null; };
      hold();
    } else if (!wanted) { announcementMoved?.(); hold(); }
  }
  // What one type alone has (a live stream's times, a document's PDF, an episode's numbers) comes straight after Type in the same way.
  const TYPED = [['live', '[data-live-group]'], ['document', '[data-document-group]'], ['audio', '[data-episode-group]']] as const;
  const moved = new Map<string, () => void>();
  function placeTyped() {
    const settings = groups();
    for (const [type, selector] of TYPED) {
      const group = root.querySelector<HTMLElement>(selector);
      if (!settings || !group) continue;
      const wanted = kind() === type;
      const focused = document.activeElement as HTMLElement | null;
      const hold = () => { if (focused && focused !== document.activeElement && group.contains(focused)) focused.focus({ preventScroll: true }); };
      if (wanted && !moved.has(type)) {
        const mark = document.createComment('');
        group.before(mark);
        settings.querySelector(':scope > [data-type-control]')!.after(group);
        const closeAgain = openGroup(group);
        moved.set(type, () => { closeAgain(); mark.replaceWith(group); moved.delete(type); });
        hold();
      } else if (!wanted) { moved.get(type)?.(); hold(); }
    }
  }
  form.addEventListener('input', () => { if (on) { placeAnnouncement(); placeTyped(); } });

  // ---- what still blocks publishing, about a photo or a part of the story ----
  const blocks = () => { const state = editorBus.builder?.state(); return state?.modular ? walkStoryBlocks(state.blocks) : []; };
  function liveProblems() {
    const lists = [...root.querySelectorAll<HTMLElement>('.ed-problems')];
    if (!lists.length) return;
    const found: { text: string; href: string; panel: string; part?: string; field?: string }[] = [];
    if (on && editable) {
      const missing = [...root.querySelectorAll<HTMLInputElement>('input[name^="photo_"][name$="_alt"]')].filter((i) => !i.value.trim()).length;
      if (missing) found.push({ text: `${missing} ${missing === 1 ? 'photo has' : 'photos have'} no description`, href: '#photos', panel: 'pictures' });
      for (const block of blocks()) {
        if (block.type === 'gallery' && (block.photos?.length ?? 0) < 2) found.push({ text: 'A gallery needs at least two photos', href: '#module-fields', panel: 'module', part: block.id, field: '[data-gallery-photo]' });
        if (block.type === 'audio' && !block.url && !block.file) found.push({ text: 'An audio part has no recording', href: '#module-fields', panel: 'module', part: block.id, field: '[data-module-field="audio-file"]' });
        if (block.type === 'clip' && !block.file) found.push({ text: 'A video part has no video', href: '#module-fields', panel: 'module', part: block.id, field: '[data-module-field="video-file"]' });
        if ((block.type === 'button' || block.type === 'video') && !block.url) found.push({ text: `A ${block.type} has no link`, href: '#module-fields', panel: 'module', part: block.id, field: '[data-module-field="url"]' });
      }
    }
    const signature = JSON.stringify([on, found]);
    for (const list of lists) {
      for (const old of list.querySelectorAll<HTMLElement>(':scope > [data-problem-kind]')) if (old.hidden !== on) old.hidden = on;
      if (list.dataset.live !== signature || list.querySelectorAll(':scope > [data-live]').length !== found.length) {
        list.dataset.live = signature;
        for (const old of list.querySelectorAll(':scope > [data-live]')) old.remove();
        for (const item of found) {
          const li = element('li', {}, { 'data-live': '' });
          const link = element('a', { textContent: item.text }, { href: item.href, 'data-open-panel': item.panel });
          if (item.part) { link.dataset.part = item.part; link.dataset.field = item.field!; }
          li.append(link);
          list.append(li);
        }
      }
      const any = [...list.children].some((li) => !(li as HTMLElement).hidden);
      if (list.hidden === any) list.hidden = !any;
      const ok = list.parentElement?.querySelector<HTMLElement>(':scope > .ed-ok');
      if (ok && ok.hidden !== any) ok.hidden = any;
    }
  }
  // A part's problem leads to that field in its settings.
  root.addEventListener('click', (event) => {
    const link = (event.target as Element).closest?.<HTMLAnchorElement>('a[data-part]');
    if (!link) return;
    event.preventDefault();
    event.stopPropagation();
    openSheet(link);
    editorBus.builder?.select(link.dataset.part!, true);
    const field = document.querySelector<HTMLElement>(`#module-fields ${link.dataset.field}`) ?? document.querySelector<HTMLElement>('#module-fields :is(input, select, textarea, button)');
    if (field) { revealEditorTarget(field); field.focus(); field.scrollIntoView({ block: 'center' }); }
  }, true);
  for (const type of ['input', 'change']) root.addEventListener(type, () => { if (on) liveProblems(); });
  form.addEventListener('editor:saved', () => { if (on) liveProblems(); });
  form.addEventListener('editor:upload', () => { if (on) liveProblems(); });
  // An upload brings the server's own list of problems back into the page.
  for (const list of root.querySelectorAll('.ed-problems')) new MutationObserver(() => { if (on) liveProblems(); }).observe(list, { childList: true });
  let listening = false;

  /** Which view to start on. */
  function first(asked: boolean): string {
    const was = currentView();
    const available = (view: string) => !!byId(`studio-panel-${view}`);
    const review = available('review') ? 'review' : '';
    if (asked) {
      if (was === 'settings' || was === 'review' || was === 'history') return was;
      return kind() !== 'story' ? 'settings' : 'pictures';
    }
    if (VIEWS.includes(startHash) && available(startHash)) return startHash;
    const notice = q.get('n') ?? '';
    if (/^(photos|uploaded|photo_moved|photos_markers|photo_replaced|photo_unchanged|library_added|library_failed)$/.test(notice)) return 'pictures';
    if (review && (notice === 'published' || q.get('e') === 'review_incomplete' || byId('review-note'))) return review;
    return kind() !== 'story' ? 'settings' : 'pictures';
  }

  return {
    close: () => closeSheet(false),
    watch(frame) {
      const inside = frame.contentDocument!;
      for (const type of ['pointerdown', 'focusin']) inside.addEventListener(type, () => closeSheet(false), true);
    },
    arrange(next, asked) {
      if (next === on) return;
      if (next) ownParts(true);
      const view = next ? first(asked) : currentView();
      const focused = document.activeElement as HTMLElement | null;
      on = next;
      if (next) {
        arrangeParts();
        if (!listening) { listening = true; editorBus.builder?.onChange(() => { if (on) liveProblems(); }); }
      } else {
        open = false;
        announcementMoved?.();
        for (const back of [...moved.values()]) back();
        for (const restore of restores.reverse()) restore();
        restores = [];
        delete page.dataset.phone;
        phone.setAttribute('aria-pressed', 'false');
        ownParts(false);
      }
      liveProblems();
      mirror();
      fit();
      // Moving an element takes the focus off it: given back once its view is on show.
      const giveBack = () => { if (focused?.isConnected && focused !== document.activeElement && focused !== document.body) focused.focus({ preventScroll: true }); };
      if (next) {
        // Coming back from a photo action, a small screen is still in the sheet the person was using.
        const reopen = !asked && /^(uploaded|photo_moved|photos_markers|photo_replaced|photo_unchanged|library_added|library_failed)$/.test(q.get('n') ?? '');
        quiet = !reopen;
        if (reopen) openSheet(openers[0] ?? null);
        editorBus.showTab(view);
        quiet = false;
        mirror();
      } else {
        quiet = true;
        editorBus.showTab(['settings', 'review', 'history'].includes(view) && byId(`studio-panel-${view}`) ? view : editable ? 'modules' : 'settings');
        quiet = false;
      }
      giveBack();
    },
  };
}
