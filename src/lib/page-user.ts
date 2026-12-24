// A guard against mix-ups on a shared computer (issue #182), never a permission input: an editor page sends the id of the
// person it was opened by, and a request that now arrives under someone else's session is refused, so one person's typed
// text is not saved under another's name. No id (an older tab, a form sent without JavaScript) changes nothing.
export const OTHER_USER = 'Someone else is signed in on this computer now, so nothing was saved.';

export const otherUser = (sent: unknown, userId: number): boolean => typeof sent === 'string' && sent !== '' && sent !== String(userId);
