// The story editor's shell: the top bar, the one movable sidebar with its tabs, the layout menu, the resize handle and the
// preview dialog. Everything here is an enhancement: without JavaScript the page is the canvas followed by every sidebar
// panel, and every form submits. The module builder (story-builder.ts) meets this file through editor-bus.ts.
import { CONTENT_TYPES, TYPE_LABEL, TYPE_NOTE, TYPE_PLURAL, isContentType, typeListPath, typeProblem } from '../lib/content-types';
import { designProblem, designNoteText } from '../lib/story-design';
import { lacksTranscript } from '../lib/story-blocks';
import { editorBus } from './editor-bus';
import { keepInView, revealEditorTarget } from './editor-groups';
import {
  DEFAULT_EDITOR_LAYOUT, MIN_SIDEBAR_WIDTH, SIDEBAR_WIDTH_STEP, clearEditorLayout, displayedSidebarWidth, maxSidebarWidthFor,
  readEditorLayout, resizeKeys, widthFromPointer, writeEditorLayout, clampSidebarWidth, type EditorLayout,
} from '../lib/editor-layout';

const root = document.querySelector<HTMLElement>('.editor-studio');
const form = document.getElementById('draft-form') as HTMLFormElement | null;
const body = document.getElementById('ed-body');
const sidebar = document.getElementById('ed-sidebar');
if (root && form && body && sidebar) {
  const bar = document.getElementById('ed-bar')!;
  const canvas = document.getElementById('ed-canvas')!;
  const tablist = sidebar.querySelector<HTMLElement>('[role=tablist]')!;
  // Asked each time: the new editor adds its own tab and panel (issue #223).
  const tabs = () => Array.from(sidebar!.querySelectorAll<HTMLButtonElement>('[data-studio-tab]'));
  const panels = () => Array.from(sidebar!.querySelectorAll<HTMLElement>('[data-studio-panel]'));
  const handle = document.getElementById('ed-resize')!;
  const rail = document.getElementById('ed-rail')!;
  const menuButton = document.getElementById('ed-layout-button') as HTMLButtonElement;
  const menu = document.getElementById('ed-layout-menu')!;
  const dialog = document.getElementById('ed-preview-dialog') as HTMLDialogElement;
  const previewFrame = document.getElementById('preview') as HTMLIFrameElement;
  const wide = window.matchMedia('(min-width: 1024px)');
  const editable = !form.querySelector('fieldset')?.disabled;
  const FOCUSABLE = 'input:not([type=hidden]):not(:disabled), select:not(:disabled), textarea:not(:disabled), button:not(:disabled), summary';
  let ready = false;

  root.setAttribute('data-js', '');
  for (const heading of sidebar.querySelectorAll<HTMLElement>('.ed-panel-title')) heading.tabIndex = -1;
  for (const heading of canvas.querySelectorAll<HTMLElement>('.ed-card-head h2')) heading.tabIndex = -1;

  // ---- layout: side, width and visibility, remembered in this browser ----
  let layout: EditorLayout = readEditorLayout();
  const persist = () => { writeEditorLayout(layout); };
  const maxWidth = () => maxSidebarWidthFor(body.getBoundingClientRect().width);
  const shownWidth = () => displayedSidebarWidth(layout.width, maxWidth());
  const sidebarShown = () => layout.sidebarVisible || !wide.matches;
  const menuAction = (name: string) => menu.querySelector<HTMLButtonElement>(`[data-layout-action="${name}"]`)!;
  function applyLayout() {
    const shown = sidebarShown(), width = shownWidth(), max = maxWidth();
    root!.dataset.side = layout.side;
    root!.dataset.sidebar = shown ? 'shown' : 'hidden';
    sidebar!.hidden = !shown;
    rail.hidden = shown;
    handle.hidden = !(shown && wide.matches);
    body!.style.setProperty('--ed-sidebar-width', `${width}px`);
    handle.setAttribute('aria-valuemin', String(MIN_SIDEBAR_WIDTH));
    handle.setAttribute('aria-valuemax', String(max));
    handle.setAttribute('aria-valuenow', String(width));
    handle.setAttribute('aria-valuetext', `${width} pixels wide`);
    menuAction('toggle').textContent = layout.sidebarVisible ? 'Hide sidebar' : 'Show sidebar';
    menuAction('side').textContent = layout.side === 'right' ? 'Move sidebar to the left' : 'Move sidebar to the right';
    menuAction('narrower').disabled = width <= MIN_SIDEBAR_WIDTH;
    menuAction('wider').disabled = width >= max;
    updateNav();
  }
  function setLayout(next: EditorLayout, save = true) { layout = next; applyLayout(); if (save) persist(); }
  function setWidth(width: number, save = true) { setLayout({ ...layout, width: Math.min(clampSidebarWidth(width), maxWidth()) }, save); }
  function onLayoutAction(name: string) {
    if (name === 'toggle') {
      const hiding = layout.sidebarVisible;
      const hadFocus = sidebar!.contains(document.activeElement);
      setLayout({ ...layout, sidebarVisible: !layout.sidebarVisible });
      if (hiding && hadFocus) rail.querySelector<HTMLElement>('button')?.focus();
      if (!hiding && rail.contains(document.activeElement)) tabs().find((t) => t.getAttribute('aria-selected') === 'true')?.focus();
    }
    else if (name === 'side') setLayout({ ...layout, side: layout.side === 'right' ? 'left' : 'right' });
    else if (name === 'narrower') setWidth(shownWidth() - SIDEBAR_WIDTH_STEP);
    else if (name === 'wider') setWidth(Math.min(shownWidth() + SIDEBAR_WIDTH_STEP, maxWidth()));
    else if (name === 'reset') { clearEditorLayout(); layout = { ...DEFAULT_EDITOR_LAYOUT }; applyLayout(); }
  }
  for (const control of root.querySelectorAll<HTMLElement>('[data-layout-action]')) control.addEventListener('click', () => {
    const fromMenu = menu.contains(control);
    onLayoutAction(control.dataset.layoutAction!);
    if (fromMenu) { setMenu(false); menuButton.focus(); }
  });
  // One scroll (issue #150): the sidebar is always sticky, but its `top` follows its height. One that fits sticks `gap` below the top;
  // a taller one gets a negative top, so it scrolls with the page until its bottom reaches the window and then sticks by its
  // bottom. There is never a scroll area inside it, and nothing jumps when its height changes while the page is scrolled.
  function updateSticky() {
    const gap = parseFloat(getComputedStyle(root!).getPropertyValue('--ed-gap')) || 16;
    const height = sidebar!.offsetHeight;
    // Only the side-by-side layout sticks; stacked below the canvas the sidebar must keep its natural place.
    if (wide.matches) sidebar!.style.top = `${Math.min(gap, window.innerHeight - height - gap)}px`; else sidebar!.style.removeProperty('top');
    root!.dataset.sidebarFits = String(wide.matches && height + gap * 2 <= window.innerHeight);
  }
  wide.addEventListener('change', () => { applyLayout(); updateSticky(); });
  window.addEventListener('resize', updateSticky);
  if (typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(() => applyLayout()).observe(body);
    new ResizeObserver(updateSticky).observe(sidebar);
    // The sticky tab row covers the top of the window; headings scroll to just below it, however tall it is (it can wrap).
    new ResizeObserver(() => root!.style.setProperty('--ed-tabs-h', `${tablist.getBoundingClientRect().height}px`)).observe(tablist);
  }

  // The layout menu: a button that opens a group; Escape closes it and gives focus back.
  const setMenu = (open: boolean) => { menu.hidden = !open; menuButton.setAttribute('aria-expanded', String(open)); };
  menuButton.addEventListener('click', () => setMenu(menu.hidden));
  document.addEventListener('click', (event) => { if (!menu.hidden && !menu.contains(event.target as Node) && !menuButton.contains(event.target as Node)) setMenu(false); });
  const escapeMenu = (event: KeyboardEvent) => { if (event.key === 'Escape' && !menu.hidden) { event.stopPropagation(); setMenu(false); menuButton.focus(); } };
  menu.addEventListener('keydown', escapeMenu);
  menuButton.addEventListener('keydown', escapeMenu);

  // The resize handle: pointer drag, and the arrow keys (40px a press) when it is focused.
  let dragging = false;
  handle.addEventListener('pointerdown', (event) => { dragging = true; handle.setPointerCapture(event.pointerId); event.preventDefault(); });
  handle.addEventListener('pointermove', (event) => {
    if (!dragging) return;
    const rect = body.getBoundingClientRect();
    setWidth(widthFromPointer(layout.side, event.clientX, rect.left, rect.right), false);
  });
  const endDrag = (event: PointerEvent) => { if (!dragging) return; dragging = false; try { handle.releasePointerCapture(event.pointerId); } catch { /* already released */ } persist(); };
  handle.addEventListener('pointerup', endDrag);
  handle.addEventListener('pointercancel', endDrag);
  handle.addEventListener('keydown', (event) => {
    const keys = resizeKeys(layout.side);
    if (event.key === keys.widen) setWidth(Math.min(shownWidth() + SIDEBAR_WIDTH_STEP, maxWidth()));
    else if (event.key === keys.narrow) setWidth(shownWidth() - SIDEBAR_WIDTH_STEP);
    else if (event.key === 'Home') setWidth(MIN_SIDEBAR_WIDTH);
    else if (event.key === 'End') setWidth(maxWidth());
    else return;
    event.preventDefault();
  });

  // ---- sidebar tabs ----
  let currentTab = '';
  let navCurrent: 'editor' | 'settings' | 'review' = 'editor';
  function updateNav() {
    for (const link of bar.querySelectorAll<HTMLElement>('[data-editor-nav]')) {
      if (link.dataset.editorNav === navCurrent && (navCurrent === 'editor' || sidebarShown())) link.setAttribute('aria-current', 'true'); else link.removeAttribute('aria-current');
    }
  }
  // In the new editor the other views are opened from the header, so the arrow keys stay on the three tabs on show.
  const visibleTabs = () => tabs().filter((t) => !t.hidden && (!editorBus.panel?.active() || t.getClientRects().length > 0));
  function showTab(name: string, focus = false) {
    const tab = tabs().find((t) => t.dataset.studioTab === name && !t.hidden);
    if (!tab) return; // not a sidebar tab (the canvas parts) or one this draft does not have
    if (ready && !editorBus.panel?.quiet() && !layout.sidebarVisible && wide.matches) { layout = { ...layout, sidebarVisible: true }; persist(); applyLayout(); }
    currentTab = name;
    for (const t of tabs()) { const on = t === tab; t.setAttribute('aria-selected', String(on)); t.tabIndex = on ? 0 : -1; }
    for (const panel of panels()) { const on = panel.dataset.studioPanel === name; panel.hidden = !on; panel.inert = !on; }
    navCurrent = name === 'settings' || name === 'review' ? name : 'editor';
    updateNav();
    root!.setAttribute('data-active-tab', name);
    editorBus.panel?.shown(name);
    if (focus) panels().find((p) => p.dataset.studioPanel === name)?.querySelector<HTMLElement>('.ed-panel-title')?.focus();
    // (Quiet: the new editor's panel is choosing its own view, so the page and its address stay as they are.)
    if (ready && !editorBus.panel?.quiet()) {
      // A sheet is over the page already: nothing behind it moves.
      if (editorBus.panel?.sheet()) { /* nothing to scroll to */ }
      else if (!wide.matches) sidebar!.scrollIntoView({ block: 'start' });
      else {
        const shown = panels().find((p) => p.dataset.studioPanel === name);
        const title = shown?.querySelector('.ed-panel-title');
        // Not when the caller went on to a field in the panel (a problem link): scrolling to the title would leave it.
        keepInView(title, () => document.activeElement !== title && !!shown?.contains(document.activeElement));
      }
      if (window.location.hash !== `#${name}`) window.history.replaceState(null, '', `#${name}`);
    }
  }
  editorBus.showTab = showTab;
  const tabFrom = (event: Event) => (event.target as Element).closest<HTMLButtonElement>('[data-studio-tab]');
  tablist.addEventListener('click', (event) => { const tab = tabFrom(event); if (tab) showTab(tab.dataset.studioTab!, false); });
  tablist.addEventListener('keydown', (event) => {
    const tab = tabFrom(event);
    if (!tab) return;
    const list = visibleTabs();
    let index = list.indexOf(tab);
    if (event.key === 'ArrowRight') index = (index + 1) % list.length;
    else if (event.key === 'ArrowLeft') index = (index + list.length - 1) % list.length;
    else if (event.key === 'Home') index = 0;
    else if (event.key === 'End') index = list.length - 1;
    else return;
    event.preventDefault();
    list[index].focus(); showTab(list[index].dataset.studioTab!);
  });
  tablist.hidden = false;

  // Links and buttons that open a tab (or a part of the canvas) and move focus to a real control there.
  // Heard at the top, so links added later (a fresh list of problems) work too.
  root.addEventListener('click', (event) => {
    const control = (event.target as Element).closest<HTMLElement>('[data-open-panel]');
    if (!control) return;
    const hash = control instanceof HTMLAnchorElement ? control.getAttribute('href') : null;
    if (hash?.startsWith('#')) event.preventDefault();
    const name = control.dataset.openPanel!;
    showTab(name, !hash);
    const target = hash && hash.length > 1 ? document.querySelector<HTMLElement>(hash) : null;
    if (!target) return;
    // The panel that holds it now, whichever that is (the new editor moves fields between them).
    const holder = target.closest<HTMLElement>('[data-studio-panel]')?.dataset.studioPanel;
    if (holder && holder !== name) showTab(holder);
    let focusTarget: HTMLElement = target;
    // "N photos have no description" opens the first photo that lacks one.
    if (target.id === 'photos') focusTarget = Array.from(target.querySelectorAll<HTMLInputElement>('input[name^="photo_"][name$="_alt"]')).find((input) => !input.value.trim()) ?? target;
    // A field in a collapsed group or card is opened first, then focused.
    revealEditorTarget(focusTarget);
    const heading = target.closest<HTMLElement>('[data-studio-panel], .ed-step')?.querySelector<HTMLElement>('.ed-panel-title, .ed-card-head h2') ?? (target.matches('.ed-step') ? target.querySelector<HTMLElement>('h2') : null);
    const visible = (el: HTMLElement) => el.getClientRects().length > 0;
    // For a card, look in its body and never land on the card's own Collapse button.
    const scope = focusTarget.matches('[data-card-group]') ? focusTarget.querySelector<HTMLElement>('[data-card-body]') ?? focusTarget : focusTarget;
    const inner = focusTarget.matches(FOCUSABLE) ? focusTarget : Array.from(scope.querySelectorAll<HTMLElement>(FOCUSABLE)).find((el) => !el.matches('summary, [data-card-toggle]') && visible(el)) ?? heading;
    inner?.focus();
    (inner ?? target).scrollIntoView({ block: 'center' });
  });
  // The "Editor" link takes focus to the canvas.
  bar.querySelector('[data-editor-nav="editor"]')?.addEventListener('click', (event) => {
    event.preventDefault(); navCurrent = 'editor'; updateNav(); canvas.focus(); canvas.scrollIntoView({ block: 'start' });
  });

  // ---- preview dialog: a modal over the editor, with the existing private preview inside ----
  let opener: HTMLElement | null = null;
  const behind = () => [bar, body, menu, ...Array.from(root!.querySelectorAll<HTMLElement>('.studio-mobile-actions'))];
  function openPreview(from?: HTMLElement | null) {
    if (dialog.open) return;
    opener = from ?? (document.activeElement as HTMLElement | null);
    for (const el of behind()) el.inert = true;
    dialog.showModal();
    editorBus.refreshPreview();
    if (editOnPage) editOnPage.hidden = !canvasToggle || canvasToggle.hidden;
    editorBus.revealSelected();
    dialog.querySelector<HTMLElement>('[data-preview-close]')?.focus();
  }
  // Issue #347: from what is seen to where it can be typed on: the new editor, at the part now at the top of the preview.
  const editOnPage = dialog.querySelector<HTMLButtonElement>('[data-preview-edit]');
  const canvasToggle = root.querySelector<HTMLButtonElement>('[data-canvas-toggle]');
  editOnPage?.addEventListener('click', () => {
    let at: typeof editorBus.openAt = null;
    try {
      const doc = previewFrame.contentDocument;
      if (doc && (previewFrame.contentWindow?.scrollY ?? 0) > 0) {
        const seen = [...doc.querySelectorAll<HTMLElement>('#article-body > *')].find((el) => el.getBoundingClientRect().bottom > 40);
        if (seen) at = { id: seen.closest<HTMLElement>('[data-module-id]')?.dataset.moduleId ?? seen.querySelector<HTMLElement>('[data-module-id]')?.dataset.moduleId, text: (seen.textContent ?? '').trim().slice(0, 60) };
      }
    } catch {
      /* the frame went somewhere else: the new editor opens at the top */
    }
    closePreview(false);
    editorBus.openAt = at;
    if (root.dataset.editor !== 'canvas') canvasToggle?.click();
    else editorBus.showPart();
  });
  let restoreFocus = true;
  function closePreview(restore = true) { if (dialog.open) { restoreFocus = restore; dialog.close(); for (const el of behind()) el.inert = false; } }
  editorBus.closePreview = closePreview;
  dialog.addEventListener('close', () => {
    for (const el of behind()) el.inert = false;
    if (restoreFocus) (opener && document.contains(opener) ? opener : root!.querySelector<HTMLElement>('[data-studio-preview]'))?.focus();
    restoreFocus = true;
  });
  dialog.addEventListener('click', (event) => { if (event.target === dialog) closePreview(); });
  // Focus inside the preview frame is outside the dialog's own keyboard handling, so Escape is listened for there too.
  previewFrame.addEventListener('load', () => previewFrame.contentDocument?.addEventListener('keydown', (event) => { if (event.key === 'Escape') closePreview(); }));
  for (const control of root.querySelectorAll<HTMLElement>('[data-studio-preview]')) control.addEventListener('click', () => openPreview(control));
  for (const close of root.querySelectorAll('[data-preview-close]')) close.addEventListener('click', () => closePreview());

  // ---- keyboard: "/" jumps to the module search ----
  document.addEventListener('keydown', (event) => {
    if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented || dialog.open) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest('input,textarea,select,[contenteditable]')) return;
    const search = document.getElementById('module-library-search') as HTMLInputElement | null;
    if (!editable || !search || !search.getClientRects().length && editorBus.panel?.active() || document.getElementById('module-workspace')?.hidden) return;
    event.preventDefault(); showTab('modules'); search.focus();
  });
  for (const add of root.querySelectorAll('[data-rail-add]')) add.addEventListener('click', () => { showTab('modules'); (document.getElementById('module-library-search') as HTMLElement | null)?.focus(); });

  // ---- controls outside the form's own markup (the sidebar's Story settings) still mark the draft changed ----
  root.addEventListener('input', (event) => {
    const target = event.target as HTMLElement | null;
    if (!target || form.contains(target) || (target as HTMLInputElement).form !== form || target.closest('[data-editor-local]')) return;
    form.dispatchEvent(new Event('input', { bubbles: true }));
  });

  // ---- what the page shows about the draft follows what is typed ----
  const saveStatus = document.getElementById('save-status');
  const mobileSaveStatus = document.querySelector('[data-mobile-save-status]');
  if (saveStatus && mobileSaveStatus) {
    const reflect = () => { mobileSaveStatus.textContent = saveStatus.textContent; };
    reflect();
    new MutationObserver(reflect).observe(saveStatus, { childList: true, subtree: true, characterData: true });
  }
  const bodyField = document.getElementById('f-body') as HTMLTextAreaElement;
  const blocksField = document.getElementById('story-blocks') as HTMLInputElement;
  // What the tab with the story's details is called here (the new editor: Details).
  const detailsName = () => (editorBus.panel?.active() ? 'Details' : 'Story settings');
  // The one-line summaries of the collapsed step cards, the key points count and the photo layout name.
  // (Looked for on the whole editor: the new editor moves these into its header and panel.)
  const cardSummary = (name: string) => root!.querySelector<HTMLElement>(`[data-card-summary="${name}"]`);
  function refreshCardSummaries() {
    // Counted each time: the new editor adds photos without a reload (issue #222).
    const photoCount = root!.querySelectorAll('ol.ed-photos > li').length;
    const value = (name: string) => ((form!.elements.namedItem(name) as HTMLInputElement | null)?.value ?? '').trim();
    const points = [0, 1, 2].filter((i) => value(`keyPoint${i}`)).length;
    const counter = root!.querySelector('[data-kp-count]'); if (counter) counter.textContent = String(points);
    const details = cardSummary('details');
    if (details) details.textContent = [value('title') || 'No headline yet', points ? `${points} key ${points === 1 ? 'point' : 'points'}` : ''].filter(Boolean).join(' · ');
    const layoutInput = root!.querySelector<HTMLInputElement>('input[name="photoLayout"]:checked');
    const layoutName = layoutInput?.closest('label')?.querySelector('.lay-name')?.textContent ?? '';
    const layoutLabel = root!.querySelector('[data-layout-name]'); if (layoutLabel) layoutLabel.textContent = layoutName;
    const photos = cardSummary('photos');
    if (photos) photos.textContent = photoCount ? [`${photoCount} ${photoCount === 1 ? 'photo' : 'photos'}`, layoutName].filter(Boolean).join(' · ') : 'No photos yet';
    const story = cardSummary('story');
    if (story) {
      const modules = document.getElementById('module-count')?.textContent?.trim();
      const modular = document.getElementById('split')?.dataset.mode === 'modules';
      const words = bodyField.value.trim() ? bodyField.value.trim().split(/\s+/).length : 0;
      story.textContent = modular ? `${modules || 0} ${modules === '1' ? 'module' : 'modules'}` : words ? `Markdown · ${words} ${words === 1 ? 'word' : 'words'}` : 'No text yet';
    }
  }
  const moduleCount = document.getElementById('module-count');
  if (moduleCount) new MutationObserver(refreshCardSummaries).observe(moduleCount, { childList: true, characterData: true, subtree: true });
  // The Announcement section only applies to announcements and events; without JavaScript it is simply shown.
  const announcementGroup = root.querySelector<HTMLElement>('[data-announcement-group]');
  const kindRadios = Array.from(form.querySelectorAll<HTMLInputElement>('input[type="radio"][name="announcementKind"]'));
  const currentKind = () => kindRadios.find((r) => r.checked)?.value ?? 'story';
  const liveGroup = root.querySelector<HTMLElement>('[data-live-group]');
  const typedGroups = (['document', 'audio'] as const).map((type) => [type, root.querySelector<HTMLElement>(type === 'audio' ? '[data-episode-group]' : '[data-document-group]')] as const);
  const typeNote = root.querySelector<HTMLElement>('[data-type-note]');
  const isNotice = (kind: string) => kind === 'announcement' || kind === 'event';
  const syncAnnouncementGroup = () => {
    if (!kindRadios.length) return;
    const kind = currentKind();
    if (announcementGroup) announcementGroup.hidden = !isNotice(kind);
    if (liveGroup) liveGroup.hidden = kind !== 'live';
    for (const [type, group] of typedGroups) if (group) group.hidden = kind !== type;
    if (typeNote) { typeNote.textContent = isContentType(kind) ? TYPE_NOTE[kind] : ''; typeNote.hidden = !isContentType(kind); }
  };
  const KIND_BACK: Record<string, [string, string]> = { story: ['/admin', 'Stories'], announcement: ['/admin/announcements', 'Announcements'], event: ['/admin/events', 'Events'], ...Object.fromEntries(CONTENT_TYPES.map((t) => [t, [typeListPath(t), TYPE_PLURAL[t]] as [string, string]])) };
  const syncKindBack = () => {
    const back = document.querySelector<HTMLAnchorElement>('[data-kind-back]');
    const [href, label] = KIND_BACK[currentKind()] ?? KIND_BACK.story;
    if (back) { back.href = href; back.textContent = `\u2190 ${label}`; }
  };
  let lastKind = currentKind();
  const NOTICE_FIELDS = ['eventDate', 'eventLocation', 'announcementVideo', ...[0, 1, 2].flatMap((i) => [`announcementLink${i}Label`, `announcementLink${i}Url`])];
  const LIVE_FIELDS = ['liveStart', 'liveEnd', 'liveUrl'];
  const filled = (names: string[]) => names.some((name) => (form.elements.namedItem(name) as HTMLInputElement | null)?.value.trim());
  // Going through the choices with the arrow keys must not carry the focus off to a date field at each one.
  let byKey = false;
  root.addEventListener('keydown', (event) => { if ((event.target as HTMLInputElement | null)?.name === 'announcementKind') byKey = true; }, true);
  root.addEventListener('pointerdown', () => { byKey = false; }, true);
  // Choosing Story clears the event details, so ask first. Runs in the capture phase so a "Cancel" stops autosave from ever seeing the change.
  root.addEventListener('input', (event) => {
    const radio = event.target as HTMLInputElement | null;
    if (!radio || radio.name !== 'announcementKind' || radio.type !== 'radio') return;
    const leavesNotice = isNotice(lastKind) && !isNotice(radio.value) && filled(NOTICE_FIELDS);
    const leavesLive = lastKind === 'live' && radio.value !== 'live' && filled(LIVE_FIELDS);
    if (leavesNotice || leavesLive) {
      const what = leavesNotice ? 'The event date, location, links and video will be cleared.' : 'The live stream times and watch link will be cleared.';
      const to = radio.value === 'story' ? 'a story' : isContentType(radio.value) ? TYPE_LABEL[radio.value].toLowerCase() : radio.value;
      if (!window.confirm(`Change this to ${to}? ${what} You can bring them back from History` + (editorBus.panel?.active() ? '.' : ' in Settings.'))) {
        kindRadios.forEach((r) => { r.checked = r.value === lastKind; });
        kindRadios.find((r) => r.checked)?.focus();
        event.stopImmediatePropagation();
        return;
      }
      for (const name of leavesNotice ? NOTICE_FIELDS : LIVE_FIELDS) {
        const field = form.elements.namedItem(name) as HTMLInputElement | null; if (field) field.value = '';
      }
    }
    lastKind = radio.value;
    syncAnnouncementGroup(); syncKindBack();
    if (radio.value === 'event') {
      showTab('settings');
      const date = form.elements.namedItem('eventDate') as HTMLInputElement | null;
      if (date && !byKey) { revealEditorTarget(date); date.focus(); }
    }
    if (radio.value === 'document') showTab('settings');
    if (radio.value === 'live') {
      showTab('settings');
      const start = form.elements.namedItem('liveStart') as HTMLInputElement | null;
      if (start && !byKey) { revealEditorTarget(start); start.focus(); }
    }
  }, true);
  syncAnnouncementGroup();
  // Story design (issue #193): the note follows the choice, the content type and the first photo's zoom and fit as they are
  // changed; after each save the server says what it sees (the same rule), including whether the photo sits in the text.
  const designGroup = root.querySelector<HTMLElement>('[data-design-group]');
  const designAnnounce = document.getElementById('design-announce');
  const syncDesignNote = () => {
    const note = designGroup?.querySelector<HTMLElement>('[data-design-note]');
    if (!designGroup || !note) return;
    const data = designGroup.dataset;
    const number = (value: string | undefined) => (value ? Number(value) : undefined);
    const zoom = data.lead ? document.querySelector<HTMLInputElement>(`input[name="photo_${data.lead}_zoom"]`) : null;
    const whole = data.lead ? document.querySelector<HTMLInputElement>(`input[type="checkbox"][name="photo_${data.lead}_fit"]`) : null;
    const photo = { present: !!data.lead, inline: data.inline === '1', width: number(data.width), height: number(data.height), zoom: number(zoom?.value ?? data.zoom), fit: whole ? (whole.checked ? 'contain' : 'cover') : data.fit };
    const problem = isContentType(currentKind()) ? 'type' : designProblem(kindRadios.length ? currentKind() !== 'story' : data.announcement === '1', photo);
    const chosen = document.querySelector<HTMLInputElement>('input[name="storyDesign"]:checked')?.value ?? 'standard';
    const text = designNoteText(chosen, problem, photo);
    if (note.textContent === text) return; // said only when it changes
    note.textContent = text;
    // Someone writing a Standard story isn't told about designs they didn't ask for; the note itself stays visible.
    if (designAnnounce) designAnnounce.textContent = chosen === 'standard' ? '' : text || 'Feature and Photo essay can be used now.';
  };
  form.addEventListener('input', syncDesignNote);
  root.addEventListener('change', syncDesignNote);
  form.addEventListener('editor:design', (event) => {
    if (!designGroup) return;
    const { lead, photo, announcement } = (event as CustomEvent<{ lead: number | null; announcement: boolean; photo: { inline?: boolean; width?: number; height?: number; zoom?: number; fit?: string } }>).detail;
    const set = (name: string, value: string | number | undefined | null) => { if (value === undefined || value === null || value === '') delete designGroup.dataset[name]; else designGroup.dataset[name] = String(value); };
    set('lead', lead); set('width', photo.width); set('height', photo.height); set('zoom', photo.zoom); set('fit', photo.fit);
    set('inline', photo.inline ? '1' : ''); set('announcement', announcement ? '1' : '');
    syncDesignNote();
  });
  // A thumbnail without a description says so, and stops saying so as soon as one is typed.
  root.addEventListener('input', (event) => {
    const field = event.target as HTMLInputElement | null;
    const match = field?.name?.match(/^photo_(\d+)_alt$/);
    if (match) { const badge = root.querySelector<HTMLElement>(`[data-photo-noalt="${match[1]}"]`); if (badge) badge.hidden = !!field!.value.trim(); }
  });
  // A field that blocks the browser's own validation must never sit in a collapsed group where nothing says why.
  document.addEventListener('invalid', (event) => {
    const field = event.target as Element;
    const panel = field.closest<HTMLElement>('[data-studio-panel]');
    if (panel?.hidden) showTab(panel.dataset.studioPanel!); // the sidebar tab that holds the field
    revealEditorTarget(field);
  }, true);
  // Issue #259: the same rule as publishing, on the form as it stands.
  const typeMissing = (kind: string, value: (name: string) => string): Record<string, boolean> => {
    const type = isContentType(kind) ? kind : '';
    let blocks: { type: string; file?: unknown; url?: unknown; content?: unknown[][] }[] = [];
    try { blocks = JSON.parse(value('storyBlocks') || '[]'); } catch { /* keeps what was shown */ }
    const all = (list: typeof blocks): typeof blocks => list.flatMap((b) => [b, ...((b.content ?? []) as (typeof blocks)[]).flatMap(all)]);
    const missing = type ? typeProblem(type, { blocks: all(blocks), photos: document.querySelectorAll('[data-photo-item]').length, live: { start: value('liveStart'), url: value('liveUrl') }, document: document.querySelector('[data-document-file]') ? { file: '', bytes: 1 } : null }) : null;
    return Object.fromEntries(CONTENT_TYPES.map((t) => [`${t}_type_missing`, missing === `${t}_type_missing`]));
  };
  /** A recording with no transcript, in the builder's hidden field (issue #304: shown only where one is required). */
  const untranscribed = (json: string): boolean => {
    let found = false;
    try { JSON.parse(json || '[]', (_key, v) => { if (v && lacksTranscript(v)) found = true; return v; }); } catch { /* half written: the save says */ }
    return found;
  };
  form.addEventListener('input', () => {
    refreshCardSummaries();
    const value = (name: string) => ((form.elements.namedItem(name) as HTMLInputElement | HTMLSelectElement | null)?.value ?? '').trim();
    const storyTitle = value('title') || (root.dataset.untitled ?? 'Untitled story');
    const author = value('author') || `Add an author in ${detailsName()}`;
    for (const el of document.querySelectorAll<HTMLElement>('.ed-headline')) { el.textContent = storyTitle; el.title = storyTitle; }
    const reviewTitle = document.querySelector('[data-review-title]'); if (reviewTitle) reviewTitle.textContent = storyTitle;
    const reviewAuthor = document.querySelector('[data-review-author]'); if (reviewAuthor) reviewAuthor.textContent = author;
    const sectionSelect = form.elements.namedItem('section') as HTMLSelectElement | null, areaSelect = form.elements.namedItem('area') as HTMLSelectElement | null;
    const area = areaSelect?.value && !areaSelect.selectedOptions[0]?.hidden ? areaSelect.selectedOptions[0]?.textContent ?? '' : '';
    const sectionText = sectionSelect?.value ? [sectionSelect.selectedOptions[0]?.textContent, area].filter(Boolean).join(' · ') : '';
    const line = [sectionText, value('author'), value('date'), value('church')].filter(Boolean).join(' · ');
    for (const el of document.querySelectorAll('[data-details-text]')) el.textContent = line || 'Section, author and date are set in Story settings.';
    const missing: Record<string, boolean> = { title: !value('title'), author: !value('author'), section: !value('section'), date: !value('date'), body: !bodyField.value.trim() && value('announcementKind') !== 'document', eventDate: value('announcementKind') === 'event' && !value('eventDate'), summary: !value('dek') && !(document.querySelector('[data-notices-exempt]') && ['announcement', 'event'].includes(value('announcementKind'))), transcript: untranscribed(value('storyBlocks')), ...typeMissing(value('announcementKind'), value) };
    const second = document.querySelector<HTMLElement>('[data-second-person]'); if (second) second.hidden = false; // issue #304: a change of theirs ends an approval
    for (const li of document.querySelectorAll<HTMLElement>('[data-problem]')) li.hidden = !missing[li.dataset.problem!];
    const list = document.querySelector<HTMLElement>('.ed-problems'), ok = document.querySelector<HTMLElement>('.ed-ok');
    if (list && ok) { const any = Array.from(list.children).some((li) => !(li as HTMLElement).hidden); list.hidden = !any; ok.hidden = any; }
  });

  // ---- start: the layout, then the tab the address or the last action asks for ----
  const notice = new URLSearchParams(location.search).get('n');
  applyLayout();
  updateSticky();
  refreshCardSummaries(); // the builder may already have started an empty story with its first paragraph
  const wanted = location.hash.slice(1);
  let emptyStory = false;
  try { emptyStory = !!JSON.parse(document.getElementById('story-builder-data')?.textContent || '{}').emptyStory; } catch { /* the page still works */ }
  const initial = tabs().some((t) => t.dataset.studioTab === wanted && !t.hidden) ? wanted : notice === 'published' && editable ? 'review' : editable ? (emptyStory ? 'module' : 'modules') : 'settings';
  showTab(initial);
  ready = true;
  // After a photo action the page comes back to the photos.
  if (['photos', 'uploaded', 'photo_moved', 'photos_markers', 'photo_replaced', 'photo_unchanged'].includes(notice ?? '') && !location.hash) { const photosCard = document.getElementById('photos'); revealEditorTarget(photosCard); photosCard?.scrollIntoView({ block: 'start' }); }
}
