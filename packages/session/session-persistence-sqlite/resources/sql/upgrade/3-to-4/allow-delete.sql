-- Version 3 kept stored Sessions immutable: these triggers refused every delete.
-- Version 4 permits permanent Session deletion to release a Session's own history.
-- The remaining update guards stay: an event's payload is still immutable except
-- a recorded cold Segment, and ancestry stays append-only.
DROP TRIGGER IF EXISTS events_no_delete;
DROP TRIGGER IF EXISTS paths_no_delete;
