-- Binds: segment_id. Removes one exclusively owned Segment.
DELETE FROM segments WHERE segment_id = ?;
