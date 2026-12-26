#!/usr/bin/env node
// Put the sign-in and security settings (issue #246) back to the defaults and end one person's pause, for a site where
// nobody can get in any more (for example a sign-in provider was removed from the server after passwords were turned off).
// Usage: node scripts/reset-security-settings.mjs [email of a paused account]
//   Docker: docker compose exec imconnected node scripts/reset-security-settings.mjs
// A PERSON runs this on the server. It turns every sign-in method on, restores the standard times and allows invitations to
// any domain. It signs nobody out who is still signed in, and changes no account except the named pause.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase, runMigrations, readMigrationsFromDir } from '../src/lib/db/db-core.mjs';

const args = process.argv.slice(2);
if (args.length > 1 || args.some((a) => a.startsWith('--'))) {
  console.error('Usage: node scripts/reset-security-settings.mjs [email of a paused account]');
  process.exit(1);
}
const email = (args[0] || '').trim().toLowerCase();
const here = path.dirname(fileURLToPath(import.meta.url));
const db = openDatabase();
runMigrations(db, readMigrationsFromDir(path.join(here, '../src/lib/db/migrations')));

const user = email ? db.prepare('SELECT id FROM users WHERE email = ?').get(email) : null;
if (email && !user) {
  console.error('No account with that email. Nothing changed.');
  process.exit(1);
}
const now = Date.now();
db.exec('BEGIN IMMEDIATE');
try {
  // Sign-ins that had already ended under the stored times go first, so a longer standard time never brings one back.
  let old = {};
  try {
    old = JSON.parse(db.prepare('SELECT config FROM security_settings WHERE id = 1').get()?.config ?? '{}') ?? {};
  } catch { /* unreadable: the standard times applied */ }
  // Only the choices the screen offers count, as in security-rules.ts.
  const days = [1, 3, 7, 14, 30].includes(old.lifetimeDays) ? old.lifetimeDays : 7, hours = [1, 4, 8, 12, 24].includes(old.idleHours) ? old.idleHours : 12;
  db.prepare('DELETE FROM sessions WHERE expires_at <= ? OR created_at + ? <= ? OR last_seen_at + ? <= ?').run(now, days * 86400000, now, hours * 3600000, now);
  // The row stays, empty, with a higher version: a page left open from before is refused.
  db.prepare("UPDATE security_settings SET config = '{}', version = version + 1, updated_by = NULL, updated_at = ? WHERE id = 1").run(now);
  if (user) db.prepare('UPDATE users SET paused_until = NULL, updated_at = ? WHERE id = ?').run(now, user.id);
  db.prepare('INSERT INTO audit_log (at, user_id, action, target, detail, ip) VALUES (?, NULL, ?, ?, NULL, NULL)').run(now, 'admin.security_reset', user ? `user:${user.id}` : null);
  db.exec('COMMIT');
} catch (err) {
  db.exec('ROLLBACK');
  throw err;
}
console.log(`Sign-in and security settings are back to the defaults.${user ? ` The pause on user ${user.id} has ended.` : ''}`);
