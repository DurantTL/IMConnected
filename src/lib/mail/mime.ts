// The RFC 5322 message Google and SMTP send (issue #287), and the one reader of "Name <address>". Every header value is
// built here: nothing that reaches a header can hold a line break, and there is never a Bcc. No imports from the site.
import { randomBytes } from 'node:crypto';
import { domainToASCII } from 'node:url';
import type { Outgoing } from './types';

const LOCAL = /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~.-]{1,64}$/;
const DOMAIN = /^(?=.{1,253}$)[A-Za-z0-9-]{1,63}(\.[A-Za-z0-9-]{1,63})*$/;

export interface Address { name: string; address: string }

/** One address, its domain in ASCII, or null. A local part outside ASCII is not supported. */
export function asciiAddress(address: string): string | null {
  const at = address.lastIndexOf('@');
  if (at < 1) return null;
  const local = address.slice(0, at);
  const domain = address.slice(at + 1);
  if (!LOCAL.test(local) || /[\s<>()[\]\\,;:"@%/?#]/.test(domain)) return null;
  const ascii = domainToASCII(domain);
  return ascii && DOMAIN.test(ascii) && `${local}@${ascii}`.length <= 254 ? `${local}@${ascii}` : null;
}

/** Control and other invisible characters become one space. */
const oneLine = (v: string) => v.toWellFormed().replace(/(?:[\p{Cc}\p{Zl}\p{Zp}]|(?![\u200c\u200d])\p{Cf})+/gu, ' ').trim();

/** "Name <address>" or an address; null when the address is not one that can be used. */
export function parseAddress(text: string): Address | null {
  if (/[\p{Cc}\p{Zl}\p{Zp}]/u.test(text)) return null;
  const t = text.trim();
  const m = /^([^<>]*)<([^<>]*)>$/.exec(t);
  const address = asciiAddress((m ? m[2] : t).trim());
  if (!address) return null;
  return { name: m ? oneLine(m[1].trim().replace(/^"(.*)"$/, '$1')) : '', address };
}

export const domainOf = (address: string) => address.slice(address.lastIndexOf('@') + 1);

/** RFC 2047 words of at most 75 characters, never splitting a character. */
function encodedWords(text: string): string[] {
  const words: string[] = [];
  let part = '';
  for (const ch of text) {
    if (Buffer.byteLength(part + ch) > 39) {
      words.push(part);
      part = '';
    }
    part += ch;
  }
  words.push(part);
  return words.map((w) => `=?UTF-8?B?${Buffer.from(w).toString('base64')}?=`);
}

/** Can this go into a header as it is? */
const plain = (text: string, max: number) => text.length <= max && /^[\x20-\x7e]*$/.test(text) && !text.includes('=?');

export function subjectValue(subject: string): string {
  const s = oneLine(subject).slice(0, 500);
  return plain(s, 66) ? s : encodedWords(s).join('\r\n ');
}

export function addressValue({ name, address }: Address): string {
  const n = oneLine(name).slice(0, 200);
  if (!n) return address;
  let shown: string;
  if (!plain(n, 60)) shown = encodedWords(n).join('\r\n ');
  else shown = /^[A-Za-z0-9 !#$%&'*+\-/=?^_`{|}~]+$/.test(n) ? n : `"${n.replace(/["\\]/g, '\\$&')}"`;
  return `${shown}\r\n <${address}>`;
}

/** Quoted-printable (RFC 2045): UTF-8, lines of at most 76 characters, every line break CRLF. */
export function quotedPrintable(text: string): string {
  const out: string[] = [];
  for (const line of text.toWellFormed().split(/\r\n|\r|\n/)) {
    const bytes = Buffer.from(line);
    let cur = '';
    for (let i = 0; i < bytes.length; i++) {
      const b = bytes[i];
      const space = b === 32 || b === 9;
      const asIs = (b >= 33 && b <= 126 && b !== 61) || (space && i < bytes.length - 1);
      const piece = asIs ? String.fromCharCode(b) : `=${b.toString(16).toUpperCase().padStart(2, '0')}`;
      if (cur.length + piece.length > 75) {
        out.push(`${cur}=`);
        cur = '';
      }
      cur += piece;
    }
    out.push(cur);
  }
  return out.join('\r\n');
}

export interface Message {
  from: Address;
  to: Address;
  raw: string;
}

/** The whole message, CRLF throughout; null when an address can't be used. */
export function buildMessage(msg: Outgoing, now = new Date()): Message | null {
  const from = parseAddress(msg.from);
  const to = parseAddress(msg.to);
  const replyTo = msg.replyTo ? parseAddress(msg.replyTo) : null;
  if (!from || !to || (msg.replyTo && !replyTo)) return null;
  // "=_" never occurs in quoted-printable text, so no part can contain the boundary.
  const boundary = `=_${randomBytes(18).toString('hex')}`;
  const part = (type: string, body: string) => [`--${boundary}`, `Content-Type: ${type}; charset=utf-8`, 'Content-Transfer-Encoding: quoted-printable', '', quotedPrintable(body)];
  const raw = [
    `Date: ${now.toUTCString().replace('GMT', '+0000')}`,
    `From: ${addressValue(from)}`,
    `To: ${to.address}`,
    ...(replyTo ? [`Reply-To: ${addressValue(replyTo)}`] : []),
    `Subject: ${subjectValue(msg.subject)}`,
    `Message-ID: <${randomBytes(18).toString('hex')}@${domainOf(from.address)}>`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    '',
    ...part('text/plain', msg.text),
    ...part('text/html', msg.html),
    `--${boundary}--`,
    '',
  ].join('\r\n');
  return { from, to, raw };
}
