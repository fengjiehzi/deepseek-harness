---
kind: upgrade-guide
description: "SQLite Session 存储升级到 schema 版本 2，之后版本 1 的程序会拒绝打开它。"
---

# SQLite Session 存储升级到 schema 版本 2

[English](guide.md) | 中文

## 变更

`dsh-session-persistence-sqlite` 写入 schema 版本 2，并在首次打开时原地升级版本 1 存储，移除两个拒绝删除行的触发器。此后版本 1 的程序会以 `SESSION_STORAGE_FORMAT` 拒绝该存储；唯一的回退方式是恢复备份。继续使用随产品交付的 JSONL 提供者的部署不受影响。

`SessionPersistence.delete` 现在在该提供者上可用：它在持有该 Session 写租约的一个事务中，移除 Session 的 Trace 行、`<root>/.segments/` 下的路由记录，以及任何其他 Trace 都无法到达的每个 Segment。fork 继承的前缀会保留，因为该 fork 仍在读取它。存在打开的句柄或其他进程持有租约时，删除以 `SESSION_ALREADY_OWNED` 被拒绝；Session 不存在时直接完成。JSONL 提供者保持原有删除行为。

## 迁移

1. 首次用新版本启动前，备份整个 `<root>/.segments/` 目录，包括 `sessions.sqlite` 以及任何 `-wal`、`-shm` 文件。升级是单向的。
2. 用一个新版本进程启动并打开一个已存 Session，确认它出现在列表中、可以读取且历史完整。
3. 在同一时间窗口内升级所有写入这些 Session 的进程。同一存储上混用不同版本不受支持，版本 1 的进程会以 `SESSION_STORAGE_FORMAT` 失败。
4. 再重启一次并重新打开 Session，确认升级后的存储在重启之间保持可用。
5. 需要回退时，停止所有进程并恢复备份。不要让版本 1 的程序指向升级后的文件。
6. 删除一个测试 Session，确认它从 Session 列表消失且路由记录被移除。若共享历史也必须消失，先删除 fork 再删除其来源会话。
