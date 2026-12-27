// Protected storage for the keys of outside services (issue #247, migration 060). This module is the ONLY reader and
// writer of `service_secrets`. A saved key is encrypted with AES-256-GCM under a key derived from AUTH_SECRET (HKDF-SHA256,
// its own label), with a new random nonce for every write and the service, field and format version bound as associated
// data, so a value moved to another row or field does not open. It is write only: nothing here hands a saved secret to a
// page or an API (serviceValue() is for the code that calls the service). A value that can't be opened (another
// AUTH_SECRET, damaged or a newer format) is reported as "enter the key again", never thrown and never logged.
// The server's environment wins over anything saved, so an existing installation behaves as before.
//
// Adding a service (issues #248, #276, #281, #284): add one entry to SERVICES. A field is `secret` (encrypted, never
// shown) or plain (validated text, stored as configuration, shown in its form).
import fs from 'node:fs';
import path from 'node:path';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { getDb } from './db';
import { dataDir } from './db/db-core.mjs';
import { subkey } from './auth/secret';
import { audit } from './auth/audit';
import { markScrub, scrubWithRetry } from './db-scrub';
import { googleKeySecrets, readGoogleKey } from './mail/google-key';
import { HOST_NAME } from './mail/net-guard';

export interface ServiceField {
  id: string;
  label: string;
  /** Encrypted and write only. */
  secret: boolean;
  required: boolean;
  /** Longest saved value, in characters. */
  max: number;
  pattern: RegExp;
  /** Said when the pattern does not match. Never includes what was typed. */
  rule: string;
  /** Environment variable that wins over anything saved. */
  env: string;
  help?: string;
  /** The only values allowed; the screen shows a list to choose from. */
  choices?: readonly { value: string; label: string }[];
  /** A check the pattern can't make. */
  check?: (value: string) => boolean;
  /** Secrets inside the value, for redactSecrets(). */
  secretParts?: (value: string) => string[];
  /** A plain field this secret is sent to: changing that one needs the secret typed again. */
  boundTo?: string;
  /** Written by the site itself (an OAuth token), never typed or shown. Dropped when anything typed changes. */
  hidden?: boolean;
}
export interface ServiceDef {
  id: string;
  label: string;
  about: string;
  /** Connected on its own screen instead of Connections. */
  area?: 'newsletter' | 'social' | 'search';
  fields: readonly ServiceField[];
}

// A sender's name has none of the characters that give an address header another meaning (a comma would make two senders).
export const SENDER_NAME = '[^\\p{Cs}<>",;:@()\\[\\]\\\\]{1,100}';
export const SENDER_ADDRESS = '[^\\s@<>()\\[\\]\\\\,;:"]+@[^\\s@<>()\\[\\]\\\\,;:"]+\\.[^\\s@<>()\\[\\]\\\\,;:"]+';

/** An AWS region name and nothing else: it becomes part of the host the request is sent to. */
export const SES_REGION = /^[a-z]{2}(?:-gov)?-(?:central|north|south|east|west|northeast|northwest|southeast|southwest)-[1-9]$/;

/** The ports an SMTP server may be reached on. */
export const SMTP_PORTS = ['25', '465', '587', '2465', '2525', '2587'] as const;
const GUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const ADDRESS = new RegExp(`^${SENDER_ADDRESS}$`);
const ONE_LINE_KEY = /^[\x21-\x7e]+$/;
const apiKey = (env: string, help: string, pattern: RegExp = ONE_LINE_KEY, rule = 'The API key is one line with no spaces.'): ServiceField =>
  ({ id: 'api_key', label: 'API key', secret: true, required: true, max: 200, pattern, rule, env, help });
const postalAddress = (env: string, help: string): ServiceField =>
  ({ id: 'postal_address', label: 'Postal address', secret: false, required: true, max: 300, pattern: /^[^\p{Cs}]+$/u, rule: 'Enter the postal address on one line.', env, help });
/** Something the site keeps about a sign-in, not secret: never typed. */
const kept = (id: string, label: string, max: number): ServiceField =>
  ({ id, label, secret: false, required: false, max, pattern: /^[^\p{Cs}]*$/u, rule: '', env: '', hidden: true });
const token = (id: string, label: string, max: number): ServiceField =>
  ({ id, label, secret: true, required: false, max, pattern: ONE_LINE_KEY, rule: '', env: '', hidden: true });

