// "Someone else has this draft open" (issue #182). A notice only, never a lock: the version check on every save is what
// protects the draft. Presence lives in memory in the one server process (it is worthless after a restart), so there is
// no table, no database write and no log line. Pure: the clock is passed in, and the only state is the map of tabs.

/** How often an open editor says it is still there (the browser adds a little jitter). */
export const PRESENCE_BEAT_MS = 20_000;
/** A tab that has said nothing for this long is gone. With one more beat before others hear, that is under 90 seconds. */
export const PRESENCE_TTL_MS = 65_000;
/** Most tabs remembered at once, across every draft; the longest silent one is dropped first. */
export const PRESENCE_MAX_ENTRIES = 2000;
/** Most tabs remembered for one person, so one account cannot push everyone else out. */
export const PRESENCE_MAX_TABS = 20;

/** Production values unless a test sets the environment variable (a whole number of milliseconds, 50 or more). */
export function presenceTiming(env: Record<string, string | undefined>): { beat: number; ttl: number } {
  const read = (value: string | undefined, fallback: number) => (value && /^\d{2,7}$/.test(value) && Number(value) >= 50 ? Number(value) : fallback);
  return { beat: read(env.PRESENCE_BEAT_MS, PRESENCE_BEAT_MS), ttl: read(env.PRESENCE_TTL_MS, PRESENCE_TTL_MS) };
}

interface Tab { draft: number; user: number; seen: number; first: number; seq: number; left: boolean }

export function createPresence(opts: { ttl: number; maxEntries?: number; maxTabs?: number }) {
  const maxEntries = opts.maxEntries ?? PRESENCE_MAX_ENTRIES, maxTabs = opts.maxTabs ?? PRESENCE_MAX_TABS;
  // Insertion order is "longest silent first": every message moves its tab to the end.
  const tabs = new Map<string, Tab>();
  const sweep = (now: number) => {
    for (const [key, tab] of tabs) {
      if (now - tab.seen < opts.ttl) break;
      tabs.delete(key);
    }
  };
  function put(draft: number, user: number, id: string, seq: number, left: boolean, now: number): void {
    sweep(now);
    const key = `${draft}:${user}:${id}`;
    const old = tabs.get(key);
    // A message that was overtaken (a heartbeat still on its way when the page said goodbye) changes nothing.
    if (old && seq <= old.seq) return;
    tabs.delete(key);
    if (!old) {
      const own = [...tabs].filter(([, t]) => t.user === user);
      if (own.length >= maxTabs) tabs.delete(own[0][0]);
      while (tabs.size >= maxEntries) tabs.delete(tabs.keys().next().value!);
    }
    tabs.set(key, { draft, user, seen: now, first: old && !old.left ? old.first : now, seq, left });
  }
  return {
    beat: (draft: number, user: number, id: string, seq: number, now = Date.now()) => put(draft, user, id, seq, false, now),
    leave: (draft: number, user: number, id: string, seq: number, now = Date.now()) => put(draft, user, id, seq, true, now),
    /** The other people with this draft open, in the order they arrived. Several tabs are one person. */
    others(draft: number, user: number, now = Date.now()): number[] {
      sweep(now);
      const found = new Map<number, number>();
      for (const t of tabs.values()) {
        if (t.draft !== draft || t.user === user || t.left) continue;
        found.set(t.user, Math.min(t.first, found.get(t.user) ?? t.first));
      }
      return [...found].sort((a, b) => a[1] - b[1] || a[0] - b[0]).map(([id]) => id);
    },
    /** Someone who may no longer open the draft is forgotten at once. */
    forget(draft: number, user: number): void {
      for (const [key, t] of tabs) if (t.draft === draft && t.user === user) tabs.delete(key);
    },
    size: () => tabs.size,
  };
}
