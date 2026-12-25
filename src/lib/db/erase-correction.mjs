// @ts-check
/**
 * Delete one correction so that no copy of its text stays in the database file (issue #191). Call inside a transaction, on
 * a connection from openDatabase() (`secure_delete` on).
 *
 * `secure_delete` overwrites a deleted row and every freed page, but when SQLite rearranges a page as the table grows or
 * shrinks it can leave an old copy of a row in that page's unused middle. So the whole (small) table is emptied, which
 * overwrites its pages, and the other rows are written back unchanged, with their ids.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {number} id
 * @param {number} storyId
 * @returns {boolean} false when there is no such correction
 */
export function eraseCorrection(db, id, storyId) {
  if (!db.prepare('SELECT 1 FROM story_corrections WHERE id = ? AND story_id = ?').get(id, storyId)) return false;
  const rest = db.prepare('SELECT * FROM story_corrections WHERE id <> ? ORDER BY id').all(id);
  db.exec('DELETE FROM story_corrections');
  for (const row of rest) {
    const cols = Object.keys(row);
    db.prepare(`INSERT INTO story_corrections (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run(...Object.values(row));
  }
  return true;
}
