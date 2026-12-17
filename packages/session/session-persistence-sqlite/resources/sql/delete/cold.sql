-- Binds: segment_id. Removes a Segment's cold-archive locator.
DELETE FROM cold_segments WHERE segment_id = ?;
