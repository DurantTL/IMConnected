// What the Roles screen says a role gives (issue #245): the menu, made by the function the real menu uses, and the
// permissions in words. Sections are all of them, so a right limited to sections shows as it would for someone who has one.
import { inPlaceWords } from './organization';
import { adminMenu } from './admin-menu';
import { currentGroups, groupWord } from './groups';
import { PERMISSIONS, type Grant, type Scope } from './permission-catalogue';
import { rightsOf } from './permissions';
import { featureOn } from './features';
import { roleActor } from './roles';
import { sections } from './sections';

const SCOPE_WORDS: Record<Exclude<Scope, 'group'>, string> = { all: 'Everything', sections: 'Their sections', own: 'Only their own' };
/** How far a right reaches, in words; the group scope says the organization's word for one (issue #267). */
export const scopeLabel = (scope: Scope): string => (scope === 'group' ? `Their ${groupWord().toLowerCase()}` : SCOPE_WORDS[scope]);

/** The permissions the screens name. Those of languages (issue #271) are left out while the feature is off, as before it. */
export const listedPermissions = () => (featureOn('languages') ? PERMISSIONS : PERMISSIONS.filter((p) => p.key !== 'language.manage' && p.key !== 'translation.check'));

export interface RolePreview { menu: string[]; can: string[] }

export function rolePreview(roleId: string, grants: readonly Grant[]): RolePreview {
  const actor = roleActor(roleId, grants, sections().map((s) => s.key), currentGroups().map((g) => g.key));
  const rights = rightsOf(actor);
  return {
    menu: adminMenu(actor).flatMap((g) => g.items.map((i) => i.label)),
    can: listedPermissions().filter((p) => rights.has(p.key)).map((p) => {
      const scopes = rights.get(p.key)!;
      return !p.scoped || scopes.has('all') ? inPlaceWords(p.label) : `${inPlaceWords(p.label)} (${[...scopes].map((s) => scopeLabel(s).toLowerCase()).join(' and ')})`;
    }),
  };
}

/** The permissions the role form has a switch for. The form says so when it is sent, so one it never showed is left alone. */
export const switchable = (): string[] => listedPermissions().filter((p) => !p.adminOnly && !p.floor).map((p) => p.key);

/** The rows a posted role form asks for: every `perm_<key>` with a value. The lists are checked again where they are saved. */
export function grantsFromForm(form: FormData): Grant[] {
  return PERMISSIONS.flatMap((p) => {
    const v = form.get(`perm_${p.key}`);
    return typeof v === 'string' && v ? [[p.key, v] as const] : [];
  });
}
