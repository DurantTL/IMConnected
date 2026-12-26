// The one request that is being answered while someone "sees the dashboard as a role" (issue #245): the reduced person
// that permissions.ts made (viewingAs), so code that loads the signed-in person again (draft-access.ts) gets the same one,
// and housekeeping that lists do when opened stays off. Nothing is decided here.
import { AsyncLocalStorage } from 'node:async_hooks';
import type { Actor } from './permissions';

const store = new AsyncLocalStorage<Actor>();
export const viewingNow = (): Actor | undefined => store.getStore();
export const whileViewing = <T>(actor: Actor, work: () => T): T => store.run(actor, work);
