-- Lets whoever made the board change its key. Boards made before have no owner.
ALTER TABLE boards ADD COLUMN owner_hash BYTEA;
