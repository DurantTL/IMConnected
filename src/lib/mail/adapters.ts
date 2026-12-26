// Every email service the site can use. The first is the default.
import { google } from './google';
import { microsoft } from './microsoft';
import { resend } from './resend';
import { ses } from './ses';
import { smtp } from './smtp';
import type { Adapter } from './types';

// A function, not a constant: these modules import each other in a circle through the database (db, backup, email), so
// nothing here may be read while the modules are still loading.
export const adapters = (): readonly Adapter[] => [resend, ses, microsoft, google, smtp];
export const adapter = (id: string): Adapter | undefined => adapters().find((a) => a.id === id);
