// A Google service-account key file (issue #287): what is read from it, and what of it must never be shown. Its
// token_uri is ignored: tokens are only ever asked from Google's own address. Imports nothing from the site.
import { createPrivateKey } from 'node:crypto';

export interface GoogleKey { clientEmail: string; privateKey: string; privateKeyId?: string }

/** The key file as text (JSON, or base64 of it), or null. */
export function readGoogleKey(value: string): GoogleKey | null {
  try {
    const text = value.trim();
    const o = JSON.parse(text.startsWith('{') ? text : Buffer.from(text, 'base64').toString('utf8')) as Record<string, unknown>;
    const { client_email: email, private_key: key, private_key_id: keyId } = o;
    if (typeof email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || typeof key !== 'string') return null;
    if (createPrivateKey(key).asymmetricKeyType !== 'rsa') return null;
    return { clientEmail: email, privateKey: key, privateKeyId: typeof keyId === 'string' ? keyId : undefined };
  } catch {
    return null;
  }
}

/** The private key and each of its lines. */
export function googleKeySecrets(value: string): string[] {
  const key = readGoogleKey(value)?.privateKey;
  if (!key) return [];
  return [key, key.replaceAll('\n', '\\n'), ...key.split(/\r?\n/).filter((line) => line.length >= 16 && !line.startsWith('-----'))];
}
