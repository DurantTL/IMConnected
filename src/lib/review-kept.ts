// What someone typed on the Review screen (issue #252) when a step was refused, so the screen they come back to can still
// show it, with or without JavaScript. Held in memory in the one server process, for its own writer only, never logged;
// dropped by their next save or finished step of that draft, after an hour, or with a restart.
export interface KeptWords { title: string | null; dek: string | null; body: string | null; alts: [number, string][]; reviewNote: string; note: string; publishAt: string }

const KEEP_MS = 60 * 60 * 1000;
const MOST = 200, MOST_EACH = 20;
const kept = new Map<string, { at: number; userId: number; words: KeptWords }>();
const key = (userId: number, draftId: number) => `${userId}:${draftId}`;

/** `saved`: the words themselves were saved before the step was refused, so only the note and the time are kept. */
export function keepWords(userId: number, draftId: number, form: FormData, saved: boolean): void {
  const str = (name: string) => { const v = form.get(name); return typeof v === 'string' ? v.slice(0, 40_000) : ''; };
  const word = (name: string) => (!saved && form.has(name) ? str(name) : null);
  const alts = saved ? [] : [...form.keys()].flatMap((k): [number, string][] => { const m = /^photo_(\d{1,12})_alt$/.exec(k); return m && str(k) ? [[Number(m[1]), str(k)]] : []; });
  const words: KeptWords = { title: word('title'), dek: word('dek'), body: word('body'), alts, reviewNote: str('review_note').trim(), note: str('note').trim(), publishAt: str('publish_at').slice(0, 40) };
  forgetWords(userId, draftId);
  if (words.title === null && !words.reviewNote && !words.note && !words.publishAt) return;
  for (const [k, v] of kept) if (Date.now() - v.at >= KEEP_MS) kept.delete(k);
  // One person can't push out everyone else's.
  const own = [...kept].filter(([, v]) => v.userId === userId);
  if (own.length >= MOST_EACH) kept.delete(own[0][0]);
  else if (kept.size >= MOST) kept.delete(kept.keys().next().value!);
  kept.set(key(userId, draftId), { at: Date.now(), userId, words });
}

export function keptWords(userId: number, draftId: number): KeptWords | undefined {
  const found = kept.get(key(userId, draftId));
  return found && Date.now() - found.at < KEEP_MS ? found.words : undefined;
}

export const forgetWords = (userId: number, draftId: number): void => { kept.delete(key(userId, draftId)); };
