import { getDb } from './db';
import { idleMs, lifetimeMs } from './security-settings';
import { sweepCovers } from './issue-covers';
import { sweepLibrary } from './library-sweep';
import { sweepNewsletterPictures } from './newsletter-store';
import { sweepAuthorPhotos } from './authors';
import { sweepPagePhotos } from './pages';
import { expireFamilyData, sweepFamilyPhotos } from './family-notices';
import { sweepAudio } from './audio-files';
import { videoStore } from './video-files';
import { documentStore } from './document-files';
import { scrubPending, scrubWithRetry } from './db-scrub';
import { expireReturnedPhotos } from './my-profile';
import { pruneLog } from './mail/log';
import { pruneMisses } from './search-store';
import { pruneMissed } from './redirect-store';
import { pruneAudience } from './audience';
import { pruneFigures } from './search-console';

const DAY_MS = 24 * 60 * 60 * 1000;
export const AUDIT_RETENTION_MS = 2 * 365 * DAY_MS;

/** Delete old audit entries (2 years) and expired sessions, WebAuthn challenges and invites. Returns the counts. */
export function runRetention(now = Date.now()) {
  const db = getDb();
  const audit = db.prepare('DELETE FROM audit_log WHERE at < ?').run(now - AUDIT_RETENTION_MS);
  const sessions = db.prepare('DELETE FROM sessions WHERE expires_at <= ? OR created_at <= ? OR last_seen_at <= ?').run(now, now - lifetimeMs(), now - idleMs());
  const challenges = db.prepare('DELETE FROM webauthn_challenges WHERE expires_at <= ?').run(now);
  const invites = db.prepare('DELETE FROM invites WHERE expires_at <= ?').run(now);
  return { audit: Number(audit.changes), sessions: Number(sessions.changes), challenges: Number(challenges.changes), invites: Number(invites.changes) };
}

let lastRun = 0;
let timer: ReturnType<typeof setInterval> | undefined;

function safeRun(): void {
  try {
    const n = runRetention();
    lastRun = Date.now();
    if (scrubPending()) scrubWithRetry(); // something removed but not yet cleared before a restart (issues #191, #247, #270)
    pruneLog(); // the list of recent emails: 30 days at most (issue #248)
    pruneMisses(); // searches that found nothing: 90 days at most (issue #262)
    pruneMissed(); // missed addresses: 90 days at most (issue #263)
    pruneAudience(); // visitor totals past the time they are kept (issue #279)
    pruneFigures(); // words from Google search nobody asked for in 30 days (issue #281)
    const covers = sweepCovers(); // replaced newsletter covers past their grace period (issue #194)
    if (covers) console.log(`[retention] removed ${covers} old issue covers`);
    const expired = expireReturnedPhotos(); // photos of profile changes sent back over 30 days ago (issue #219)
    if (expired) console.log(`[retention] removed the photo from ${expired} sent-back profile changes`);
    const portraits = sweepAuthorPhotos(); // replaced profile photos past their grace period (issue #184)
    if (portraits) console.log(`[retention] removed ${portraits} old profile photos`);
    const pagePhotos = sweepPagePhotos(); // page photos no copy or version uses (issue #189)
    if (pagePhotos) console.log(`[retention] removed ${pagePhotos} unused page photos`);
    const family = expireFamilyData(); // family notices and senders' details past their time (issue #270)
    if (family.contacts || family.notices) console.log(`[retention] removed ${family.contacts} family notice contacts and ${family.notices} family notices`);
    const familyPhotos = sweepFamilyPhotos(); // family notice photos nothing names
    if (familyPhotos) console.log(`[retention] removed ${familyPhotos} unused family notice photos`);
    const recordings = sweepAudio(); // recordings nothing mentions (issue #257)
    if (recordings) console.log(`[retention] removed ${recordings} unused recordings`);
    const clips = videoStore.sweep(); // video and captions files nothing mentions (issue #258)
    if (clips) console.log(`[retention] removed ${clips} unused video files`);
    const pdfs = documentStore.sweep(); // documents nothing mentions (issue #310)
    if (pdfs) console.log(`[retention] removed ${pdfs} unused documents`);
    const orphans = sweepLibrary(); // library files a crash left behind (issue #183)
    if (orphans) console.log(`[retention] removed ${orphans} unused library files`);
    const emailPictures = sweepNewsletterPictures(); // copies no edition mentions (issue #275)
    if (emailPictures) console.log(`[retention] removed ${emailPictures} unused newsletter pictures`);
    if (n.audit || n.sessions || n.challenges || n.invites) console.log(`[retention] removed ${n.audit} audit entries, ${n.sessions} sessions, ${n.challenges} challenges, ${n.invites} invites`);
  } catch (err) {
    console.error('[retention] failed:', err instanceof Error ? err.message : err);
  }
}

/**
 * Called from the middleware on admin requests once the database is open. The first call after a start
 * runs the cleanup (startup), a daily timer repeats it, and a request that finds the last run over a day
 * old runs it too (in case the timer was missed). Cheap otherwise: one timestamp compare.
 */
export function ensureRetention(): void {
  if (!timer) {
    timer = setInterval(safeRun, DAY_MS);
    timer.unref?.();
  }
  if (Date.now() - lastRun >= DAY_MS) safeRun();
}
