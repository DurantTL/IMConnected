// Which addresses the SMTP host may lead to (issue #287): public ones only. Never this server, a private, link-local,
// multicast, reserved or cloud metadata address, in IPv4 or IPv6, also written as IPv4-mapped or NAT64. The name is looked
// up once, every address is checked, and the connection goes to a checked address, so a second answer can't change it.
import { lookup as dnsLookup } from 'node:dns/promises';
import { BlockList, isIPv4, isIPv6 } from 'node:net';
import { networkInterfaces } from 'node:os';

const V4: [string, number][] = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
  ['168.63.129.16', 32], // Azure's address for its own machines
];
/** Inside 2000::/3, the only block used on the public internet: ranges that are not ordinary public hosts. */
const V6: [string, number][] = [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]];

const blocked = new BlockList();
for (const [net, bits] of V4) blocked.addSubnet(net, bits, 'ipv4');
for (const [net, bits] of V6) blocked.addSubnet(net, bits, 'ipv6');

/** The eight groups of an IPv6 address. */
function groups(address: string): number[] | null {
  if (!isIPv6(address) || address.includes('%')) return null;
  let text = address.toLowerCase();
  const v4 = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(text);
  if (v4) text = `${text.slice(0, v4.index)}${((+v4[1] << 8) | +v4[2]).toString(16)}:${((+v4[3] << 8) | +v4[4]).toString(16)}`;
  const [head, tail] = text.split('::');
  const part = (s: string | undefined) => (s ? s.split(':').map((g) => parseInt(g, 16)) : []);
  const a = part(head), b = part(tail);
  return tail === undefined ? a : [...a, ...Array<number>(8 - a.length - b.length).fill(0), ...b];
}

const dotted = (hi: number, lo: number) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;

/** May a message be sent to this address? Anything that is not clearly a public address is refused. */
export function publicAddress(address: string): boolean {
  if (isIPv4(address)) return !blocked.check(address, 'ipv4') && !own().has(address);
  const g = groups(address);
  if (!g || g.length !== 8) return false;
  const zeros = (from: number, to: number) => g.slice(from, to).every((x) => x === 0);
  // IPv4-mapped (::ffff:a.b.c.d) and the well-known NAT64 prefix (64:ff9b::a.b.c.d) are judged by the IPv4 inside.
  if ((zeros(0, 5) && g[5] === 0xffff) || (g[0] === 0x64 && g[1] === 0xff9b && zeros(2, 6))) return publicAddress(dotted(g[6], g[7]));
  return (g[0] & 0xe000) === 0x2000 && !blocked.check(address, 'ipv6') && !own().has(g.join(':'));
}

/** This machine's own addresses, which may be public ones. */
function own(): Set<string> {
  const all = Object.values(networkInterfaces()).flatMap((list) => list ?? []);
  return new Set(all.map((i) => (i.family === 'IPv4' ? i.address : (groups(i.address.split('%')[0]) ?? []).join(':'))));
}

export type Lookup = (host: string) => Promise<string[]>;
export const lookupAll: Lookup = async (host) => (await dnsLookup(host, { all: true, verbatim: true })).map((a) => a.address);

/** A host name (never an address written as numbers): at least one dot, and a last part that is not a number. */
export const HOST_NAME = /^(?=.{4,253}$)(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+(?![0-9]+$|0[xX][0-9A-Fa-f]*$)[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;
