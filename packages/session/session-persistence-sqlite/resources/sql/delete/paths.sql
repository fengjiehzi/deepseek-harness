-- Binds: segment_id. Removes ancestry paths owned by a Segment (v4 allows deletes).
DELETE FROM segment_paths WHERE segment_id = ?;
