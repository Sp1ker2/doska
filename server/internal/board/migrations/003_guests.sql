-- One set of guests at a time, whichever server has sent them. It is a time and
-- not a flag: if that server dies, the board does not stay busy for ever.
ALTER TABLE boards ADD COLUMN guests_until TIMESTAMPTZ;
