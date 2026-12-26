// Saving the organization details (issue #255, migration 065). The rules are in organization-rules.ts, the row in
// organization.ts. A save writes that one row and no other: never a story, a saved menu or the header and footer.
import { getDb } from './db';
import { tx } from './drafts';
import { audit } from './auth/audit';
import { invalidateStories } from './public-cache';
import { forgetOrganization, storedOrganization, writeOrganization, type Organization } from './organization';
import { ORGANIZATION_FIELDS, isDefaultOrganization, normalizeOrganization, readOrganizationRow, type OrganizationKey } from './organization-rules';

/** What the settings screen shows: the saved values read straight from the row. */
export function organizationView() {
  const row = storedOrganization(getDb());
  const who = row?.updated_by ? (getDb().prepare('SELECT name FROM users WHERE id = ?').get(row.updated_by) as { name: string } | undefined)?.name : undefined;
  return { value: readOrganizationRow(row?.config), version: row?.version ?? 0, changedBy: row ? who || 'Someone who no longer has an account' : null, changedAt: row?.updated_at ?? null };
}

export type OrganizationSave =
  | { status: 'saved' | 'unchanged' | 'conflict' }
  | { status: 'invalid'; error: string; field?: OrganizationKey };

/** Version-checked. The audit entry names the fields that changed, never their values. */
export function saveOrganization(input: Record<string, unknown>, expected: number, userId: number, ip: string): OrganizationSave {
  const next = normalizeOrganization(input, organizationView().value.timeZone);
  if (!next.ok) return { status: 'invalid', error: next.error, field: next.field };
  if (!Number.isSafeInteger(expected) || expected < 0) return { status: 'invalid', error: 'Reload the page before saving.' };
  const result = tx((): OrganizationSave => {
    const row = storedOrganization(getDb());
    if ((row?.version ?? 0) !== expected) return { status: 'conflict' };
    const before: Organization = readOrganizationRow(row?.config);
    const fields = ORGANIZATION_FIELDS.map((f) => f.key).filter((k) => before[k] !== next.value[k]);
    // What this release does not know (a later one added it) is kept.
    let kept: Record<string, unknown> = {};
    try { const old = JSON.parse(row?.config ?? '{}') as unknown; if (old && typeof old === 'object' && !Array.isArray(old)) kept = old as Record<string, unknown>; } catch { /* a damaged row is replaced */ }
    const config = JSON.stringify({ ...kept, ...next.value });
    if (row ? config === row.config : isDefaultOrganization(next.value)) return { status: 'unchanged' };
    writeOrganization(getDb(), config, expected + 1, userId);
    audit('organization.update', { userId, target: 'site:organization', detail: { version: expected + 1, fields }, ip });
    return { status: 'saved' };
  });
  if (result.status === 'saved') {
    forgetOrganization();
    invalidateStories();
  }
  return result;
}
