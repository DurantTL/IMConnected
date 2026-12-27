// How many reader poll votes are taken (issue #283). In memory only: never written, never logged. Imports only the shared
// counter, so a test can load it directly.
import { takeSlot } from './rate-window.ts';

export const POLL_WINDOW = 10 * 60_000;
/** Generous: a church's shared connection may send several. */
export const PER_CONNECTION = 40;
export const IN_ALL = 3000;
const CONNECTIONS = 10_000;

/** One connection: an IPv4 address, or the /64 network of an IPv6 one (a household or phone gets a whole /64). */
export function connectionOf(address: string): string {
  const typed = address.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  if (!typed.includes(':')) return typed;
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(typed);
  if (mapped) return mapped[1];
  const [head, tail] = typed.split('::');
  const first = head ? head.split(':') : [], last = tail ? tail.split(':') : [];
  const groups = tail === undefined ? first : [...first, ...Array<string>(Math.max(0, 8 - first.length - last.length)).fill('0'), ...last];
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':')}::/64`;
}

const byConnection = new Map<string, number[]>(), inAll: number[] = [];
/** Counts one request from this connection; false when it has sent too many. */
export function mayAsk(address: string, now = Date.now()): boolean {
  const key = connectionOf(address);
  if (byConnection.size >= CONNECTIONS && !byConnection.has(key)) byConnection.clear();
  let hits = byConnection.get(key);
  if (!hits) byConnection.set(key, (hits = []));
  return takeSlot(hits, now, PER_CONNECTION, POLL_WINDOW);
}
/** Counts one vote that is about to be stored, for the whole site. Asked only once the vote is known to be good. */
export const mayCount = (now = Date.now()): boolean => takeSlot(inAll, now, IN_ALL, POLL_WINDOW);
