// Reading the design choices from the appearance form (issue #282), for saving and previewing alike.
import { DESIGN_FIELDS, normalizeDesign, type Design } from './site-design.ts';

/** The posted choices, or undefined for a form without them (an older tab). Throws for anything not offered. */
export function designFromForm(form: FormData): Design | undefined {
  if (!form.has('design_present')) return undefined;
  return normalizeDesign(Object.fromEntries(DESIGN_FIELDS.map((f) => [f.key, form.get(`sd_${f.key}`) ?? ''])));
}
