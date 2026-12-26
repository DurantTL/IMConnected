// Ties each problem of a family notice form to its field (issue #270), the same way on the public form and the dashboard's:
// the field's id, aria-invalid, and aria-describedby naming the message beside it and any hint.
import type { FieldError } from './family-rules';

export interface FormErrors {
  list: FieldError[];
  id: (field: string) => string;
  /** What is said beside a field, or ''. */
  said: (field: string) => string;
  /** The attributes of the field itself; `hints` are ids of notes under it. */
  attrs: (field: string, ...hints: (string | false | undefined)[]) => { id: string; 'aria-invalid'?: 'true'; 'aria-describedby'?: string };
}

/** `prefix` keeps the ids apart from others on the page. */
export function formErrors(list: FieldError[], prefix = ''): FormErrors {
  const id = (field: string) => prefix + field;
  const of = (field: string) => list.filter((e) => e.field === field);
  return {
    list, id,
    said: (field) => of(field).map((e) => e.text).join(' '),
    attrs: (field, ...hints) => ({
      id: id(field),
      'aria-invalid': of(field).some((e) => !e.note) ? 'true' : undefined,
      'aria-describedby': [of(field).length > 0 && `${id(field)}-error`, ...hints].filter(Boolean).join(' ') || undefined,
    }),
  };
}
