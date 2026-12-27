// One connection to one service (issue #276): the key (or a fresh access token) goes on every request, and nowhere else.
import { serviceDef, serviceValue, serviceVersion } from '../service-secrets';
import { keyedHash } from '../auth/secret';
import { organization } from '../organization';
import { ccAccessToken, ccConnected } from './cc-auth';
import { ask } from './request';
import { ServiceProblem, type Adapter, type Connection } from './types';

const keyOf = (a: Adapter) => serviceValue(a.id, 'api_key') ?? '';

/** Is there enough to ask this service anything? */
export function connected(a: Adapter): boolean {
  if (a.id === 'constantcontact') return ccConnected() && !!serviceValue(a.id, 'client_id') && !!serviceValue(a.id, 'client_secret');
  const def = serviceDef(a.id);
  return !!def && def.fields.filter((f) => f.required).every((f) => !!serviceValue(a.id, f.id));
}

/** The service's list of drafts, for when we can't say which one. */
export const draftsLink = (a: Adapter): string => a.draftsLink({ key: keyOf(a) });

/** The organization's name as a sender's name. */
export const ownSenderName = (): string => organization().name.replace(/[<>",;:@()[\]\\]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100);

export function connection(a: Adapter): Connection {
  if (!connected(a)) throw new ServiceProblem('setup', `${a.label} is not connected. An administrator connects it under Newsletter services.`);
  const oauth = a.id === 'constantcontact';
  const key = oauth ? '' : keyOf(a);
  const base = a.base({ key });
  if (!base) throw new ServiceProblem('setup', `The key for ${a.label} is not in the shape it gives. Enter it again.`);
  const setting = (field: string) => {
    if (field === 'dc') return /-(us[1-9]\d{0,2})$/.exec(key)?.[1] ?? '';
    if (field === 'from_name') return ownSenderName();
    const f = serviceDef(a.id)?.fields.find((x) => x.id === field);
    return f && !f.secret ? serviceValue(a.id, field) ?? '' : '';
  };
  const stamp = serviceVersion(a.id);
  let token = '';
  return {
    setting,
    stamp,
    mark: key && keyedHash(`newsletter-account ${a.id} ${key}`),
    async send(spec) {
      const target = async (refused: string) => {
        token = oauth ? await ccAccessToken(refused) : key;
        // Someone changed or removed the connection since this work began: it may be another account now.
        if (serviceVersion(a.id) !== stamp) throw new ServiceProblem('refused', `The connection to ${a.label} was changed just now.`);
        return { label: a.label, base, allow: a.allow, headers: a.auth(token) };
      };
      token = '';
      try {
        return await ask(await target(''), spec);
      } catch (err) {
        // An access token can end before its time: renew once. A refusal means nothing was done, so asking again is safe.
        if (oauth && token && err instanceof ServiceProblem && err.kind === 'auth') return await ask(await target(token), spec);
        throw err;
      }
    },
  };
}
