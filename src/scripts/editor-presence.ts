// "Someone else has this draft open" in the story editor (issue #182): a small heartbeat, the notice, and the "you are
// signed out" message. The heartbeat is not activity for the idle timeout (see src/middleware.ts). It pauses while the tab
// is hidden, says goodbye when the page closes, and stops when the session ends.
/** Why nothing can be saved: the session ended, two-step sign-in is wanted again, or another person is signed in now. */
export type Lost = 'signed_out' | 'mfa' | 'other_user';

export interface Presence {
  /** A save (or the heartbeat) found one of the above. */
  lost(reason: Lost): void;
  /**
   * Asks now, before a button posts the page away: 'ok' to go ahead. Otherwise the post would be refused or never arrive,
   * and what was typed on the page would be gone with it.
   */
  check(): Promise<'ok' | 'lost' | 'gone' | 'unreachable'>;
  /** A save worked, so the session is fine. */
  ok(): void;
  isSignedOut(): boolean;
  /** This draft can no longer be changed here: no more heartbeats. */
  stop(): void;
}

const none: Presence = { lost: () => {}, ok: () => {}, isSignedOut: () => false, stop: () => {}, check: async () => 'ok' };

/** What the message says, what it says in bold, what to do, and the link. */
const LOST_WORDS: Record<Lost, [string, string, string, string]> = {
  signed_out: ['You’re signed out, so nothing can be saved right now.', 'Your text is still on this page.', 'Sign in with the same account, then come back to this tab: anything not yet saved is saved by itself.', 'Sign in again in a new tab'],
  mfa: ['Two-step sign-in is needed again, so nothing can be saved right now.', 'Your text is still on this page.', 'Finish signing in with the same account, then come back to this tab: anything not yet saved is saved by itself.', 'Sign in again in a new tab'],
  other_user: ['Someone else is signed in on this computer.', 'Your changes are not saved, but they are still on this page.', 'Open a new tab, sign them out and sign in as yourself. When you come back here, your changes will save.', 'Open my account page in a new tab'],
};

/**
 * What an answer to a save or heartbeat means. Only the app's own JSON (`ok: false`) proves anything: a proxy's or
 * Cloudflare's page with the same status, or a sign-in page reached by a redirect, is just a failed request.
 */
export const appRefused = (data: unknown): boolean => !!data && typeof data === 'object' && (data as { ok?: unknown }).ok === false;

export interface Other { name: string; editing: boolean }

/** "Ana", "Ana and Ben", "Ana and 2 others". */
const names = (list: Other[]) => (list.length < 3 ? list.map((o) => o.name).join(' and ') : `${list[0].name} and ${list.length - 1} others`);

export function presenceSentence(others: Other[]): string {
  const editing = others.filter((o) => o.editing), looking = others.filter((o) => !o.editing);
  const parts: string[] = [];
  if (editing.length) parts.push(`${names(editing)} ${editing.length === 1 ? 'is' : 'are'} also editing this`);
  if (looking.length) parts.push(`${names(looking)} also ${looking.length === 1 ? 'has' : 'have'} ${editing.length ? 'it' : 'this'} open`);
  return parts.join('. ');
}

