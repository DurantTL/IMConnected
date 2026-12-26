// What the Roles screen says a role gives (issue #245): the menu, made by the function the real menu uses, and the
// permissions in words. Sections are all of them, so a right limited to sections shows as it would for someone who has one.
import { inPlaceWords } from './organization';
import { adminMenu } from './admin-menu';
import { PERMISSIONS, type Grant, type Scope } from './permission-catalogue';
import { rightsOf } from './permissions';
import { roleActor } from './roles';
import { sections } from './sections';

export const SCOPE_LABEL: Record<Scope, string> = { all: 'Everything', sections: 'Their sections', own: 'Only their own' };

export interface RolePreview { menu: string[]; can: string[] }

export function rolePreview(roleId: string, grants: readonly Grant[]): RolePreview {
  const actor = roleActor(roleId, grants, sections().map((s) => s.key));
  const rights = rightsOf(actor);
  return {
    menu: adminMenu(actor).flatMap((g) => g.items.map((i) => i.label)),
    can: PERMISSIONS.filter((p) => rights.has(p.key)).map((p) => {
      const scopes = rights.get(p.key)!;
      return !p.scoped || scopes.has('all') ? inPlaceWords(p.label) : `${inPlaceWords(p.label)} (${[...scopes].map((s) => SCOPE_LABEL[s].toLowerCase()).join(' and ')})`;
    }),
  };
}

/** The permissions the role form has a switch for. The form says so when it is sent, so one it never showed is left alone. */
export const switchable = (): string[] => PERMISSIONS.filter((p) => !p.adminOnly && !p.floor).map((p) => p.key);

/** The rows a posted role form asks for: every `perm_<key>` with a value. The lists are checked again where they are saved. */
export function grantsFromForm(form: FormData): Grant[] {
  return PERMISSIONS.flatMap((p) => {
    const v = form.get(`perm_${p.key}`);
    return typeof v === 'string' && v ? [[p.key, v] as const] : [];
  });
}
