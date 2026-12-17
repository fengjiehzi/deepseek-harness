---
kind: upgrade-guide
description: "SQLite Session stores upgrade to schema version 2, after which a version 1 binary refuses them."
---

# SQLite Session stores upgrade to schema version 2

English | [中文](guide.zh.md)

## Change

`dsh-session-persistence-sqlite` writes schema version 2 and upgrades a version 1 store in place on its first open, dropping the two triggers that refused row deletion. A version 1 binary then refuses that store with `SESSION_STORAGE_FORMAT`; the only way back is restoring a backup. Deployments that keep the shipped JSONL provider are unaffected.

`SessionPersistence.delete` now works on this provider: it removes the Session's Trace row, its routing record under `<root>/.segments/`, and every Segment no other Trace can reach, in one transaction with the Session's write lease held. A prefix a fork inherited stays, because that fork still reads it. An open handle or another process's lease refuses the deletion with `SESSION_ALREADY_OWNED`; an absent Session resolves without work. The JSONL provider keeps its existing deletion behavior.

## Migration

1. Back up the whole `<root>/.segments/` directory, including `sessions.sqlite` and any `-wal` and `-shm` files, before the first start on the new version. The upgrade is one-way.
2. Start one process on the new release and open a stored Session. Confirm the Session lists, reads, and preserves its history.
3. Upgrade every process that writes these Sessions in the same window. Mixed versions on one store are unsupported, and a version 1 process fails with `SESSION_STORAGE_FORMAT`.
4. Restart once more and reopen a Session to confirm the upgraded store stays usable across restarts.
5. To roll back, stop every process and restore the backup. Do not point a version 1 binary at the upgraded file.
6. Delete a test Session and confirm it leaves the Session list and its routing record disappears. Delete any fork before its source when the shared history must also disappear.
