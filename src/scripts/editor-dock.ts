// The story editor's floating messages (issue #182): "not saved", "signed out" and "also editing". Keeps them above the
// phone's action bar, lets the two that stay be folded to one line, and keeps the focused control out from under them.
export interface Dock {
  /** A message that appears is shown in full, even if an earlier one was folded away. */
  unfold(message: HTMLElement): void;
}

export function startDock(): Dock {
  const dock = document.getElementById('ed-dock');
  if (!dock) return { unfold: () => {} };
  const studio = dock.closest<HTMLElement>('.editor-studio')!;
  const bar = studio.querySelector<HTMLElement>('.studio-mobile-actions');
  const basePadding = parseFloat(getComputedStyle(studio).paddingBottom) || 0;

  const fold = (message: HTMLElement, folded: boolean) => {
    message.querySelector<HTMLElement>('[data-msg-full]')!.hidden = folded;
    message.querySelector<HTMLElement>('[data-msg-show]')!.hidden = !folded;
  };
  for (const message of dock.querySelectorAll<HTMLElement>('.ed-conflict')) {
    message.querySelector('[data-msg-hide]')!.addEventListener('click', () => { fold(message, true); message.querySelector<HTMLElement>('[data-msg-show]')!.focus(); });
    message.querySelector('[data-msg-show]')!.addEventListener('click', () => { fold(message, false); message.querySelector<HTMLElement>('[data-msg-hide]')!.focus(); });
  }

  /** The box the visible messages cover, or null. */
  function covered() {
    const rects = Array.from(dock!.children, (child) => child.getBoundingClientRect()).filter((r) => r.height);
    if (!rects.length) return null;
    // On a short screen the messages scroll inside the dock, so only the dock's own box covers anything.
    return { top: Math.max(dock!.getBoundingClientRect().top, Math.min(...rects.map((r) => r.top))), left: Math.min(...rects.map((r) => r.left)), right: Math.max(...rects.map((r) => r.right)) };
  }
  // On a focus change the control is moved clear of the messages. When a message arrives by itself, the page is only moved
  // if the control being used would be completely hidden (WCAG 2.4.11), so nothing jumps under someone who can still see it.
  function clear(onlyIfHidden: boolean) {
    // Never between a press and its release: the control would slide out from under the finger or mouse.
    if (down) return;
    const el = document.activeElement;
    const box = covered();
    if (!box || !(el instanceof HTMLElement) || el === document.body || dock!.contains(el) || bar?.contains(el)) return;
    // The new editor's page is one tall frame (issue #221): what matters in it is where the caret is.
    const rect = () => (el as HTMLElement & { focusRect?: () => DOMRect | null }).focusRect?.() ?? el.getBoundingClientRect();
    const r = rect();
    if (!r.height || r.right <= box.left || r.left >= box.right || r.bottom <= box.top) return;
    const hidden = () => { const now = rect(); return now.top >= box.top - 1 && now.left >= box.left - 4 && now.right <= box.right + 4; };
    if (onlyIfHidden && !hidden()) return;
    // A panel with its own scrolling (the new editor's) is scrolled first: the page behind it would not move it.
    const own = el.closest<HTMLElement>('[data-studio-panel]');
    if (own && own.scrollHeight > own.clientHeight + 1) own.scrollTop += r.bottom - box.top + 8;
    const after = rect();
    const by = Math.min(after.bottom - box.top + 8, after.top - 8);
    if (by > 0) window.scrollBy({ top: by, behavior: 'instant' });
    // Something that does not scroll with the page (the sidebar): fold the messages instead.
    if (hidden()) for (const message of dock!.querySelectorAll<HTMLElement>('.ed-conflict:not([hidden])')) fold(message, true);
  }
  // Focus that a mouse, pen or finger put somewhere is where the person is already looking: the page stays put. Keyboard
  // focus, and focus moved to anything else (by a script or a screen reader), is still brought clear. `:focus-visible`
  // can't tell them apart (it matches a clicked text box), so the presses are watched.
  let down = false;
  let padding = '';
  let pressed: Node | null = null;
  // The scroll padding goes too while pressed: dragging a selection into it would make the browser scroll by itself.
  const release = () => {
    if (!down) return;
    down = false;
    document.documentElement.style.scrollPaddingBottom = padding;
  };
  document.addEventListener('pointerdown', (e) => { down = true; pressed = e.target as Node; document.documentElement.style.scrollPaddingBottom = ''; }, true);
  document.addEventListener('keydown', () => { release(); pressed = null; }, true);
  for (const type of ['pointerup', 'pointercancel', 'contextmenu']) document.addEventListener(type, release, true);
  window.addEventListener('blur', release);
  const byPointer = (el: Element) => !!pressed && (el.contains(pressed) || Array.from((el as HTMLInputElement).labels ?? []).some((label) => label.contains(pressed)));
  document.addEventListener('focusin', (e) => {
    const el = e.target as Element;
    // Asked again after the frame: on a touch screen the focus arrives after the finger has lifted.
    requestAnimationFrame(() => { if (!byPointer(el)) clear(false); });
  });

  // Tab inside a date field moves between its parts: no focus event, but the browser scrolls it, without the padding.
  document.addEventListener('keydown', (e) => { if (e.key === 'Tab') requestAnimationFrame(() => clear(true)); });

  function place() {
    const barHeight = bar?.offsetHeight ?? 0;
    dock!.style.bottom = barHeight ? `${barHeight + 8}px` : '';
    // Level with the editor, so it never sits over the dashboard's side menu.
    dock!.style.left = `${Math.max(12, Math.round(studio.getBoundingClientRect().left))}px`;
    const height = dock!.offsetHeight;
    // On the Review screen the dock stands above the dashboard's own bar, so where it starts counts too.
    const room = height ? Math.max(barHeight + height + 16, Math.round(window.innerHeight - dock!.getBoundingClientRect().top)) : 0;
    padding = room ? `${room}px` : '';
    if (!down) document.documentElement.style.scrollPaddingBottom = padding;
    // Room to scroll what is under the messages into view. Taken back only when that cannot move the page.
    const now = parseFloat(getComputedStyle(studio).paddingBottom) || 0;
    const want = Math.max(room, basePadding);
    const page = document.documentElement;
    if (want > now || (want < now && window.scrollY + window.innerHeight <= page.scrollHeight - (now - want))) {
      studio.style.paddingBottom = want > basePadding ? `${want}px` : '';
    }
    clear(true);
  }
  if ('ResizeObserver' in window) {
    const watch = new ResizeObserver(place);
    watch.observe(dock);
    watch.observe(studio);
    if (bar) watch.observe(bar);
  }

  return { unfold: (message) => fold(message, false) };
}
