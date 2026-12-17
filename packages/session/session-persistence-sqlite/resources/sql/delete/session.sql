-- Binds: session_id. Removes the Session row.
DELETE FROM sessions WHERE session_id = ?;
