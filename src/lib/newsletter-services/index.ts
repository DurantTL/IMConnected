// The newsletter services (issue #276). A function, not a list read while modules load.
import { brevo } from './brevo';
import { constantContact } from './constant-contact';
import { kit } from './kit';
import { mailchimp } from './mailchimp';
import { resendBroadcasts } from './resend';
import type { Adapter } from './types';

export const adapters = (): readonly Adapter[] => [mailchimp, constantContact, brevo, kit, resendBroadcasts];
export const adapterFor = (id: string): Adapter | undefined => adapters().find((a) => a.id === id);
