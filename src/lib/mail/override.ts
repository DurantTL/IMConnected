// Test-only addresses for the email services (issue #287), in the style of SES_API_URL: ignored under NODE_ENV=production
// unless MAIL_TEST_ENDPOINTS=1.
import type { Env } from './types';

export const TEST_VARS = ['MSMAIL_TOKEN_URL', 'MSMAIL_API_URL', 'GMAIL_TOKEN_URL', 'GMAIL_API_URL', 'SMTP_TEST_ADDRESS', 'SMTP_TEST_CA'] as const;

export const overridesAllowed = (env: Env) => env.NODE_ENV !== 'production' || env.MAIL_TEST_ENDPOINTS === '1';

export const testSetting = (name: (typeof TEST_VARS)[number], env: Env): string | undefined => (overridesAllowed(env) ? env[name]?.trim() || undefined : undefined);

/** The service's own address, or the test one. null (nothing is sent) for a test address that is neither https nor loopback http. */
export function endpoint(name: 'MSMAIL_TOKEN_URL' | 'MSMAIL_API_URL' | 'GMAIL_TOKEN_URL' | 'GMAIL_API_URL', real: string, env: Env): string | null {
  const override = testSetting(name, env);
  if (!override) return real;
  try {
    const u = new URL(override);
    return u.protocol === 'https:' || (u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)) ? u.href.replace(/\/+$/, '') : null;
  } catch {
    return null;
  }
}
