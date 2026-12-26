// Which languages have a live story, so which have a page (issue #271). No page code, so navigation can ask it.
import { getDb } from './db';
import { hiddenKindSql } from './features';
import { languagesOn, mainLanguage } from './translations';

export const LANGUAGE_SLUG = 'language';

export function liveLanguages(): Set<string> {
  if (!languagesOn()) return new Set();
  const main = mainLanguage();
  const rows = getDb().prepare(`SELECT DISTINCT language AS l FROM stories s WHERE s.status = 'live' AND s.draft = 0${hiddenKindSql('s.')}`).all() as { l: string }[];
  return new Set(rows.map((r) => r.l || main));
}