export const SERVICES: readonly ServiceDef[] = [
  {
    id: 'resend',
    label: 'Resend (email)',
    about: 'Sends the site’s email: invitations, review notices, confirmations and thank-you notes. The sender here is also used when Email settings names none.',
    fields: [
      { id: 'api_key', label: 'API key', secret: true, required: true, max: 200, pattern: /^[\x21-\x7e]+$/, rule: 'The API key is one line with no spaces.', env: 'RESEND_API_KEY', help: 'From your Resend account.' },
      { id: 'from', label: 'Sender address', secret: false, required: true, max: 200, pattern: new RegExp(`^(?:${SENDER_ADDRESS}|${SENDER_NAME}<${SENDER_ADDRESS}>)$`, 'u'), rule: 'Enter the sender as name@example.org or Name <name@example.org>. The name can’t contain commas, colons, semicolons, quotes, brackets, @ or backslashes.', env: 'EMAIL_FROM', help: 'On a domain verified in Resend, for example IMConnected <stories@example.org>.' },
      { id: 'reply_to', label: 'Reply-to address', secret: false, required: false, max: 200, pattern: new RegExp(`^${SENDER_ADDRESS}$`), rule: 'Enter the reply-to as one address, name@example.org.', env: 'EMAIL_REPLY_TO', help: 'Where replies go. Left empty, the site’s contact address is used.' },
    ],
  },
  {
    id: 'ses',
    label: 'Amazon SES (email)',
    about: 'Amazon’s email service, an alternative or a backup to Resend.',
    fields: [
      { id: 'access_key_id', label: 'Access key ID', secret: true, required: true, max: 128, pattern: /^[A-Z0-9]{16,128}$/, rule: 'The access key ID is capital letters and numbers, at least 16 of them.', env: 'SES_ACCESS_KEY_ID', help: 'From an IAM user that may only send email (ses:SendEmail).' },
      { id: 'secret_access_key', label: 'Secret access key', secret: true, required: true, max: 200, pattern: /^[\x21-\x7e]+$/, rule: 'The secret access key is one line with no spaces.', env: 'SES_SECRET_ACCESS_KEY' },
      { id: 'region', label: 'Region', secret: false, required: true, max: 30, pattern: SES_REGION, rule: 'Enter the region as Amazon writes it, for example us-east-1.', env: 'SES_REGION', help: 'The region your Amazon SES is set up in, for example us-east-1.' },
      { id: 'configuration_set', label: 'Configuration set', secret: false, required: false, max: 64, pattern: /^[A-Za-z0-9_-]+$/, rule: 'A configuration set name has letters, numbers, - and _ only.', env: 'SES_CONFIGURATION_SET', help: 'Leave empty unless you made one in Amazon SES.' },
    ],
  },
  {
    id: 'microsoft',
    label: 'Microsoft 365 (email)',
    about: 'Sends through one mailbox in your Microsoft 365, with an app registration. Set-up steps are on Email settings.',
    fields: [
      { id: 'tenant_id', label: 'Directory (tenant) ID', secret: false, required: true, max: 36, pattern: GUID, rule: 'The directory (tenant) ID is 36 characters, like 00000000-0000-0000-0000-000000000000.', env: 'MSMAIL_TENANT_ID' },
      { id: 'client_id', label: 'Application (client) ID', secret: false, required: true, max: 36, pattern: GUID, rule: 'The application (client) ID is 36 characters, like 00000000-0000-0000-0000-000000000000.', env: 'MSMAIL_CLIENT_ID' },
      { id: 'client_secret', label: 'Client secret', secret: true, required: true, max: 200, pattern: /^[\x21-\x7e]+$/, rule: 'The client secret is one line with no spaces.', env: 'MSMAIL_CLIENT_SECRET', help: 'The secret’s Value, not its ID. It expires; note the date.' },
      { id: 'mailbox', label: 'Mailbox', secret: false, required: true, max: 200, pattern: ADDRESS, rule: 'Enter the mailbox as one address, name@example.org.', env: 'MSMAIL_MAILBOX', help: 'The mailbox that sends. A sender address must be this mailbox or one it may send as.' },
    ],
  },
  {
    id: 'google',
    label: 'Google Workspace (email)',
    about: 'Sends through one mailbox in your Google Workspace, with a service account. Set-up steps are on Email settings.',
    fields: [
      { id: 'service_account_json', label: 'Service account key (JSON file)', secret: true, required: true, max: 8000, pattern: /^(\{.*\}|[A-Za-z0-9+/=]+)$/, check: (v) => !!readGoogleKey(v), secretParts: googleKeySecrets, rule: 'Paste the whole service account key file: it must hold a client_email and a private_key.', env: 'GMAIL_SERVICE_ACCOUNT_JSON', help: 'Open the downloaded .json file, copy everything and paste it here.' },
      { id: 'mailbox', label: 'Mailbox', secret: false, required: true, max: 200, pattern: ADDRESS, rule: 'Enter the mailbox as one address, name@example.org.', env: 'GMAIL_MAILBOX', help: 'The mailbox that sends. A sender address must be this mailbox or one of its “Send mail as” addresses, or Gmail replaces it.' },
    ],
  },
  {
    id: 'smtp',
    label: 'SMTP server (email)',
    about: 'Any mail server that takes a user name and password over TLS. Set-up steps are on Email settings.',
    fields: [
      { id: 'host', label: 'Server name', secret: false, required: true, max: 253, pattern: HOST_NAME, rule: 'Enter the server’s name, for example smtp.example.org. An IP address is not accepted.', env: 'SMTP_HOST' },
      { id: 'port', label: 'Port', secret: false, required: true, max: 5, pattern: new RegExp(`^(?:${SMTP_PORTS.join('|')})$`), choices: SMTP_PORTS.map((v) => ({ value: v, label: v })), rule: `Choose a port from the list: ${SMTP_PORTS.join(', ')}.`, env: 'SMTP_PORT', help: 'Usually 587 with STARTTLS, or 465 with TLS from the start.' },
      { id: 'tls', label: 'Security', secret: false, required: true, max: 10, pattern: /^(?:starttls|tls)$/, choices: [{ value: 'starttls', label: 'STARTTLS (usually port 587)' }, { value: 'tls', label: 'TLS from the start (usually port 465)' }], rule: 'Choose the security from the list.', env: 'SMTP_TLS', help: 'Nothing is ever sent without TLS, and the server’s certificate is checked.' },
      { id: 'user', label: 'User name', secret: false, required: true, max: 200, pattern: /^[^\p{Cs}]+$/u, rule: 'Enter the user name on one line.', env: 'SMTP_USER', help: 'Often the whole email address.' },
      { id: 'password', label: 'Password', secret: true, required: true, max: 200, pattern: /^[^\p{Cs}]+$/u, rule: 'The password is one line.', env: 'SMTP_PASSWORD', boundTo: 'host', help: 'An app password where the service offers one. Enter it again if the server name changes. If the server’s environment sets SMTP_PASSWORD, set SMTP_HOST there too.' },
    ],
  },
  // Google Search Console (issue #281): connected under Audience, Google search. Read only. The owner's own Google app.
  {
    id: 'searchconsole', area: 'search', label: 'Google Search Console',
    about: 'Shows the words people search on Google before they find this site. It can only read.',
    fields: [
      { id: 'client_id', label: 'Client ID', secret: false, required: true, max: 200, pattern: /^[A-Za-z0-9._-]+$/, rule: 'The client ID has letters, numbers, dots and dashes only.', env: 'SEARCH_CONSOLE_CLIENT_ID', help: 'From your own Google app. It usually ends in .apps.googleusercontent.com.' },
      { id: 'client_secret', label: 'Client secret', secret: true, required: true, max: 200, pattern: ONE_LINE_KEY, rule: 'The client secret is one line with no spaces.', env: 'SEARCH_CONSOLE_CLIENT_SECRET', boundTo: 'client_id', help: 'From the same place. Enter it again if the client ID changes.' },
      token('refresh_token', 'Refresh token', 2000),
      token('access_token', 'Access token', 8000),
      { id: 'access_expires', label: 'Access token ends', secret: false, required: false, max: 20, pattern: /^\d+$/, rule: '', env: '', hidden: true },
    ],
  },
  // Newsletter services (issue #276): connected under Newsletter services. They only make drafts.
  {
    id: 'mailchimp', area: 'newsletter', label: 'Mailchimp',
    about: 'Makes a draft campaign in your Mailchimp account. You check it and send it there.',
    fields: [apiKey('MAILCHIMP_API_KEY', 'In Mailchimp: your profile, then Extras, then API keys. It ends with a dash and your data center, such as -us21.', /^[A-Za-z0-9]{8,100}-us[1-9]\d{0,2}$/, 'A Mailchimp API key ends with a dash and the data center, such as -us21.')],
  },
  {
    id: 'constantcontact', area: 'newsletter', label: 'Constant Contact',
    about: 'Makes a draft email in your Constant Contact account. You check it and send it there.',
    fields: [
      { id: 'client_id', label: 'API key (client ID)', secret: false, required: true, max: 100, pattern: /^[A-Za-z0-9-]+$/, rule: 'The API key has letters, numbers and dashes only.', env: 'CONSTANTCONTACT_CLIENT_ID', help: 'From your application in the Constant Contact developer portal.' },
      { id: 'client_secret', label: 'Client secret', secret: true, required: true, max: 200, pattern: ONE_LINE_KEY, rule: 'The client secret is one line with no spaces.', env: 'CONSTANTCONTACT_CLIENT_SECRET', boundTo: 'client_id', help: 'Generate it in the same place. Enter it again if the API key changes.' },
      token('refresh_token', 'Refresh token', 2000),
      token('access_token', 'Access token', 8000),
      { id: 'access_expires', label: 'Access token ends', secret: false, required: false, max: 20, pattern: /^\d+$/, rule: '', env: '', hidden: true },
    ],
  },
  {
    id: 'brevo', area: 'newsletter', label: 'Brevo',
    about: 'Makes a draft email campaign in your Brevo account. You check it and send it there.',
    fields: [apiKey('BREVO_API_KEY', 'In Brevo: SMTP & API, then API keys.'), postalAddress('BREVO_POSTAL_ADDRESS', 'Shown at the foot of the newsletter. The law asks for a real postal address.')],
  },
  {
    id: 'kit', area: 'newsletter', label: 'Kit',
    about: 'Makes a draft broadcast in your Kit account. You check it and send it there.',
    fields: [apiKey('KIT_API_KEY', 'In Kit: Settings, then Developer, then a V4 API key.')],
  },
  {
    id: 'resend_broadcasts', area: 'newsletter', label: 'Resend Broadcasts',
    about: 'Makes a draft broadcast in Resend. This key is apart from the one that sends the site’s own email.',
    fields: [
      apiKey('RESEND_BROADCASTS_API_KEY', 'From Resend, with full access: a key that can only send cannot make drafts.'),
      { id: 'from', label: 'Sender', secret: false, required: true, max: 200, pattern: new RegExp(`^(?:${SENDER_ADDRESS}|${SENDER_NAME}<${SENDER_ADDRESS}>)$`, 'u'), rule: 'Enter the sender as name@example.org or Name <name@example.org>. The name can’t contain commas, colons, semicolons, quotes, brackets, @ or backslashes.', env: 'RESEND_BROADCASTS_FROM', help: 'On a domain verified in Resend, for example Our News <news@example.org>.' },
      postalAddress('RESEND_BROADCASTS_POSTAL_ADDRESS', 'Shown at the foot of the newsletter. The law asks for a real postal address.'),
    ],
  },
  // Facebook and Instagram (issue #284): the organization's own Meta app, connected under Connected accounts. What the
  // site gets by signing in is kept in the hidden fields.
  {
    id: 'meta', area: 'social', label: 'Facebook and Instagram',
    about: 'Posts to one Facebook Page and the Instagram account linked to it, through a Meta app your organization made.',
    fields: [
      { id: 'app_id', label: 'App ID', secret: false, required: true, max: 32, pattern: /^\d+$/, rule: 'The app ID has numbers only.', env: 'META_APP_ID', help: 'In the Meta App Dashboard, under App settings, Basic.' },
      { id: 'app_secret', label: 'App secret', secret: true, required: true, max: 100, pattern: /^[A-Za-z0-9]+$/, rule: 'The app secret has letters and numbers only.', env: 'META_APP_SECRET', boundTo: 'app_id', help: 'Next to the app ID. Enter it again if the app ID changes.' },
      { id: 'config_id', label: 'Login configuration ID', secret: false, required: false, max: 32, pattern: /^\d+$/, rule: 'The configuration ID has numbers only.', env: 'META_CONFIG_ID', help: 'Only if your app uses Facebook Login for Business: the ID of its configuration. Otherwise leave empty.' },
      token('user_token', 'Sign-in token', 4000),
      token('page_token', 'Page token', 4000),
      kept('meta_user', 'Facebook account', 40),
      kept('for_app', 'App it belongs to', 32),
      kept('page_id', 'Page', 40),
      kept('page_name', 'Page name', 200),
      kept('ig_id', 'Instagram account', 40),
      kept('ig_name', 'Instagram name', 200),
      kept('ends', 'Access ends', 20),
      kept('ended', 'Sign-in ended', 1),
    ],
  },
];

