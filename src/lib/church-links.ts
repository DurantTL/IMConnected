// "Link existing stories" for church and school entries (issue #185): stories whose typed church is one of the entry's names.
// The submitter's church is never read.
import { churchNames, getChurch, listChurches, type Church } from './churches';
import { profileLinks } from './profile-links';

export const churchLinks = profileLinks<Church>({ kind: 'church', column: 'church_id', field: 'church', permission: 'church.link', audit: 'church', get: getChurch, list: listChurches, names: churchNames });
