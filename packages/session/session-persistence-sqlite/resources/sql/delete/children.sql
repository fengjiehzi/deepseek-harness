-- Binds: segment_id. Counts Segments that inherit this one (a fork shares it).
SELECT count(*) AS count FROM segments WHERE parent_id = ?;
