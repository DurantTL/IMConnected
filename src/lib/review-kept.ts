// What someone typed on the Review screen (issue #252) when the save was refused, so the screen they come back to can
// still show it, with or without JavaScript. Held in memory in the one server process, for its own writer only, never
// logged; dropped by their next save of that draft, after an hour, or with a restart.
export interface KeptWords { title: string; dek: string; body: string | null; alts: [number, string][] }

const KEEP_MS = 60 * 60 * 1000;
const MOST = 200;
const kept = new Map<string, { at: number; words: KeptWords }>();
const key = (userId: number, draftId: number) => `${userId}:${draftId}`;

export function keepWords(userId: number, draftId: number, form: FormData): void {
  if (!form.has('title')) return;
  const str = (name: string) => { const v = form.get(name); return typeof v === 'string' ? v.slice(0, 40_000) : ''; };
  const alts = [...form.keys()].flatMap((k): [number, string][] => { const m = /^photo_(\d{1,12})_alt$/.exec(k); return m && str(k) ? [[Number(m[1]), str(k)]] : []; });
  forgetWords(userId, draftId);
  if (kept.size >= MOST) kept.delete(kept.keys().next().value!);
  kept.set(key(userId, draftId), { at: Date.now(), words: { title: str('title'), dek: str('dek'), body: form.has('body') ? str('body') : null, alts } });
}

export function keptWords(userId: number, draftId: number): KeptWords | undefined {
  const found = kept.get(key(userId, draftId));
  return found && Date.now() - found.at < KEEP_MS ? found.words : undefined;
}

export const forgetWords = (userId: number, draftId: number): void => { kept.delete(key(userId, draftId)); };