export function startPresence(onSignedIn: () => void, onLost: (message: HTMLElement) => void = () => {}): Presence {
  const dock = document.getElementById('ed-dock');
  const url = dock?.dataset.presence;
  if (!dock || !url) return none;
  const beatMs = Number(dock.dataset.beat) || 20_000;
  const note = document.getElementById('presence-note')!;
  const live = document.getElementById('presence-live')!;
  const signedOut = document.getElementById('signed-out')!;
  // The person this page was opened by: the server refuses it under anyone else's session.
  const asUser = dock.closest<HTMLElement>('.editor-studio')?.dataset.user ?? '';
  const tab = Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => (b % 36).toString(36)).join('');

  let seq = 0, timer: number | undefined, busy = false, again = false, failures = 0, sentence = '';
  let state: 'on' | Lost | 'gone' = 'on';
  const isLost = () => state === 'signed_out' || state === 'mfa' || state === 'other_user';
  // The page has said goodbye: nothing more is sent until it is shown again (a heartbeat would undo the goodbye).
  let leaving = false;

  // Said once for each change of who is there, not on every heartbeat.
  function show(others: Other[]) {
    const next = presenceSentence(others);
    if (next === sentence) return;
    sentence = next;
    note.textContent = next;
    note.hidden = !next;
    live.textContent = next || 'No one else has this open now.';
  }
  const stopTimer = () => { window.clearTimeout(timer); timer = undefined; };
  function schedule() {
    stopTimer();
    if (state !== 'on' || leaving || document.hidden) return;
    const backOff = Math.min(2 ** failures, 6);
    timer = window.setTimeout(beat, Math.round(beatMs * (0.9 + Math.random() * 0.2) * backOff));
  }
  function lost(reason: Lost) {
    stopTimer();
    if (state === reason || state === 'gone') return;
    state = reason;
    show([]);
    const [what, still, next, link] = LOST_WORDS[reason];
    signedOut.querySelector('[data-signed-out-text]')!.textContent = what;
    signedOut.querySelector('[data-signed-out-still]')!.textContent = still;
    // The Review screen has no autosave: there the button is pressed again.
    signedOut.querySelector('[data-signed-out-next]')!.textContent = dock!.dataset.saves === 'press' ? next.replace('anything not yet saved is saved by itself', 'press the button again').replace('your changes will save', 'press the button again') : next;
    signedOut.querySelector('[data-sign-in-again]')!.textContent = link;
    onLost(signedOut);
    signedOut.hidden = false;
  }
  function ok() {
    if (!isLost()) return;
    state = 'on';
    signedOut.hidden = true;
    onSignedIn();
    void beat();
  }
  type Answer = { kind: 'ok'; others: Other[] } | { kind: 'lost'; why: Lost } | { kind: 'gone' } | { kind: 'unreachable' };
  async function ask(): Promise<Answer> {
    const abort = new AbortController();
    const give = window.setTimeout(() => abort.abort(), 15_000);
    try {
      const res = await fetch(url!, { method: 'POST', credentials: 'same-origin', body: new URLSearchParams({ tab, n: String(++seq) }), signal: abort.signal, headers: { Accept: 'application/json', 'X-Page-User': asUser } });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.ok === true) return { kind: 'ok', others: data.others };
      if (!appRefused(data)) return { kind: 'unreachable' };
      if (res.status === 401) return { kind: 'lost', why: 'signed_out' };
      if (res.status === 403 && data.reason === 'mfa') return { kind: 'lost', why: 'mfa' };
      if (res.status === 409 && data.reason === 'other_user') return { kind: 'lost', why: 'other_user' };
      return res.status === 404 ? { kind: 'gone' } : { kind: 'unreachable' };
    } catch {
      return { kind: 'unreachable' };
    } finally {
      window.clearTimeout(give);
    }
  }
  async function beat(): Promise<void> {
    stopTimer();
    if (state === 'gone' || leaving || document.hidden) return;
    if (busy) { again = true; return; }
    busy = true;
    const answer = await ask();
    busy = false;
    if (answer.kind === 'ok') {
      failures = 0;
      if (state !== 'on') { ok(); return; }
      show(answer.others);
    } else if (answer.kind === 'lost') lost(answer.why);
    else if (answer.kind === 'gone') { state = 'gone'; show([]); }
    // Old news is worse than none: after two misses the notice is taken down.
    else if (++failures >= 2) show([]);
    if (again) { again = false; void beat(); }
    else schedule();
  }
  async function check(): Promise<Answer['kind']> {
    const answer = await ask();
    if (answer.kind === 'ok') ok();
    else if (answer.kind === 'lost') lost(answer.why);
    return answer.kind;
  }

  document.addEventListener('visibilitychange', () => { if (document.hidden) stopTimer(); else void beat(); });
  // Signed in again in another window: coming back here finds out at once.
  window.addEventListener('focus', () => { if (isLost()) void beat(); });
  window.addEventListener('pagehide', () => {
    leaving = true;
    stopTimer();
    if (state === 'on') navigator.sendBeacon(url, new URLSearchParams({ tab, n: String(++seq), leave: '1' }));
  });
  window.addEventListener('pageshow', (e) => { if (e.persisted) { leaving = false; void beat(); } });

  void beat();
  const stop = () => { stopTimer(); state = 'gone'; show([]); signedOut.hidden = true; };
  return { lost, ok, isSignedOut: isLost, stop, check };
}
