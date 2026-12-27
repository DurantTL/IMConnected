// The appearance screen with JavaScript (issue #282): style sets fill the choices in place, and a preview beside them
// (on a phone, on demand) follows every change. It posts the form to the ordinary preview route, which saves nothing, and
// shows the answer in a frame that runs no scripts. Without this file the same buttons post the page and open a tab.
import { DESIGN_FIELDS, MOTION_SETS, STYLE_SETS, mergeGroup, motionSetOf, setOf, type Design } from '../lib/site-design';

const form = document.querySelector<HTMLFormElement>('#appearance-form');
const panel = document.querySelector<HTMLElement>('[data-preview]');
if (form && panel) start(form, panel);

function start(form: HTMLFormElement, panel: HTMLElement) {
  const layout = panel.parentElement!, open = document.querySelector<HTMLButtonElement>('[data-preview-open]')!;
  const close = panel.querySelector<HTMLButtonElement>('[data-preview-close]')!, pick = panel.querySelector<HTMLSelectElement>('[data-preview-page]')!;
  const box = panel.querySelector<HTMLElement>('[data-frame]')!, frame = box.querySelector('iframe')!;
  const status = panel.querySelector<HTMLElement>('[data-preview-status]')!, staged = form.querySelector<HTMLElement>('[data-staged]')!;
  const select = (key: string) => form.querySelector<HTMLSelectElement>(`select[data-field="${key}"]`)!;
  const current = (): Design => Object.fromEntries(DESIGN_FIELDS.map((f) => [f.key, select(f.key).value]).filter(([, v]) => v));
  const wide = matchMedia('(min-width: 1100px)');
  let width = 1280, timer = 0, turn = 0;

  const sheet = (key: string, file: 'head' | 'text') => {
    const href = `/site-design/fonts/${key}/${file}.css`;
    if (key && !document.querySelector(`link[href="${href}"]`)) document.head.append(Object.assign(document.createElement('link'), { rel: 'stylesheet', href }));
  };
  const samples = () => {
    for (const [field, file, name, generic] of [['headFont', 'head', 'head', 'Georgia, serif'], ['textFont', 'text', 'text', 'system-ui, sans-serif']] as const) {
      const key = select(field).value;
      sheet(key, file);
      form.querySelector<HTMLElement>(`[data-sample="${name}"]`)!.style.fontFamily = key ? `'sd-${key}', 'sd-${key}-fb', ${generic}` : generic;
    }
    const chosen = setOf(current());
    const motion = motionSetOf(current());
    for (const b of form.querySelectorAll<HTMLButtonElement>('.sd-set')) b.setAttribute('aria-pressed', String(b.value === (b.name === 'motion' ? motion : chosen)));
  };

  const scale = () => {
    const s = Math.min(1, box.clientWidth / width);
    Object.assign(frame.style, { width: `${width}px`, height: `${box.clientHeight / s}px`, transform: `scale(${s})`, left: `${Math.max(0, (box.clientWidth - width * s) / 2)}px` });
  };
  const visible = () => wide.matches || panel.classList.contains('is-open');
  async function show() {
    if (!visible()) return;
    const mine = ++turn, data = new FormData(form);
    data.delete('set');
    data.set('page', pick.value);
    status.textContent = 'Updating the preview…';
    try {
      const res = await fetch('/admin/appearance/preview', { method: 'POST', body: new URLSearchParams(data as unknown as Record<string, string>), credentials: 'same-origin' });
      const html = await res.text();
      if (mine !== turn) return;
      if (!res.ok || !res.headers.get('content-type')?.includes('text/html')) throw new Error();
      const at = frame.contentWindow?.scrollY ?? 0;
      // Links go nowhere here, and the "Preview: not saved" bar is said by this panel instead.
      frame.onload = () => { frame.contentWindow?.scrollTo(0, at); };
      frame.srcdoc = html.replace('<head>', '<head><base target="_blank"><style>.appearance-preview{display:none}</style>');
      status.textContent = 'Not saved. This is how it would look.';
    } catch {
      if (mine === turn) status.textContent = 'The preview could not be loaded. Your choices are kept; try the Preview button below.';
    }
  }
  const later = () => { clearTimeout(timer); timer = window.setTimeout(() => void show(), 350); };
  const changed = (words = 'Not saved yet.') => { staged.hidden = false; staged.textContent = words; samples(); later(); };

  form.addEventListener('change', (e) => {
    const t = e.target as HTMLElement;
    if (t.matches('[name="story"], [name="section"]')) { later(); return; }
    changed();
  });
  form.addEventListener('click', (e) => {
    const button = (e.target as Element).closest<HTMLButtonElement>('button[name="set"], button[name="motion"]');
    if (!button) return;
    e.preventDefault();
    const motion = button.name === 'motion';
    const found = button.value === 'today' ? { label: motion ? 'Today’s movement' : 'Today’s look', design: {} as Design }
      : (motion ? MOTION_SETS : STYLE_SETS).find((s) => s.key === button.value)!;
    const next = mergeGroup(current(), found.design, motion);
    for (const f of DESIGN_FIELDS) select(f.key).value = next[f.key] ?? '';
    changed(`${found.label} is filled in below. It is not saved yet.`);
  });
  pick.addEventListener('change', () => { frame.contentWindow?.scrollTo(0, 0); void show(); });
  for (const b of panel.querySelectorAll<HTMLButtonElement>('[data-width]')) b.addEventListener('click', () => {
    width = Number(b.dataset.width);
    for (const o of panel.querySelectorAll('[data-width]')) o.setAttribute('aria-pressed', String(o === b));
    scale();
  });

  // On a narrow screen the preview covers the page until it is closed.
  const set = (shown: boolean) => {
    panel.classList.toggle('is-open', shown);
    const modal = shown && !wide.matches;
    form.inert = modal;
    document.body.style.overflow = modal ? 'hidden' : '';
    if (modal) { panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-modal', 'true'); } else { panel.removeAttribute('role'); panel.removeAttribute('aria-modal'); }
  };
  open.addEventListener('click', () => { set(true); close.focus(); scale(); void show(); });
  close.addEventListener('click', () => { set(false); open.focus(); });
  panel.addEventListener('keydown', (e) => { if (e.key === 'Escape' && panel.classList.contains('is-open')) close.click(); });
  wide.addEventListener('change', () => { set(false); scale(); void show(); });

  panel.hidden = false;
  open.hidden = false;
  layout.classList.add('has-preview');
  new ResizeObserver(scale).observe(box);
  samples();
  void show();
}
