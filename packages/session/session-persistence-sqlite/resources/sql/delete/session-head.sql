-- Binds: session_id. Reads the head Segment of one stored Session.
SELECT head_segment_id FROM sessions WHERE session_id = ?;
