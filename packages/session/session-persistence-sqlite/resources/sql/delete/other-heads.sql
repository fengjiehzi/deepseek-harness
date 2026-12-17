-- Binds: segment_id, session_id. Counts other Sessions whose head is this Segment.
SELECT count(*) AS count FROM sessions WHERE head_segment_id = ? AND session_id <> ?;
