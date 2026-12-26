// What every email service looks like to the rest of the site (issue #248). A new service is one adapter file, one entry
// in ADAPTERS (adapters.ts) and one entry in SERVICES (service-secrets.ts) for its keys.

/** Why a message is sent: it picks the sender and whether the hourly limit applies. */
export type Purpose = 'security' | 'editorial' | 'people' | 'test';
export const PURPOSE_LABEL: Record<Purpose, string> = {
  security: 'Invitations and security',
  editorial: 'Editorial notices',
  people: 'People who sent stories',
  test: 'Test message',
};

export type Env = Record<string, string | undefined>;

/** One message ready to hand to a service. */
export interface Outgoing {
  from: string;
  replyTo: string;
  to: string;
  subject: string;
  text: string;
  html: string;
}

/**
 * What became of one request to a service.
 *   accepted  the service took it.
 *   refused   it did not take it, for certain: it is safe to try again or to try the backup service.
 *   unknown   it may have taken it (timeout, 5xx, a broken answer): it is NEVER sent again, anywhere.
 * `detail` is the service's own words; send.ts cleans it before anyone sees it.
 */
export type Outcome =
  | { result: 'accepted'; status: number }
  | { result: 'refused'; reason: string; status?: number; retryAfterMs?: number; detail?: string }
  | { result: 'unknown'; reason: string; status?: number; detail?: string };

export interface Adapter {
  /** The same id as its entry in SERVICES. */
  id: string;
  label: string;
  /** Are its keys there? Never throws. */
  ready(env: Env): boolean;
  /** The address of the mailbox it sends through, when it has one: the sender when none is set anywhere. */
  mailbox?(env: Env): string | undefined;
  /** One request, at most `ms` long, no redirect followed. Never throws. */
  send(msg: Outgoing, env: Env, ms: number): Promise<Outcome>;
  /** Several messages in one request, when the service can. */
  batchMax?: number;
  sendBatch?(msgs: Outgoing[], env: Env, ms: number): Promise<Outcome>;
}
