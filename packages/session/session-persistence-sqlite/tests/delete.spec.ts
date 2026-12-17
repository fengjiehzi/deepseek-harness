/** Permanent deletion over Segment persistence: sessions, exclusive segments, forks, and the v4 delete migration. @module */
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, onTestFinished } from 'vitest'
import { z } from 'zod'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { SESSION_FORMAT_VERSION, SessionId, SessionSeq } from '@deepseek-ai/dsh-session'
import type { SessionEvent, SessionHeader } from '@deepseek-ai/dsh-session'
import { SessionAlreadyOwnedError, SessionPersistenceNotFoundError } from '@deepseek-ai/dsh-session-persistence'
import { SCHEMA_VERSION } from '../src/schema.ts'
import { meta, oneTurnLog } from '../../session-persistence/tests/contract.ts'
import { persistenceFixture } from './fixtures/persistence.ts'
import { forkSession, sqliteLogs } from './fixtures/store.ts'

const header = (id: string): SessionHeader => ({ version: SESSION_FORMAT_VERSION, id: SessionId(id), createdAt: 0, isSeeded: false })
const event = (seq: number, text = `event ${seq}`): SessionEvent<'user/message'> => ({ type: 'user/message', surfaceOp: 'append',
  seq: SessionSeq(seq), time: 0, data: createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }) })

/** Count durable rows directly, observing the database independently of the provider. */
function rowCount(db: DatabaseSync, table: 'sessions' | 'segments' | 'events'): number {
  return z.object({ count: z.number() }).parse(db.prepare(`SELECT count(*) AS count FROM ${table}`).get()).count
}

it('removes the session, its exclusive segments, and the routing record, and is idempotent', async () => {
  const fixture = await persistenceFixture()
  const { persistence } = await fixture.mount('sqlite')
  const target = meta('delete-me', '/work-delete')
  const writer = await persistence.create(target)
  await writer.append(oneTurnLog())
  await writer.close()
  expect((await persistence.list()).map(row => row.header.id)).toEqual(['delete-me'])
  expect((await readdir(join(fixture.root, '.segments'))).filter(name => name.endsWith('.json'))).toHaveLength(1)

  await persistence.delete(target.id)

  expect(await persistence.list()).toEqual([])
  expect(await persistence.stat(target.id)).toBeUndefined()
  await expect(persistence.open(target.id, 'read')).rejects.toBeInstanceOf(SessionPersistenceNotFoundError)
  expect((await readdir(join(fixture.root, '.segments'))).filter(name => name.endsWith('.json'))).toEqual([])
  const db = new DatabaseSync(join(fixture.root, '.segments', 'sessions.sqlite'))
  try {
    expect([rowCount(db, 'sessions'), rowCount(db, 'segments'), rowCount(db, 'events')]).toEqual([0, 0, 0])
  } finally {
    db.close()
  }

  // An absent id is a successful no-op so a retried deletion converges.
  await expect(persistence.delete(target.id)).resolves.toBeUndefined()
})

it('refuses while an open handle still owns the Session and succeeds after close', async () => {
  const fixture = await persistenceFixture()
  const { persistence } = await fixture.mount('sqlite')
  const target = meta('delete-owned', '/work-delete')
  const writer = await persistence.create(target)
  await writer.append(oneTurnLog())

  await expect(persistence.delete(target.id)).rejects.toBeInstanceOf(SessionAlreadyOwnedError)
  expect((await persistence.list()).map(row => row.header.id)).toEqual(['delete-owned'])

  await writer.close()
  await expect(persistence.delete(target.id)).resolves.toBeUndefined()
  expect(await persistence.list()).toEqual([])
})

it('keeps the inherited prefix a fork still reads after deleting the source', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-sqlite-delete-fork-')), path = join(root, 'sessions.sqlite')
  const logs = sqliteLogs(path, root)
  onTestFinished(async () => { try { await logs.close() } finally { await rm(root, { recursive: true, force: true }) } })
  const sourceId = SessionId('fork-source'), childId = SessionId('fork-child')
  const source = await logs.create(header('fork-source'))
  const prefix = [event(0), event(1), event(2)]
  await source.append(prefix)
  await source.close()
  await forkSession(logs, sourceId, childId, prefix)

  await logs.delete(sourceId)

  const db = new DatabaseSync(path)
  try {
    // The source Session row is gone; its inherited Segment stays because the fork's Segment parents it.
    expect(rowCount(db, 'sessions')).toBe(1)
    expect(rowCount(db, 'segments')).toBe(2)
  } finally {
    db.close()
  }
  const child = await logs.open(childId, 'read')
  try {
    expect((await child.read()).events.slice(0, prefix.length)).toEqual(prefix)
  } finally {
    await child.close()
  }
  expect(await logs.stat(sourceId)).toBeUndefined()
})

it('joins a handle whose close a Session disposal already started', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-sqlite-delete-closing-')), path = join(root, 'sessions.sqlite')
  const logs = sqliteLogs(path, root)
  onTestFinished(async () => { try { await logs.close() } finally { await rm(root, { recursive: true, force: true }) } })
  const target = header('closing-delete')
  const writer = await logs.create(target)
  await writer.append([event(0)])
  const closing = writer.close()
  await expect(logs.delete(target.id)).resolves.toBeUndefined()
  await closing
  expect(await logs.stat(target.id)).toBeUndefined()
})

it('upgrades a version 3 database to v4 and deletes afterwards', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-sqlite-delete-upgrade-')), path = join(root, 'sessions.sqlite')
  const logs = sqliteLogs(path, root)
  onTestFinished(async () => { try { await logs.close() } finally { await rm(root, { recursive: true, force: true }) } })
  const target = header('upgrade-delete')
  const writer = await logs.create(target)
  await writer.append([event(0)])
  await writer.close()
  await logs.close()

  // Simulate a database written by the append-only alpha.3 build by restoring the v3 delete guards
  // and stamping version 3, then let this build migrate it to v4.
  const legacy = new DatabaseSync(path)
  try {
    legacy.exec(`CREATE TRIGGER events_no_delete BEFORE DELETE ON events
        BEGIN SELECT RAISE(ABORT, 'events are append-only'); END;
      CREATE TRIGGER paths_no_delete BEFORE DELETE ON segment_paths
        BEGIN SELECT RAISE(ABORT, 'segment ancestry is immutable'); END;
      PRAGMA user_version = 3;`)
    expect(legacy.prepare('PRAGMA user_version').get()).toMatchObject({ user_version: 3 })
  } finally {
    legacy.close()
  }

  const reopened = sqliteLogs(path, root)
  onTestFinished(async () => { await reopened.close() })
  await reopened.start()
  const upgraded = new DatabaseSync(path)
  try {
    expect(upgraded.prepare('PRAGMA user_version').get()).toMatchObject({ user_version: SCHEMA_VERSION })
    expect(upgraded.prepare("SELECT name FROM sqlite_schema WHERE type = 'trigger' AND name IN ('events_no_delete', 'paths_no_delete')").all()).toEqual([])
  } finally {
    upgraded.close()
  }
  await reopened.delete(target.id)
  expect(await reopened.stat(target.id)).toBeUndefined()
})
