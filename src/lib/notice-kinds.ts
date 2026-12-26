// The one table of the site's emails (issue #249): what each is called, why it is sent (which sender and hourly limit),
// who may get it anyway, and what an organization or a person may change. Pure: no database, no imports.

export const NOTICE_KEYS = ['invite', 'backup', 'submission', 'review', 'changes', 'approved', 'assigned', 'family', 'summary', 'confirm', 'published'] as const;
export type NoticeKind = (typeof NOTICE_KEYS)[number];

export interface NoticeInfo {
  name: string;
  about: string;
  purpose: 'security' | 'editorial' | 'people';
  /** May the organization stop it being sent at all? Never for security messages. */
  orgCanStop: boolean;
  /** May the organization say which roles get it? It only ever narrows who the permission allows. */
  byRole: boolean;
  /** May a person choose right away, once a day or off for themselves? */
  personal: boolean;
  /** The users column that says whether a person wants it: what an older image reads too. */
  column: 'notify_submissions' | 'notify_review' | 'notify_changes' | 'notify_approved' | 'notify_assigned' | null;
  /** Does "only my sections" apply? Only to the messages that go to many people about a draft. */
  bySection: boolean;
  /** The permission a recipient needs anyway, whatever any setting says. */
  needs: 'submission.notify' | 'draft.publish' | 'draft.view' | 'backups.manage' | 'family.manage' | null;
  /** Who can get it, in words. */
  who: string;
}

const staff = { purpose: 'editorial', orgCanStop: true, byRole: true, personal: true } as const;
const security = { purpose: 'security', orgCanStop: false, byRole: false, personal: false, column: null, bySection: false } as const;
const submitter = { purpose: 'people', orgCanStop: true, byRole: false, personal: false, column: null, bySection: false, needs: null } as const;

export const NOTICES: Readonly<Record<NoticeKind, NoticeInfo>> = {
  invite: { ...security, name: 'Invitations to join', about: 'The link a new person uses to set up their account.', needs: null, who: 'The person invited.' },
  backup: { ...security, name: 'Backup warnings', about: 'No backup has succeeded for two days.', needs: 'backups.manage', who: 'People who manage backups.' },
  submission: { ...staff, name: 'New submissions', about: 'A story, announcement or event arrived from the public form or the AI agent.', column: 'notify_submissions', bySection: true, needs: 'submission.notify', who: 'People who may open the draft and edit other people’s work.' },
  review: { ...staff, name: 'Sent for review', about: 'A draft is waiting for review.', column: 'notify_review', bySection: true, needs: 'draft.publish', who: 'People who may publish the draft.' },
  changes: { ...staff, name: 'Changes requested', about: 'An editor asked the writer for changes.', column: 'notify_changes', bySection: false, needs: 'draft.view', who: 'The person who started the draft.' },
  approved: { ...staff, name: 'Approved', about: 'A writer’s draft was approved.', column: 'notify_approved', bySection: false, needs: 'draft.view', who: 'The person who started the draft.' },
  assigned: { ...staff, name: 'Assigned to you', about: 'A draft was assigned to someone.', column: 'notify_assigned', bySection: false, needs: 'draft.view', who: 'The person it is assigned to.' },
  family: { ...staff, personal: false, name: 'New family notices', about: 'A family sent a notice from the website. The email says which kind and links to it: no names or contact details.', column: null, bySection: false, needs: 'family.manage', who: 'People who look after family notices and have the new-submission email on. Nobody in quiet hours or with a daily summary: Home and My work show what is waiting.' },
  summary: { purpose: 'editorial', orgCanStop: false, byRole: false, personal: false, column: null, bySection: false, needs: null, name: 'Daily summary and held messages', about: 'One message listing several notices, for people who chose once a day or set quiet hours.', who: 'Whoever chose it on My account.' },
  confirm: { ...submitter, name: 'Address confirmation', about: 'Asks someone who used the public form to confirm their email address. Without it, no thank-you message is sent either.', who: 'The person who sent the form.' },
  published: { ...submitter, name: 'Your story is published', about: 'A thank-you with the link, once, to someone whose address is confirmed.', who: 'The person who sent the form.' },
};

export const isNoticeKind = (v: unknown): v is NoticeKind => typeof v === 'string' && (NOTICE_KEYS as readonly string[]).includes(v);
/** The kinds a person chooses for themselves. */
export const PERSONAL_KEYS = NOTICE_KEYS.filter((k) => NOTICES[k].personal);
/** When the daily summary goes out, America/Chicago. */
export const SUMMARY_HOUR = 7;
