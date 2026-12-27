// Newsletter services (issue #276): what every service's adapter offers. An adapter makes and updates DRAFTS and reads the
// names of audiences and senders. It never sends, never schedules and never reads or keeps a subscriber. To add a service:
// one file here, one line in index.ts, one entry in SERVICES (service-secrets.ts).

export type ServiceId = 'mailchimp' | 'constantcontact' | 'brevo' | 'kit' | 'resend_broadcasts';

/** An audience (list, tag, segment). `size` only when the list call already says it; never stored. */
export interface Audience { id: string; name: string; size?: number }
/** A sender the service knows. `name` is what is shown on the From line. */
export interface Sender { id: string; name: string; email: string; note?: string }

export interface DraftMail {
  /** Part of the draft's name at the service, so a draft that may have been made can be found again. */
  ref: string;
  name: string;
  subject: string;
  preview: string;
  html: string;
  text: string;
  audience: Audience;
  sender: Sender;
}

export interface Made {
  id: string;
  /** Where the service shows it (or its list of drafts). */
  link: string;
}

export interface RequestSpec {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH';
  /** Below the service's fixed base address, starting with a slash. */
  path: string;
  query?: Record<string, string | number>;
  body?: unknown;
}

/** One connection: every request goes through `send`, which holds the key and the list of allowed paths. */
export interface Connection {
  send(spec: RequestSpec): Promise<any>;
  /** A plain setting of the connection (never a secret), '' when it has none. */
  setting(field: string): string;
  /** Stands for the key (or sign-in) in use, for a service that does not say which account it belongs to. Not the key. */
  mark: string;
  /** Which saved version of the connection this is. */
  stamp: number;
}

export interface Adapter {
  id: ServiceId;
  label: string;
  /** The fixed address every request starts with. */
  base(connection: { key: string }): string | null;
  /** The request headers for the key or access token. */
  auth(key: string): Record<string, string>;
  /** Every `METHOD /path` this adapter may ask for. Anything else is refused before it leaves. */
  allow: readonly RegExp[];
  /** Where the service lists its drafts. */
  draftsLink(connection: { key: string }): string;
  /** A call that only shows the key works. Gives the service's own id of the account, or '' when it has none. */
  check(c: Connection): Promise<string>;
  /** The service has no id for an account, so the key stands for it. Without this, an answer with no id settles nothing. */
  noAccountId?: true;
  /** The sender's name is this organization's own (connection setting `from_name`), not one kept at the service. */
  namedHere?: true;
  audiences(c: Connection): Promise<Audience[]>;
  senders(c: Connection): Promise<Sender[]>;
  /** Put this service's own unsubscribe and address fields where the generator's markers are. */
  fill(mail: { html: string; text: string }, c: Connection): { html: string; text: string };
  /** `made` is called as soon as the service has a draft, so a failure after that can be finished later. */
  create(c: Connection, mail: DraftMail, made: (id: string) => void): Promise<Made>;
  /**
   * Reads the draft there first. Throws `gone` when it is not there or its name does not hold `mail.ref` (then it is someone
   * else's), `not_draft` when it is no longer a draft. `changed` is called after the first write went through. The words
   * are written before the audience and sender where the service lets us, so a half-done update is the harmless half.
   */
  update(c: Connection, id: string, mail: DraftMail, changed: () => void): Promise<Made>;
  /** The draft whose name holds `ref`, or null. */
  find(c: Connection, ref: string): Promise<Made | null>;
  /** Something the person must look at in the service before sending. */
  lookAt?: string;
  /** A sentence when the filled email may be larger than the service takes, else ''. */
  sizeNote?(html: string): string;
}

export type ProblemKind =
  /** Certainly not done. */
  | 'refused'
  /** May have been done: never ask again without the person's say. */
  | 'unknown'
  | 'auth' | 'gone' | 'not_draft' | 'setup';

export class ServiceProblem extends Error {
  readonly kind: ProblemKind;
  /** The service's status, when it answered with a refusal. */
  readonly status: number;
  constructor(kind: ProblemKind, message: string, status = 0) {
    super(message);
    this.kind = kind;
    this.status = status;
    this.name = 'ServiceProblem';
  }
}
