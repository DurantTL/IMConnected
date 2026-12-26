// Sending: the chosen service, the backup only after a clear refusal, one retry after "too many requests", and 8 seconds
// for one message shared by all of that. A message a service may have taken is never sent again. Nothing here throws or
// logs an address.
import { redactSecrets } from '../service-secrets';
import { adapter } from './adapters';
import { record, reserve } from './log';
import { loadSettings, senderFor, type EmailSettings } from './settings';
import type { Adapter, Env, Outcome, Outgoing, Purpose } from './types';

export const SEND_BUDGET_MS = 8000; // for one message, a retry and the backup service included
const RETRY_WAIT_MAX_MS = 2000;
const BATCH_WAIT_MAX_MS = 5000;
/** With less than this left the backup is not started: a request cut off at once could still arrive. */
const BACKUP_MIN_MS = 1000;
const LIMITED = 'the hourly email limit was reached';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface Mail { to: string; subject: string; text: string; html: string; purpose?: Purpose }
export type SendResult = { sent: true; service?: string; backup?: boolean } | { sent: false; reason: string; detail?: string; service?: string; limited?: true; /** The service certainly did not take it. */ refused?: true };

interface Plan {
  settings: EmailSettings;
  /** The services to try, in order: those chosen that have their keys. */
  route: Adapter[];
  sender: { from: string; replyTo: string };
}

function plan(purpose: Purpose, env: Env): Plan | { problem: string } {
  const settings = loadSettings();
  const route = [settings.service, settings.backup].map((id) => adapter(id)).filter((a): a is Adapter => !!a && a.ready(env));
  if (!route.length) return { problem: 'email sending is not configured' };
  const sender = senderFor(purpose, env, settings, route[0].mailbox?.(env));
  return sender ? { settings, route, sender } : { problem: 'sender address is not configured' };
}

/** Why nothing could be sent for this purpose, or null. */
export function configProblem(purpose: Purpose, env: Env = process.env): string | null {
  try {
    const p = plan(purpose, env);
    return 'problem' in p ? p.problem : null;
  } catch {
    return 'email sending is not configured';
  }
}

const outgoing = (p: Plan, m: Mail): Outgoing => ({ from: p.sender.from, replyTo: p.sender.replyTo, to: m.to, subject: m.subject, text: m.text, html: m.html });

const guard = async (call: () => Promise<Outcome>): Promise<Outcome> => {
  try {
    return await call();
  } catch {
    return { result: 'unknown', reason: 'the email service could not be reached' };
  }
};

/** Words from a service, safe to show: no secret and no address, one short line. */
export function cleanDetail(text: string | undefined, env: Env): string | undefined {
  if (!text) return undefined;
  const out = redactSecrets(text, [], env)
    .replace(/[^\s<>()[\]{}"',;:=]+(?:@|%40)[^\s<>()[\]{}"',;:=]+/gi, '[address]')
    .slice(0, 200)
    .trim();
  return out || undefined;
}

/** Try the services in turn until one takes the message or may have. */
async function attempt(route: Adapter[], msg: Outgoing, env: Env, end: number): Promise<{ outcome: Outcome; used: Adapter }> {
  let retried = false;
  let last: { outcome: Outcome; used: Adapter } | undefined;
  for (const used of route) {
    if (last && end - Date.now() < BACKUP_MIN_MS) break;
    const once = () => guard(() => used.send(msg, env, Math.max(1, end - Date.now())));
    let outcome = await once();
    if (outcome.result === 'refused' && outcome.retryAfterMs !== undefined && !retried) {
      const wait = Math.min(RETRY_WAIT_MAX_MS, outcome.retryAfterMs);
      if (Date.now() + wait + 500 <= end) {
        retried = true;
        await sleep(wait);
        outcome = await once();
      }
    }
    last = { outcome, used };
    if (outcome.result !== 'refused') break;
  }
  return last!;
}

function finish(purpose: Purpose, p: Plan, done: { outcome: Outcome; used: Adapter }, env: Env): SendResult {
  const { outcome, used } = done;
  const backup = used.id !== p.settings.service;
  record(purpose, used.id, outcome.result, { backup, status: outcome.status });
  return outcome.result === 'accepted'
    ? { sent: true, service: used.id, backup }
    : { sent: false, reason: outcome.reason, detail: cleanDetail(outcome.detail, env), service: used.id, ...(outcome.result === 'refused' ? { refused: true as const } : {}) };
}

/** One message. */
export async function deliver(mail: Mail, env: Env = process.env): Promise<SendResult> {
  const purpose = mail.purpose ?? 'editorial';
  try {
    const p = plan(purpose, env);
    if ('problem' in p) return { sent: false, reason: p.problem };
    if (!reserve(1, purpose, p.settings.hourlyLimit)) {
      record(purpose, p.route[0].id, 'limited');
      return { sent: false, reason: LIMITED, limited: true };
    }
    return finish(purpose, p, await attempt(p.route, outgoing(p, mail), env, Date.now() + SEND_BUDGET_MS), env);
  } catch {
    return { sent: false, reason: 'the email could not be prepared' };
  }
}

/**
 * One message per recipient, in one request per 100 when the service can. A refused request goes to the backup one message
 * at a time; one that may have been taken is not sent again.
 */
export async function deliverBatch(mails: Mail[], purpose: Purpose, env: Env = process.env): Promise<{ sent: number; failed: number }> {
  let sent = 0;
  let failed = 0;
  if (!mails.length) return { sent, failed };
  try {
    const p = plan(purpose, env);
    if ('problem' in p) return { sent, failed: mails.length };
    const [first, ...rest] = p.route;
    if (!first.sendBatch) {
      for (const m of mails) {
        if ((await deliver({ ...m, purpose }, env)).sent) sent++;
        else failed++;
      }
      return { sent, failed };
    }
    const size = first.batchMax ?? 100;
    for (let i = 0; i < mails.length; i += size) {
      const all = mails.slice(i, i + size);
      const chunk = all.slice(0, reserve(all.length, purpose, p.settings.hourlyLimit)).map((m) => outgoing(p, m));
      if (chunk.length < all.length) {
        record(purpose, first.id, 'limited', { count: all.length - chunk.length });
        failed += all.length - chunk.length;
      }
      if (!chunk.length) continue;
      const started = Date.now();
      const once = () => guard(() => first.sendBatch!(chunk, env, SEND_BUDGET_MS));
      let outcome = await once();
      if (outcome.result === 'refused' && outcome.retryAfterMs !== undefined) {
        await sleep(Math.min(BATCH_WAIT_MAX_MS, outcome.retryAfterMs));
        outcome = await once();
      }
      if (outcome.result === 'refused' && rest.length) {
        const left = SEND_BUDGET_MS - (Date.now() - started);
        if (left >= BACKUP_MIN_MS) {
          for (const m of chunk) {
            if (finish(purpose, p, await attempt(rest, m, env, Date.now() + left), env).sent) sent++;
            else failed++;
          }
          continue;
        }
      }
      record(purpose, first.id, outcome.result, { backup: first.id !== p.settings.service, status: outcome.status, count: chunk.length });
      if (outcome.result === 'accepted') sent += chunk.length;
      else failed += chunk.length;
    }
    return { sent, failed };
  } catch {
    return { sent, failed: mails.length - sent };
  }
}
