-- Binds: segment_id. Reads the parent Segment id (NULL for a root).
SELECT parent_id FROM segments WHERE segment_id = ?;
