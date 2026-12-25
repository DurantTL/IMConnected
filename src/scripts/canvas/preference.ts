// Which editor a person uses, remembered in this browser only, per person (computers are shared). Storage can be missing
// or throw; the classic editor is the answer whenever anything is unclear. No story text is ever kept here.
export const VIEW_KEY = 'imc.storyEditor.view.v1';
export type View = 'classic' | 'canvas';

function all(): Record<string, unknown> {
  try {
    const value = JSON.parse(window.localStorage.getItem(VIEW_KEY) ?? '{}') as unknown;
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  } catch { return {}; }
}
export const readView = (user: string): View => (user && all()[user] === 'canvas' ? 'canvas' : 'classic');
export function writeView(user: string, view: View): void {
  if (!user) return;
  try { window.localStorage.setItem(VIEW_KEY, JSON.stringify({ ...all(), [user]: view })); } catch { /* this visit only */ }
}
