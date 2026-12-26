// Saving the publishing rules (issue #304, migration 071). The rules are decided in publishing.ts; a save writes this one
// row and nothing else, so no draft or story changes.
import { getDb } from './db';
import { tx } from './drafts';
import { audit } from './auth/audit';
import { publisherCount, storedPublishing } from './publishing';
import { NO_RULES, RULE_KEYS, readRulesRow, type PublishingRules } from './publishing-rules';

export const TOO_FEW_PUBLISHERS = 'Only one person can publish at the moment, so “A second person must approve” can’t be turned on. Give another person the right to publish first, under People.';

export function publishingView() {
  const row = storedPublishing();
  const who = row?.updated_by ? (getDb().prepare('SELECT name FROM users WHERE id = ?').get(row.updated_by) as { name: string } | undefined)?.name : undefined;
  return { rules: (row && readRulesRow(row.config)) || NO_RULES, unreadable: !!row && !readRulesRow(row.config), version: row?.version ?? 0, publishers: publisherCount(), changedBy: row ? who || 'Someone who no longer has an account' : null, changedAt: row?.updated_at ?? null };
}

export type RulesSave = { status: 'saved' | 'unchanged' | 'conflict' } | { status: 'invalid'; error: string };

function refusal(rules: PublishingRules, expected: number): RulesSave | { status: 'ok'; changed: (keyof PublishingRules)[] } {
  if (!Number.isSafeInteger(expected) || expected < 0) return { status: 'invalid', error: 'Reload the page before saving.' };
  const row = storedPublishing();
  if ((row?.version ?? 0) !== expected) return { status: 'conflict' };
  const before = (row && readRulesRow(row.config)) || NO_RULES;
  const changed = RULE_KEYS.filter((k) => rules[k] !== before[k]);
  // Only turning it on needs two publishers: with one left, everything else can still be saved and it can be turned off.
  if (changed.includes('secondPerson') && rules.secondPerson && publisherCount() < 2) return { status: 'invalid', error: TOO_FEW_PUBLISHERS };
  return { status: 'ok', changed };
}

/** Everything that can be refused without asking for the second step again. */
export function checkPublishingSave(rules: PublishingRules, expected: number): RulesSave | { status: 'ok' } {
  const r = refusal(rules, expected);
  return r.status !== 'ok' ? r : r.changed.length ? { status: 'ok' } : { status: 'unchanged' };
}

/** Version-checked. The audit entry names the rules that changed, never anything else. */
export function savePublishing(rules: PublishingRules, expected: number, userId: number, ip: string): RulesSave {
  return tx((): RulesSave => {
    const r = refusal(rules, expected);
    if (r.status !== 'ok') return r;
    if (!r.changed.length) return { status: 'unchanged' };
    // What this release does not know (a later one added it) is kept.
    let kept: Record<string, unknown> = {};
    try {
      const old = JSON.parse(storedPublishing()?.config ?? '{}') as unknown;
      if (old && typeof old === 'object' && !Array.isArray(old)) kept = old as Record<string, unknown>;
    } catch { /* a damaged row is replaced */ }
    getDb().prepare('INSERT INTO publishing_rules (id, config, version, updated_by, updated_at) VALUES (1, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET config = excluded.config, version = excluded.version, updated_by = excluded.updated_by, updated_at = excluded.updated_at')
      .run(JSON.stringify({ ...kept, ...rules }), expected + 1, userId, Date.now());
    audit('publishing.update', { userId, target: 'site:publishing-rules', detail: { version: expected + 1, changed: r.changed }, ip });
    return { status: 'saved' };
  });
}