export const serviceDef = (id: string): ServiceDef | undefined => SERVICES.find((s) => s.id === id);

// ---------- encryption ----------

const FORMAT = 1;
const LABEL = 'service-secrets v1';
const aad = (service: string, field: string) => Buffer.from(JSON.stringify(['service-secrets', FORMAT, service, field]));
const B64 = /^[A-Za-z0-9_-]+$/;

/** `v1.<nonce>.<tag>.<ciphertext>` (base64url), a new 96-bit nonce each time. Exported for tests. */
export function sealSecret(service: string, field: string, plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', subkey(LABEL), iv, { authTagLength: 16 });
  cipher.setAAD(aad(service, field));
  const text = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return [`v${FORMAT}`, iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), text.toString('base64url')].join('.');
}

/** The plain value, or null for anything that does not open: never throws. Exported for tests. */
export function openSecret(service: string, field: string, stored: unknown): string | null {
  try {
    if (typeof stored !== 'string') return null;
    const [version, iv, tag, text, ...rest] = stored.split('.');
    if (rest.length || version !== `v${FORMAT}` || ![iv, tag, text].every((p) => !!p && B64.test(p))) return null;
    const nonce = Buffer.from(iv, 'base64url');
    const mac = Buffer.from(tag, 'base64url');
    if (nonce.length !== 12 || mac.length !== 16) return null; // GCM would accept a shortened tag
    const decipher = createDecipheriv('aes-256-gcm', subkey(LABEL), nonce, { authTagLength: 16 });
    decipher.setAAD(aad(service, field));
    decipher.setAuthTag(mac);
    return Buffer.concat([decipher.update(Buffer.from(text, 'base64url')), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}

// ---------- reading ----------

interface Row {
  version: number;
  /** null when the stored JSON can't be read. */
  config: Record<string, unknown> | null;
  secrets: Record<string, unknown> | null;
  updatedBy: number | null;
  updatedAt: number;
}

const object = (text: unknown): Record<string, unknown> | null => {
  try {
    const v = JSON.parse(String(text));
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};

function storedRow(service: string): Row | undefined {
  const r = getDb().prepare('SELECT config, secrets, version, updated_by, updated_at FROM service_secrets WHERE service = ?').get(service) as
    | { config: string; secrets: string; version: number; updated_by: number | null; updated_at: number }
    | undefined;
  return r && { version: r.version, config: object(r.config), secrets: object(r.secrets), updatedBy: r.updated_by, updatedAt: r.updated_at };
}

const has = (o: Record<string, unknown>, key: string) => Object.prototype.hasOwnProperty.call(o, key);
const valid = (f: ServiceField, v: string) => v.length <= f.max && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(v) && f.pattern.test(v) && (f.check?.(v) ?? true);

/** What is saved for one field: nothing, a value that reads, or one that does not. */
function stored(row: Row | undefined, service: string, f: ServiceField): { state: 'none' } | { state: 'bad' } | { state: 'ok'; value: string } {
  if (!row) return { state: 'none' };
  const box = f.secret ? row.secrets : row.config;
  if (!box) return { state: 'bad' };
  if (!has(box, f.id)) return { state: 'none' };
  const value = f.secret ? openSecret(service, f.id, box[f.id]) : typeof box[f.id] === 'string' && valid(f, box[f.id] as string) ? (box[f.id] as string) : null;
  return value === null ? { state: 'bad' } : { state: 'ok', value };
}

type Env = Record<string, string | undefined>;

/**
 * One field's value for the code that uses the service: the environment first, then what was saved. undefined when
 * neither has a usable one. Never throws and never logs.
 */
export function serviceValue(service: string, field: string, env: Env = process.env): string | undefined {
  const f = serviceDef(service)?.fields.find((x) => x.id === field);
  if (!f) return undefined;
  if (env[f.env]) return env[f.env];
  try {
    // Never create a database just to look for a key.
    if (!fs.existsSync(path.join(dataDir(), 'imconnected.db'))) return undefined;
    const s = stored(storedRow(service), service, f);
    return s.state === 'ok' ? s.value : undefined;
  } catch {
    return undefined;
  }
}

export type ServiceStatus = 'not_set' | 'saved' | 'server' | 'reenter';
export const STATUS_LABEL: Record<ServiceStatus, string> = { not_set: 'Not set', saved: 'Saved', server: 'Set by the server', reenter: 'Enter the key again' };

export interface FieldView {
  def: ServiceField;
  /** Where the value in use comes from. */
  source: 'server' | 'saved' | 'reenter' | 'none';
  /** Something is saved here, used or not. */
  kept: boolean;
  /** Plain fields only; never a secret. */
  value: string;
}
export interface ServiceView {
  def: ServiceDef;
  status: ServiceStatus;
  /** 0 when nothing was ever saved. */
  version: number;
  fields: FieldView[];
  /** Anything saved at all, what the site itself got (a sign-in) included, so it can be removed. */
  kept: boolean;
  changedBy: string | null;
  changedAt: number | null;
}

/** For the Connections screen. Holds no secret. */
export function serviceView(def: ServiceDef, env: Env = process.env): ServiceView {
  const row = storedRow(def.id);
  const fields = def.fields.filter((f) => !f.hidden).map((f): FieldView => {
    const s = stored(row, def.id, f);
    const kept = s.state !== 'none';
    if (env[f.env]) return { def: f, source: 'server', kept, value: f.secret ? '' : env[f.env]! };
    if (s.state === 'ok') return { def: f, source: 'saved', kept, value: f.secret ? '' : s.value };
    return { def: f, source: s.state === 'bad' ? 'reenter' : 'none', kept, value: '' };
  });
  const required = fields.filter((f) => f.def.required);
  const status: ServiceStatus = fields.some((f) => f.source === 'reenter')
    ? 'reenter'
    : required.some((f) => f.source === 'none')
      ? 'not_set'
      : required.filter((f) => f.def.secret).every((f) => f.source === 'server')
        ? 'server'
        : 'saved';
  const who = row?.updatedBy ? (getDb().prepare('SELECT name FROM users WHERE id = ?').get(row.updatedBy) as { name: string } | undefined)?.name : undefined;
  return { def, status, version: row?.version ?? 0, fields, kept: def.fields.some((f) => stored(row, def.id, f).state !== 'none'), changedBy: row ? who || 'Someone who no longer has an account' : null, changedAt: row?.updatedAt ?? null };
}

export const serviceViews = (env: Env = process.env): ServiceView[] => SERVICES.filter((d) => !d.area).map((d) => serviceView(d, env));

// ---------- writing ----------

interface Change {
  config: Record<string, unknown>;
  secrets: Record<string, unknown>;
  /** Field names that change, for the audit entry. */
  fields: string[];
  /** A stored ciphertext goes away, so the file should not keep a copy of it. */
  dropsSecret: boolean;
}
export type Planned = { ok: true; change: Change | null } | { ok: false; error: string };

/**
 * What a posted form would change, without writing. `input` holds the posted text by field id; a field that is absent is
 * left alone, an empty secret keeps the saved one and an empty plain field clears it. Fields the server sets are ignored.
 * Also run before asking for the second factor, so a refused form never uses up a code.
 */
export function planService(def: ServiceDef, input: Record<string, string>, env: Env = process.env): Planned {
  const row = storedRow(def.id);
  // Fields this release does not know are kept (a newer release may have saved them).
  const config: Record<string, unknown> = { ...(row?.config ?? {}) };
  const secrets: Record<string, unknown> = { ...(row?.secrets ?? {}) };
  const changed: string[] = [];
  let dropsSecret = false;
  // Damaged stored data is replaced as a whole.
  const unreadable = !!row && !row.secrets;
  const missing: ServiceField[] = [];
  for (const f of def.fields) {
    if (env[f.env] || f.hidden) continue;
    const before = stored(row, def.id, f);
    const typed = has(input, f.id) ? input[f.id].trim() : undefined;
    let present = before.state === 'ok';
    if (typed && !valid(f, typed)) return { ok: false, error: typed.length > f.max ? `${f.label} is too long (${f.max} characters at most).` : f.rule };
    if (typed) {
      present = true;
      if (f.secret) {
        dropsSecret ||= unreadable || has(secrets, f.id);
        secrets[f.id] = sealSecret(def.id, f.id, typed);
        changed.push(f.id);
      } else if (before.state !== 'ok' || before.value !== typed) {
        config[f.id] = typed;
        changed.push(f.id);
      }
    } else if (typed === '' && !f.secret && before.state !== 'none') {
      present = false;
      delete config[f.id];
      changed.push(f.id);
    }
    // A saved secret is never handed on to somewhere new without being typed again.
    const to = f.boundTo ? def.fields.find((x) => x.id === f.boundTo) : undefined;
    if (to && !typed && before.state === 'ok' && !env[to.env] && has(input, to.id)) {
      const was = stored(row, def.id, to);
      if (input[to.id].trim().toLowerCase() !== (was.state === 'ok' ? was.value.toLowerCase() : '')) return { ok: false, error: `Enter the ${f.label.toLowerCase()} again: the ${to.label.toLowerCase()} changed.` };
    }
    if (f.required && !present) missing.push(f);
  }
  if (missing.length) {
    const again = missing.some((f) => stored(row, def.id, f).state === 'bad');
    return { ok: false, error: `${again ? 'Enter again' : 'Enter'}: ${missing.map((f) => f.label).join(', ')}.` };
  }
  // What the site itself got with the old details belongs to them: connect again.
  if (changed.length) for (const f of def.fields) if (f.hidden) { dropsSecret ||= f.secret && has(secrets, f.id); delete (f.secret ? secrets : config)[f.id]; }
  return { ok: true, change: changed.length ? { config, secrets, fields: changed, dropsSecret } : null };
}

/**
 * Replace the whole (small) table with `write` applied, inside the caller's transaction. SQLite can leave an old copy of a
 * row in a page's unused part when it rearranges it; emptying the table overwrites its pages (`secure_delete` is on).
 * Every column is written back, those a newer release added included.
 */
function writeRow(service: string, config: object, secrets: object, version: number, userId: number | null, at = Date.now()): void {
  const db = getDb();
  const all = db.prepare('SELECT * FROM service_secrets').all() as Record<string, string | number | null>[];
  const mine = { ...all.find((r) => r.service === service), service, config: JSON.stringify(config), secrets: JSON.stringify(secrets), version, updated_by: userId, updated_at: at };
  db.exec('DELETE FROM service_secrets');
  for (const row of [...all.filter((r) => r.service !== service), mine]) {
    const cols = Object.keys(row);
    db.prepare(`INSERT INTO service_secrets (${cols.map((c) => `"${c}"`).join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run(...Object.values(row));
  }
}

function transaction<T>(work: () => T): T {
  const db = getDb();
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = work();
    db.exec('COMMIT');
    return out;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export type SaveResult = { result: 'saved' | 'unchanged' | 'conflict' } | { result: 'invalid'; error: string };

/** Save a posted form, version-checked, with its audit entry (service and field names only). */
export function saveService(def: ServiceDef, input: Record<string, string>, expected: number, userId: number, ip: string, env: Env = process.env): SaveResult {
  let drops = false;
  const out = transaction((): SaveResult => {
    const version = storedRow(def.id)?.version ?? 0;
    if (version !== expected) return { result: 'conflict' };
    const planned = planService(def, input, env);
    if (!planned.ok) return { result: 'invalid', error: planned.error };
    const c = planned.change;
    if (!c) return { result: 'unchanged' };
    writeRow(def.id, c.config, c.secrets, version + 1, userId);
    drops = c.dropsSecret;
    if (drops) markScrub('service_keys_scrub_pending');
    audit('service.update', { userId, target: `service:${def.id}`, detail: { service: def.id, fields: c.fields }, ip });
    return { result: 'saved' };
  });
  if (drops) scrubWithRetry();
  return out;
}

/** The saved version of a service's connection: 0 when nothing was ever saved. */
export const serviceVersion = (service: string): number => storedRow(service)?.version ?? 0;

/**
 * Keep what the site got from a service (its OAuth tokens), or drop it with null.
 * `now.field` is what that field must still hold (someone may have connected again or removed it since): the version, who
 * and when stay, so an open form is not put out of date by a token being renewed.
 * `now.version` is for a new sign-in by a person: the connection must still be that version, and gets a new one. It may be
 * the first thing saved, when the server's environment holds the rest. False when it is no longer so; nothing is written.
 */
export function storeHidden(def: ServiceDef, values: Record<string, string | null>, now: { field: string; is: string } | { version: number; userId: number }, also?: () => void): boolean {
  return transaction(() => {
    const row = storedRow(def.id);
    if ('version' in now) {
      if ((row?.version ?? 0) !== now.version) return false;
    } else {
      const f = def.fields.find((x) => x.id === now.field);
      const held = f && stored(row, def.id, f);
      if (!row?.config || !row.secrets || held?.state !== 'ok' || held.value !== now.is) return false;
    }
    const config = { ...(row?.config ?? {}) }, secrets = { ...(row?.secrets ?? {}) };
    for (const f of def.fields) {
      if (!f.hidden || !has(values, f.id)) continue;
      const box = f.secret ? secrets : config;
      const value = values[f.id];
      if (value === null) delete box[f.id];
      else if (!valid(f, value)) throw new Error(`The ${f.label.toLowerCase()} could not be kept.`);
      else box[f.id] = f.secret ? sealSecret(def.id, f.id, value) : value;
    }
    if ('version' in now) writeRow(def.id, config, secrets, now.version + 1, now.userId);
    else writeRow(def.id, config, secrets, row!.version, row!.updatedBy, row!.updatedAt);
    also?.();
    return true;
  });
}

/** Remove what the site itself got from a service (its tokens), whether or not it still reads. Typed details stay. `also` is written in the same transaction, whether or not there was anything. */
export function dropHidden(service: string, userId: number, also?: () => void): void {
  const def = serviceDef(service)!;
  const dropped = transaction(() => {
    also?.();
    const row = storedRow(service);
    if (!row?.config || !row.secrets) return false;
    const config = { ...row.config }, secrets = { ...row.secrets };
    let any = false;
    for (const f of def.fields) {
      const box = f.secret ? secrets : config;
      if (f.hidden && has(box, f.id)) { delete box[f.id]; any = true; }
    }
    if (!any) return false;
    writeRow(service, config, secrets, row.version + 1, userId);
    markScrub('service_keys_scrub_pending');
    return true;
  });
  if (dropped || also) scrubWithRetry();
}

/** Remove everything saved for a service (the server's own settings are not touched). */
export function removeService(def: ServiceDef, expected: number, userId: number, ip: string): { result: 'removed' | 'unchanged' | 'conflict' } {
  const out = transaction((): { result: 'removed' | 'unchanged' | 'conflict' } => {
    const row = storedRow(def.id);
    if ((row?.version ?? 0) !== expected) return { result: 'conflict' };
    const fields = def.fields.filter((f) => stored(row, def.id, f).state !== 'none').map((f) => f.id);
    const empty = (o: Record<string, unknown> | null) => !!o && Object.keys(o).length === 0;
    if (!row || (empty(row.config) && empty(row.secrets))) return { result: 'unchanged' };
    writeRow(def.id, {}, {}, row.version + 1, userId);
    markScrub('service_keys_scrub_pending');
    audit('service.remove', { userId, target: `service:${def.id}`, detail: { service: def.id, fields }, ip });
    return { result: 'removed' };
  });
  if (out.result === 'removed') scrubWithRetry();
  return out;
}

// ---------- error text ----------

/** Secrets that only live in memory (access tokens, signed sign-in requests), the latest few. */
const passing = new Set<string>();
export function rememberSecret(value: string): void {
  passing.add(value);
  if (passing.size > 64) passing.delete(passing.values().next().value!);
}

/**
 * Make error text from a service safe to keep or show: every secret this server knows (and any in `extra`), also as URL or
 * base64 text, then anything that looks like a credential, is replaced. One line, 500 characters at most. Never throws.
 */
export function redactSecrets(text: unknown, extra: readonly string[] = [], env: Env = process.env): string {
  let out: string;
  try {
    out = String(text instanceof Error ? text.message : (text ?? ''));
  } catch {
    return '';
  }
  const known = new Set<string>([...extra, ...passing]);
  for (const s of SERVICES) {
    for (const f of s.fields) {
      if (!f.secret) continue;
      // The saved one too, even while the server's value wins.
      for (const value of [env[f.env], serviceValue(s.id, f.id, {})]) {
        if (!value) continue;
        known.add(value);
        for (const part of f.secretParts?.(value) ?? []) known.add(part);
      }
    }
  }
  const forms = [...known]
    .filter((v) => v.length >= 4)
    .flatMap((v) => [v, encodeURIComponent(v), new URLSearchParams({ a: v }).toString().slice(2), Buffer.from(v).toString('base64').replace(/=+$/, ''), Buffer.from(v).toString('base64url')])
    .sort((a, b) => b.length - a.length);
  for (const form of forms) out = out.split(form).join('[redacted]');
  return out
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 [redacted]')
    .replace(/((?:api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|password|secret|token)["']?\s*[=:]\s*["']?)(?!\[redacted\])[^\s"'&,;}]{4,}/gi, '$1[redacted]')
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ')
    .slice(0, 500);
}
