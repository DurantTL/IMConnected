// Posting to Facebook and Instagram (issue #284): the limits and the plain words. Pure, so the server, the browser and
// the tests share it.
import { countLetters, otherLimits } from './social-rules.ts';

export const POST_NETS = ['fb', 'ig'] as const;
export type PostNet = (typeof POST_NETS)[number];
export const isPostNet = (v: unknown): v is PostNet => v === 'fb' || v === 'ig';
export const POST_NET_LABEL: Record<PostNet, string> = { fb: 'Facebook', ig: 'Instagram' };

/** Sizes that fit Instagram's 4:5 to 1.91:1 (and so Facebook). The tall story size does not. */
export const POST_SIZES = ['phone', 'square'] as const;
export type PostSize = (typeof POST_SIZES)[number];
export const isPostSize = (v: unknown): v is PostSize => v === 'phone' || v === 'square';
/** The pixels the browser draws them at (design/picture.ts) and the server expects. */
export const POST_PIXELS: Record<PostSize, { w: number; h: number }> = { phone: { w: 1080, h: 1350 }, square: { w: 1080, h: 1080 } };
export const PICTURES_MAX = 10;
export const PICTURE_MAX_BYTES = 8 * 1024 * 1024;
export const UPLOAD_MAX_BYTES = 30 * 1024 * 1024;

/** '' when the words and pictures fit the network, else what is wrong. */
export function postProblem(net: PostNet, words: string, pictures: number): string {
  if (pictures < 1 || pictures > PICTURES_MAX) return `${POST_NET_LABEL[net]} takes 1 to ${PICTURES_MAX} pictures here.`;
  const limit = net === 'ig' ? 2200 : 63206, n = countLetters(net, words);
  if (n > limit) return `The ${POST_NET_LABEL[net]} words are ${n - limit} letters too long (${limit} at most). Shorten them on the Words tab.`;
  return otherLimits(net, words);
}

/** Why something did not go out, by the code kept with it. */
export const SEND_WORDS: Record<string, string> = {
  changed: 'Cancelled because the post was changed after it was confirmed. Confirm it again.',
  cancelled: 'Cancelled before it went.',
  disconnected: 'Cancelled because the accounts were disconnected.',
  ended: 'Cancelled because the Facebook sign-in ended. Once an administrator has signed in again, confirm it again.',
  newapp: 'Cancelled because the details of the Meta app were changed. Once an administrator has connected again, confirm it again.',
  newpage: 'Cancelled because another Page was connected. Confirm it again for that one.',
  marked: 'Cancelled because it was marked as posted by hand.',
  retry: 'You chose to try again.',
  late: 'Not posted: the time passed long before the server could post it. Post it now or choose another time.',
  off: 'Not posted: Social posts were switched off.',
  person: 'Not posted: the person who confirmed it may no longer post it.',
  source: 'Not posted: the story it is made from is not live, or a photo in it is no longer available.',
  account: 'Not posted: the connected account is not the one that was confirmed. Confirm it again.',
  reconnected: 'Not posted: the accounts were connected again while it was being made ready. Nothing went out. Confirm it again.',
  slow: 'Not posted: making it ready took too long. Nothing went out. Post it again.',
  connection: 'Not posted: the connection has ended. Connect again under Connected accounts.',
  pictures: 'Not posted: the pictures made for it are no longer there. Confirm it again.',
  address: 'Not posted: Instagram fetches the pictures from your site, and the site’s address can’t be reached from outside.',
  interrupted: 'Not posted: the server stopped while getting it ready. Nothing went out.',
  container: 'Not posted: Instagram could not use the pictures.',
  // These four are followed by what explain() said (meta/api.ts).
  auth: 'Not posted.',
  permission: 'Not posted.',
  busy: 'Not posted.',
  refused: 'Not posted.',
  unknown: 'It may have been posted. Look there first, then choose Posted. Press Try again only if it is not there.',
};
/** Results a person has to see (Home, the Social list): it did not go out, or nobody knows. */
export const TROUBLE_CODES_OFF = ['cancelled', 'retry', 'marked'] as const;
/** Where to look: the Page or the Instagram account itself. '' when there is no safe address. */
export function accountUrl(net: PostNet, id: string, name: string): string {
  if (net === 'fb') return /^\d{1,30}$/.test(id) ? `https://www.facebook.com/${id}` : '';
  return /^[A-Za-z0-9._]{1,30}$/.test(name) ? `https://www.instagram.com/${name}/` : '';
}
export const sendWords = (code: string, detail: string): string => [SEND_WORDS[code] ?? 'Not posted.', detail].filter(Boolean).join(' ');
