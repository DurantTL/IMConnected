// Publishing rules (issue #304): what a rule asks for, and whether something meets it. Pure: no database. publishing.ts is
// the only reader of the saved row, and asks these.
import { walkStoryBlocks, type StoryBlock } from './story-blocks.ts';

export interface PublishingRules { secondPerson: boolean; photoAlt: boolean; summary: boolean; transcript: boolean; noticesExempt: boolean; ask: boolean }
export const RULE_KEYS = ['secondPerson', 'photoAlt', 'summary', 'transcript', 'noticesExempt', 'ask'] as const satisfies readonly (keyof PublishingRules)[];
export const NO_RULES: PublishingRules = { secondPerson: false, photoAlt: false, summary: false, transcript: false, noticesExempt: false, ask: false };

/** A stored row, leniently: only `true` turns a rule on. Null when it is not a settings object at all. */
export function readRulesRow(config: string): PublishingRules | null {
  try {
    const v: unknown = JSON.parse(config);
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
    return Object.fromEntries(RULE_KEYS.map((k) => [k, (v as Record<string, unknown>)[k] === true])) as unknown as PublishingRules;
  } catch {
    return null;
  }
}

/** Module types that must carry a transcript once they hold a recording or a link. A new kind (video) is one more entry. */
const TRANSCRIBED: readonly string[] = ['audio'];

export type RuleCode = 'summary_required' | 'photo_alt_required' | 'image_alt_required' | 'transcript_required' | 'second_person';

export const RULE_CODES: ReadonlySet<string> = new Set<RuleCode>(['summary_required', 'photo_alt_required', 'image_alt_required', 'transcript_required', 'second_person']);

export interface RuleContent {
  /** 'announcement' or 'event' for a notice; anything else is a story. */
  kind: string | null | undefined;
  dek: string;
  /** One description per photo, as it would be published. */
  photoAlts: readonly string[];
  blocks: StoryBlock[] | null | undefined;
  /** Does the text itself show a picture (Markdown) without a description? */
  bareImage?: boolean;
}

/** The "required before publishing" rules this content does not meet. An author is required anyway (story-publish.ts). */
export function contentRuleCodes(rules: PublishingRules, c: RuleContent): RuleCode[] {
  const notice = c.kind === 'announcement' || c.kind === 'event';
  const out: RuleCode[] = [];
  if (rules.summary && !(notice && rules.noticesExempt) && !c.dek.trim()) out.push('summary_required');
  if (rules.photoAlt && c.photoAlts.some((a) => !a.trim())) out.push('photo_alt_required');
  if (rules.photoAlt && c.bareImage) out.push('image_alt_required');
  if (rules.transcript && [...walkStoryBlocks(c.blocks ?? [])].some((b) => TRANSCRIBED.includes(b.type) && !!(b.file || b.url) && !b.transcript?.trim())) out.push('transcript_required');
  return out;
}

/**
 * THE second-person rule, in one place. `authors` are the people who changed the draft's content since it last went live
 * (or was created); the AI agent, IMConnected Studio and the public form are not people. `approvers` are those whose
 * approval no later change of content has ended, and `approvedNow` that the draft's approval still matches its version.
 *
 * The publisher (or scheduler) may go ahead when they did not change it at all (they are the second person), when somebody
 * else changed it too, or when somebody else approved it as it is now. A scheduled publish is asked twice (publishing.ts).
 */
export function needsAnotherPerson(publisher: number, authors: readonly number[], approvers: readonly number[], approvedNow: boolean): boolean {
  if (!authors.length || authors.some((a) => a !== publisher)) return false;
  return !(approvedNow && approvers.some((a) => a !== publisher));
}
