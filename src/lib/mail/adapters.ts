// Every email service the site can use. The first is the default.
import { resend } from './resend';
import { ses } from './ses';
import type { Adapter } from './types';

// A function, not a constant: these modules import each other in a circle through the database (db, backup, email), so
// nothing here may be read while the modules are still loading.
export const adapters = (): readonly Adapter[] => [resend, ses];
export const adapter = (id: string): Adapter | undefined => adapters().find((a) => a.id === id);
