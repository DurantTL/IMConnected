// AWS Signature Version 4 with node:crypto, for the one request Amazon SES needs. No SDK. Checked against AWS's published
// test vectors in scripts/test-email-services.mjs.
import { createHash, createHmac } from 'node:crypto';

const sha256 = (data: string) => createHash('sha256').update(data, 'utf8').digest('hex');
const hmac = (key: string | Buffer, data: string) => createHmac('sha256', key).update(data, 'utf8').digest();
const encode = (v: string) => encodeURIComponent(v).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

export interface SignInput {
  method: string;
  url: URL;
  /** Headers to sign and send, besides host and x-amz-date. */
  headers: Record<string, string>;
  body: string;
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
  service: string;
  now: number;
}

/** The headers to send (without host, which fetch sets from the URL), Authorization included. */
export function signV4(input: SignInput): Record<string, string> {
  const amzDate = new Date(input.now).toISOString().replace(/[-:]|\.\d{3}/g, ''); // 20150830T123600Z
  const day = amzDate.slice(0, 8);
  const all: [string, string][] = [...Object.entries(input.headers), ['host', input.url.host], ['x-amz-date', amzDate]]
    .map(([name, value]): [string, string] => [name.toLowerCase(), value.trim().replace(/\s+/g, ' ')])
    .sort(([a], [b]) => (a < b ? -1 : 1));
  const signed = all.map(([name]) => name).join(';');
  const query = [...input.url.searchParams]
    .map(([k, v]) => [encode(k), encode(v)])
    .sort(([a, x], [b, y]) => (a < b ? -1 : a > b ? 1 : x < y ? -1 : 1))
    .map(([k, v]) => `${k}=${v}`)
    .join('&');
  const path = input.url.pathname.split('/').map(encode).join('/');
  const canonical = [input.method, path, query, ...all.map(([n, v]) => `${n}:${v}`), '', signed, sha256(input.body)].join('\n');
  const scope = `${day}/${input.region}/${input.service}/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256(canonical)].join('\n');
  const key = hmac(hmac(hmac(hmac(`AWS4${input.secretAccessKey}`, day), input.region), input.service), 'aws4_request');
  const signature = hmac(key, toSign).toString('hex');
  return {
    ...input.headers,
    'X-Amz-Date': amzDate,
    Authorization: `AWS4-HMAC-SHA256 Credential=${input.accessKeyId}/${scope}, SignedHeaders=${signed}, Signature=${signature}`,
  };
}
