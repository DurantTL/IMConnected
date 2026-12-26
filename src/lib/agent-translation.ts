// What the AI agent's `language` and `translationOf` do to a draft it has just written (issue #271). Call inside the same
// transaction as the draft's own write. The agent never says that something is a translation, so what it does decides: words
// for one of several versions, any draft that is not in the main language, or a changed language make the draft a machine
// translation. A person has to check it before it can be published, and nothing the agent sends can set or clear that check.
import { AgentError } from './agent';
import { draftTranslation, effective, languageAllowed, liveSource, mainLanguage, markMachine, newSetKey, storedCode, versionsOf, writeDraftLanguage, writeDraftSet } from './translations';

export interface AgentTranslation {
  /** A language code, or '' for the site's main one; undefined keeps what is stored. */
  language?: string;
  /** The address of a live story this is a version of, or '' for none; undefined keeps what is stored. */
  translationOf?: string;
}

/** What an agent may send that puts words in front of readers. Anything else (Featured, an issue, a section) does not. */
const WORDS = ['title', 'dek', 'body', 'keyPoints', 'author', 'authorTitle', 'church', 'photoCredit', 'photos', 'announcement', 'liveStream'];

/** `sent` = the names of the fields in the request; `ownSlug` = the story this draft is for. */
export function agentTranslation(id: number, input: AgentTranslation, sent: Iterable<string>, ownSlug: string | null = null): void {
  const before = draftTranslation(id);
  const linkedIn = (set: string) => versionsOf(set).some((v) => v.draftId !== id && (ownSlug === null || v.slug !== ownSlug));
  const wasLinked = linkedIn(before.set); // asked first: a request may take the draft out of its set and rewrite it at once
  let language = before.language;
  if (input.language !== undefined) {
    const code = input.language || mainLanguage();
    if (!languageAllowed(code, before.language)) throw new AgentError('bad_language', 'language must be a code listed by GET /api/agent/sections.');
    language = storedCode(code);
    writeDraftLanguage(id, language);
  }
  // A draft with a story keeps the story's set unless it is given a new one: '' would leave a set's first story inside it.
  if (input.translationOf === '') writeDraftSet(id, ownSlug ? newSetKey() : '');
  else if (input.translationOf !== undefined) {
    if (input.language === undefined) throw new AgentError('language_required', 'Send language together with translationOf.');
    const source = liveSource(input.translationOf);
    if (!source) throw new AgentError('bad_translation_of', 'translationOf must be the slug of a published story.');
    if (effective(source.language) === effective(language)) throw new AgentError('translation_same_language', 'The story in translationOf is already in that language.');
    if (versionsOf(source.set).some((v) => v.state === 'live' && v.draftId !== id && v.slug !== ownSlug && v.language === effective(language))) throw new AgentError('translation_exists', 'That story already has a published version in this language. Use stories/reopen to change it.');
    writeDraftSet(id, source.set);
  }
  const fields = new Set(sent);
  const words = WORDS.some((k) => fields.has(k)), linked = wasLinked || linkedIn(draftTranslation(id).set);
  if (input.translationOf || effective(language) !== effective(before.language) || (linked ? words : effective(language) !== mainLanguage())) markMachine(id);
}
