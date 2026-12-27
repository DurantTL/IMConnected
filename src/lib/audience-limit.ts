// Visitor numbers (issue #279): how fast counts are taken, and what is known to go wrong with that. In memory only. No
// database, so a test can load it. An address is a key here until a little after its last report, and is never written,
// logged or shown.
import { takeSlot } from './rate-window.ts';

export const PER_ADDRESS = 120, IN_ALL = 3000, ADDRESSES_MAX = 10_000;
/** The stretch the limits are for: a minute (AUDIENCE_LIMIT_MS is for tests). */
const windowMs = (): number => {
  const n = Number(process.env.AUDIENCE_LIMIT_MS);
  return Number.isFinite(n) && n >= 100 ? n : 60_000;
};

const byAddress = new Map<string, number[]>();
const inAll: number[] = [];
let timer: ReturnType<typeof setInterval> | undefined;

/** Forget every address whose last report is a whole minute old, or in the future (the clock was set back); with none left the timer stops. */
function sweep(now = Date.now()): void {
  for (const [key, hits] of byAddress) {
    const age = now - (hits.at(-1) ?? 0);
    if (age >= windowMs() || age < -1000) byAddress.delete(key);
  }
  if (byAddress.size || !timer) return;
  clearInterval(timer);
  timer = undefined;
}

/** How many addresses are held now (for tests). */
export const addressesHeld = (): number => byAddress.size;

/** May this address report another view now? */
export function allowed(address: string, now = Date.now()): boolean {
  // Swept four times a minute also when nobody reports any more, so an address stays a minute and a quarter at most.
  if (!timer) {
    timer = setInterval(sweep, windowMs() / 4);
    timer.unref?.();
  }
  if (byAddress.size >= ADDRESSES_MAX && !byAddress.has(address)) {
    sweep(now);
    if (byAddress.size >= ADDRESSES_MAX) byAddress.clear();
  }
  let hits = byAddress.get(address);
  if (!hits) byAddress.set(address, (hits = []));
  if (takeSlot(hits, now, PER_ADDRESS, windowMs()) && takeSlot(inAll, now, IN_ALL, windowMs())) return true;
  if (!hits.length) byAddress.delete(address);
  return false;
}

// ---------- what goes wrong ----------
let proxy = false;
let left = { day: '', views: 0 };

/** Notes that a proxy is passing visitors on while the server was not told of one. Only that; never an address. */
export function noteProxy(headers: Headers): void {
  if (proxy || process.env.TRUST_PROXY === 'true' || process.env.TRUST_PROXY === 'cloudflare') return;
  proxy = ['x-forwarded-for', 'forwarded', 'x-real-ip', 'cf-connecting-ip'].some((name) => headers.has(name));
}

/** One report past the limits, on this day. */
export function noteLeftOut(day: string): void {
  if (left.day !== day) left = { day, views: 0 };
  left.views++;
}

/** For the Audience screens: is a proxy unannounced, and were reports past the limits on this day? */
export const countingTrouble = (day: string): { proxy: boolean; leftOut: boolean } => ({ proxy, leftOut: left.day === day && left.views > 0 });
