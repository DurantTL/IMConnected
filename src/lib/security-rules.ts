// The pure rules of the sign-in and security settings (issue #246): what may be chosen, how stored values are read and
// posted ones checked, who still has a way in, pause dates and the short device label. No imports, so the tests, the
// migration tidy and the pages use the same rules. security-settings.ts is the only reader and writer of the settings.

export const METHODS = ['password', 'passkey', 'google', 'microsoft'] as const;
export type Method = (typeof METHODS)[number];
export const METHOD_LABEL: Record<Method, string> = { password: 'Email and password', passkey: 'Passkey (without a password)', google: 'Google', microsoft: 'Microsoft 365' };
export type Methods = Record<Method, boolean>;

/** The fixed choices. The default of each is what every earlier release did. */
export const CHOICES = {
  lifetimeDays: { options: [1, 3, 7, 14, 30], fallback: 7, unit: 'day' },
  idleHours: { options: [1, 4, 8, 12, 24], fallback: 12, unit: 'hour' },
  freshMinutes: { options: [5, 10, 15, 30], fallback: 10, unit: 'minute' },
  inviteDays: { options: [1, 3, 7, 14, 30], fallback: 7, unit: 'day' },
} as const;
export type ChoiceKey = keyof typeof CHOICES;
export const CHOICE_KEYS = Object.keys(CHOICES) as ChoiceKey[];
export const choiceText = (key: ChoiceKey, n: number): string => `${n} ${CHOICES[key].unit}${n === 1 ? '' : 's'}`;

export interface SecuritySettings {
  methods: Methods;
  lifetimeDays: number;
  idleHours: number;
  freshMinutes: number;
  inviteDays: number;
  /** Email domains invitations may go to; empty = any. */
  domains: string[];
}

export const DOMAIN_MAX = 20;
const LABEL = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
const DOMAIN_RE = new RegExp(`^(?:${LABEL}\\.)+(?!\\d+$)${LABEL}$`);
/** A domain as stored (lower case, no leading @ or trailing dot), or null. Exact domains only: no wildcards, no subdomain matching. */
export function normalizeDomain(raw: string): string | null {
  const d = raw.trim().toLowerCase().replace(/^@/, '').replace(/\.$/, '');
  return d.length <= 253 && DOMAIN_RE.test(d) ? d : null;
}

/** The domains typed into one box, separated by spaces, commas or new lines. */
export function parseDomains(text: string): { ok: true; domains: string[] } | { ok: false; error: string } {
  const out = new Set<string>();
  for (const part of text.split(/[\s,;]+/).filter(Boolean)) {
    const d = normalizeDomain(part);
    if (!d) return { ok: false, error: `“${part.slice(0, 60)}” is not a domain like example.org. Nothing was saved.` };
    out.add(d);
  }
  return out.size > DOMAIN_MAX ? { ok: false, error: `Use at most ${DOMAIN_MAX} domains.` } : { ok: true, domains: [...out].sort() };
}

export const domainAllows = (domains: readonly string[], email: string): boolean =>
  domains.length === 0 || domains.includes(email.slice(email.lastIndexOf('@') + 1).toLowerCase());

const object = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** Read leniently: each bad part falls back on its own to what the site did before. */
export function readSecurity(raw: unknown): SecuritySettings {
  const c = object(raw);
  const methods = object(c.methods);
  const num = (k: ChoiceKey): number => ((CHOICES[k].options as readonly number[]).includes(c[k] as number) ? (c[k] as number) : CHOICES[k].fallback);
  const domains = Array.isArray(c.domains) ? c.domains.flatMap((d) => (typeof d === 'string' && normalizeDomain(d)) || []).slice(0, DOMAIN_MAX) : [];
  return {
    // Only an explicit false turns a method off.
    methods: Object.fromEntries(METHODS.map((m) => [m, methods[m] !== false])) as Methods,
    lifetimeDays: num('lifetimeDays'),
    idleHours: num('idleHours'),
    freshMinutes: num('freshMinutes'),
    inviteDays: num('inviteDays'),
    domains: [...new Set(domains)],
  };
}

/** Which methods work now: turned on and set up on this server. */
export const usableMethods = (methods: Methods, configured: Methods): Methods =>
  Object.fromEntries(METHODS.map((m) => [m, methods[m] && configured[m]])) as Methods;

/**
 * Which methods are accepted. Saving never turns off the last working way in for administrators, but things can change later
 * (a provider removed from the server's environment, say): when no turned-on method works, or no active administrator can
 * sign in with one (`adminCanSignIn` false), the password is accepted too. The second step is still required.
 */
export function acceptedMethods(methods: Methods, configured: Methods, adminCanSignIn = true): Methods {
  const usable = usableMethods(methods, configured);
  return adminCanSignIn && METHODS.some((m) => usable[m]) ? methods : { ...methods, password: true };
}

export interface Factors { password: boolean; passkeys: number; totp: boolean; links: readonly string[] }
/** Has this account a first factor that works with these methods? */
export const hasFirstFactor = (f: Factors, usable: Methods): boolean =>
  (usable.password && f.password) || (usable.passkey && f.passkeys > 0) || (usable.google && f.links.includes('google')) || (usable.microsoft && f.links.includes('microsoft'));
/** A second factor: a confirmed authenticator, or a passkey where passkeys work on this server (whatever the sign-in method says). */
export const hasSecondFactor = (f: Factors, passkeysWork: boolean): boolean => f.totp || (passkeysWork && f.passkeys > 0);

// ---- short device labels ----

const BROWSERS: [RegExp, string][] = [[/Edg(e|A|iOS)?\//, 'Edge'], [/OPR\/|Opera/, 'Opera'], [/SamsungBrowser\//, 'Samsung Internet'], [/Firefox\/|FxiOS\//, 'Firefox'], [/Chrome\/|CriOS\/|Chromium\//, 'Chrome'], [/Version\/.*Safari\//, 'Safari']];
const SYSTEMS: [RegExp, string][] = [[/iPhone/, 'iPhone'], [/iPad/, 'iPad'], [/Android/, 'Android'], [/Windows/, 'Windows'], [/Mac OS X|Macintosh/, 'Mac'], [/CrOS/, 'ChromeOS'], [/Linux/, 'Linux']];
const LABEL_RE = /^(?:Unknown browser|(?:Edge|Opera|Samsung Internet|Firefox|Chrome|Safari|A browser) on (?:iPhone|iPad|Android|Windows|Mac|ChromeOS|Linux|an unknown device))$/;

/** "Chrome on Windows": all that is kept of a browser's user-agent text. A label stays as it is. */
export function deviceLabel(userAgent: string | null | undefined): string {
  const ua = (userAgent ?? '').slice(0, 1000);
  if (LABEL_RE.test(ua)) return ua;
  const browser = BROWSERS.find(([re]) => re.test(ua))?.[1];
  const system = SYSTEMS.find(([re]) => re.test(ua))?.[1];
  return browser || system ? `${browser ?? 'A browser'} on ${system ?? 'an unknown device'}` : 'Unknown browser';
}
