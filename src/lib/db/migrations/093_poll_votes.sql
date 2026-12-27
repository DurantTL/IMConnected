-- Issue #283: reader poll totals only. One number per part, question and choice. No person, address, cookie or time is
-- kept. `poll` is a fingerprint of the question and its choices, so votes for an earlier wording are never shown with a
-- new one. A release before this one ignores the table. (091 and 092 belong to other work.)
CREATE TABLE poll_votes (
  part_key TEXT NOT NULL,
  poll TEXT NOT NULL,
  choice INTEGER NOT NULL CHECK (choice >= 0),
  votes INTEGER NOT NULL CHECK (votes >= 0),
  PRIMARY KEY (part_key, poll, choice)
) WITHOUT ROWID;
-- How many times a poll's votes were set back to zero. A browser that voted remembers the number it voted under, so after a
-- reset it is asked again. Nothing about who voted.
CREATE TABLE poll_resets (
  part_key TEXT PRIMARY KEY,
  resets INTEGER NOT NULL CHECK (resets >= 0)
) WITHOUT ROWID;
