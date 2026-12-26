// The address a reader asked for. A photo that may not be sent is handed to the app under a made-up address, so its answer
// is the one an address that never existed gets (photo-static.ts); a forward (issue #263) has to see the real one, or it
// would not apply, and a folder forward would tell the two apart.
import type { IncomingMessage } from 'node:http';

const ASKED = Symbol.for('imconnected.asked-address');
type Asked = IncomingMessage & { [ASKED]?: string };

export const keepAsked = (req: IncomingMessage): void => { (req as Asked)[ASKED] ??= req.url ?? ''; };
export const askedUrl = (req: IncomingMessage): string => (req as Asked)[ASKED] ?? req.url ?? '';
