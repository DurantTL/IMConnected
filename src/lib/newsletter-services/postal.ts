// For the services with no field of their own for it: the postal address entered with the connection, written as words that
// can hold no merge tag.
import { noMergeTags } from '../newsletter-data';
import { ServiceProblem, type Connection } from './types';

export function postalText(c: Connection): string {
  const words = noMergeTags(c.setting('postal_address')).trim();
  if (!words) throw new ServiceProblem('setup', 'Add your postal address to the connection first. The law asks for it in a newsletter.');
  return words;
}
export const postalHtml = (c: Connection): string => postalText(c).replace(/[&<>"'{}]/g, (ch) => `&#${ch.charCodeAt(0)};`);
