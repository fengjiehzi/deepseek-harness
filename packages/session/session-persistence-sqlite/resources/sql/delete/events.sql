-- Binds: segment_id. Removes a Segment's event rows (v4 allows deletes).
DELETE FROM events WHERE segment_id = ?;
