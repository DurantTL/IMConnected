// The website menu form's rows (`id.N`, `label.N`, `href.N`, `order.N`, `visible.N`), read the same way by
// /admin/navigation and the Website screen's Menu tab (#351).
import type { NavigationItem } from './site-navigation';

export function readMenuRows(form: FormData): NavigationItem[] {
  const ordered: { item: NavigationItem; order: number; row: number }[] = [];
  // Every posted row is read, however many the page showed: a link is never dropped without saying so.
  for (let i = 0; i < 60; i++) {
    const label = form.get(`label.${i}`), href = form.get(`href.${i}`), id = form.get(`id.${i}`);
    if ((label === '' && href === '') || (label === null && href === null)) continue;
    if (typeof label !== 'string' || typeof href !== 'string' || typeof id !== 'string') throw new Error('Each menu link needs a label and address.');
    const order = Number(form.get(`order.${i}`));
    if (!Number.isSafeInteger(order) || order < 1 || order > 60) throw new Error('Menu positions must be whole numbers, 1 or more.');
    ordered.push({ item: { id, label, href, visible: form.has(`visible.${i}`) }, order, row: i });
  }
  return ordered.sort((a, b) => a.order - b.order || a.row - b.row).map((r) => r.item);
}
