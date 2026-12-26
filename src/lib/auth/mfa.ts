import type { SessionUser } from './session';
import { hasConfirmedTotp } from './totp';
import { hasPasskey } from './passkeys';

/**
 * Whether a session that has not passed 2FA may enroll a second factor. Only true for a user with no
 * confirmed second factor yet (first-time enrollment); anyone who has one must verify it instead,
 * otherwise a stolen password could register an attacker's authenticator.
 * Enrollment handlers must call this and must also be listed by exact path in MFA_PAGES / MFA_API in
 * src/middleware.ts. A registered passkey counts as a confirmed second factor too.
 */
export function canEnrollWithoutMfa(user: Pick<SessionUser, 'id'>): boolean {
  return !hasConfirmedTotp(user.id) && !hasPasskey(user.id);
}
