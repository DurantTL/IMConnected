// The questions asked of src/lib/permissions.ts, for the proof that the built-in roles decide as they did before roles
// became data (issue #244). The answers in role-decisions.json were produced from the code BEFORE that change
// (gen-role-decisions.mjs); scripts/test-roles.mjs asks the same questions of the current code and compares. Do not add
// new actions here: this is a record of the old behaviour.

export const OLD_GLOBAL = ['admin.manage', 'editors.view', 'account.manage', 'draft.create', 'bulk.use', 'story.list', 'submission.notify', 'media.use', 'media.manage', 'author.manage', 'author.link', 'church.manage', 'church.link', 'correction.remove', 'page.manage', 'topic.manage', 'profile.edit'];
export const OLD_DRAFT = ['draft.view', 'draft.edit', 'draft.publish', 'draft.schedule', 'draft.unschedule', 'draft.reject', 'draft.restore', 'draft.feature', 'draft.set_issue', 'draft.private', 'draft.submit', 'draft.withdraw', 'draft.request_changes', 'draft.approve', 'draft.assign', 'draft.note'];
export const OLD_STORY = ['story.edit', 'story.unpublish', 'story.feature', 'story.note'];
export const SECTION_LIST = ['news', 'youth', 'features', 'kids'];

export const ACTORS = {
  admin: { id: 1, role: 'admin', access: 'full', status: 'active' },
  adminOdd: { id: 1, role: 'admin', access: 'contributor', sections: ['news'], status: 'active' },
  editor: { id: 2, role: 'editor', access: 'full', status: 'active' },
  contributor: { id: 3, role: 'editor', access: 'contributor', status: 'active' },
  blankAccess: { id: 3, role: 'editor', access: '', status: 'active' },
  sectionOne: { id: 4, role: 'editor', access: 'section', sections: ['youth'], status: 'active' },
  sectionTwo: { id: 5, role: 'editor', access: 'section', sections: 'youth,columns,bogus', status: 'active' },
  sectionNone: { id: 6, role: 'editor', access: 'section', sections: '', status: 'active' },
  disabled: { id: 2, role: 'editor', access: 'full', status: 'disabled' },
  invited: { id: 1, role: 'admin', access: 'full', status: 'invited' },
  badRole: { id: 7, role: 'owner', access: 'full', status: 'active' },
};

const OTHER_ID = 99;
/** Every combination of what a draft decision can depend on. `createdBy` is 'self', 'other' or null. */
export const ITEMS = [];
for (const by of ['self', 'other', null]) for (const source of ['editor', 'form', 'agent', 'studio']) for (const status of ['new', 'in_review', 'published', 'rejected'])
  for (const everLive of [false, true]) for (const scheduled of [false, true]) for (const section of SECTION_LIST) for (const reviewState of ['draft', 'submitted', 'changes', 'approved'])
    ITEMS.push({ by, source, status, everLive, scheduled, section, reviewState });
export const itemFor = (actor, t) => ({ createdBy: t.by === 'self' ? actor.id : t.by === 'other' ? OTHER_ID : null, source: t.source, status: t.status, everLive: t.everLive, scheduled: t.scheduled, section: t.section, reviewState: t.reviewState });

/** A string of 0 and 1 packed to hex, so the record stays small. */
export const pack = (bits) => {
  let out = '';
  for (let i = 0; i < bits.length; i += 4) out += parseInt(bits.slice(i, i + 4).padEnd(4, '0'), 2).toString(16);
  return out;
};
const bit = (v) => (v ? '1' : '0');

/** Every decision about one actor. `reach(actor, path, method)` says whether the address answers this person. */
export function decide(P, actor, paths, reach) {
  const out = {};
  out.global = Object.fromEntries(OLD_GLOBAL.map((a) => [a, P.can(actor, a)]));
  out.draft = Object.fromEntries(OLD_DRAFT.map((a) => [a, pack(ITEMS.map((t) => bit(P.can(actor, a, itemFor(actor, t)))).join(''))]));
  out.assignable = pack(ITEMS.map((t) => bit(P.canBeAssigned(actor, itemFor(actor, t)))).join(''));
  out.moveDraft = Object.fromEntries(SECTION_LIST.map((to) => [to, pack(ITEMS.map((t) => bit(P.mayMoveDraft(actor, itemFor(actor, t), to))).join(''))]));
  out.sectionChoices = pack(ITEMS.map((t) => { const c = P.sectionChoices(actor, itemFor(actor, t)); return bit(c !== null); }).join(''));
  out.story = Object.fromEntries(SECTION_LIST.map((s) => [s, OLD_STORY.filter((a) => P.can(actor, a, { section: s }))]));
  out.moveStory = SECTION_LIST.flatMap((from) => SECTION_LIST.filter((to) => P.mayMoveStory(actor, from, to)).map((to) => `${from}>${to}`));
  out.draftScope = P.draftScope(actor);
  out.storyScope = P.storyScope(actor);
  out.extraChoices = P.extraChoices(actor);
  out.sectionsOf = P.sectionsOf(actor);
  out.homePath = P.homePath(actor);
  out.mayReview = P.mayReview(actor);
  out.label = P.levelLabel(actor);
  out.paths = Object.fromEntries(['GET', 'POST'].map((m) => [m, paths.filter((p) => reach(actor, p, m))]));
  return out;
}
