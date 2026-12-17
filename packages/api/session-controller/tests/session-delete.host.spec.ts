import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { createLiveSession, mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import * as JsonlSessionPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import { SESSION_FORMAT_VERSION, SessionId, SessionLogOffset } from '@deepseek-ai/dsh-session'
import type { SessionEvent, SessionHeader } from '@deepseek-ai/dsh-session'
import type { SessionActivity } from '@deepseek-ai/dsh-workspace/types'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import type TypertGatewayService from '@deepseek-ai/dsh-api-gateway'
import { createSessionTestController, testSessionPersistence } from './test-remote.ts'

const defaults = {
  defaultModelSelection: () => ({ provider: 'fixture', model: 'fixture-model' }),
  cwd: '/tmp',
  deleteUndoWindowMs: 0,
}

function header(id: string, origin?: 'subagent'): SessionHeader {
  return {
    version: SESSION_FORMAT_VERSION,
    id: SessionId(id),
    createdAt: 1,
    cwd: '/workspace',
    isSeeded: false,
    ...origin === undefined ? {} : { origin },
  }
}

async function setup(sessionHeaders: readonly SessionHeader[], options: {
  readonly activity?: readonly SessionActivity[]
  readonly deleteUndoWindowMs?: number
} = {}) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await mountAgentLoopTestDependencies(ctx)
  await mountAgentLoopTestHarness(ctx)
  const gateway: Partial<TypertGatewayService> = { getPendingRemoteEvents: () => [] }
  ctx.provide('typertGateway', gateway as TypertGatewayService)
  const deleted: string[] = []
  const forgetSession = vi.fn(async () => {})
  ctx.provide('workspaceRegistry', {
    get: () => undefined,
    list: () => [],
    archivedSessionIds: [],
    pinnedSessionIds: [],
    projectOf: () => undefined,
    forgetSession,
  } as never)
  ctx.provide('sessionPersistence', {
    ...testSessionPersistence(ctx, {
      list: () => Promise.resolve([...sessionHeaders]),
      inspect: async (sessionId: SessionId) => {
        const header = sessionHeaders.find(candidate => candidate.id === sessionId)
        if (header === undefined) return undefined
        return { meta: header, inheritedEventCount: SessionLogOffset(0), events: [] as SessionEvent[] }
      },
      delete: async (sessionId: SessionId) => { deleted.push(sessionId) },
    }),
    create: async (meta: SessionHeader) => ({
      sessionId: meta.id,
      header: meta,
      inheritedEventCount: SessionLogOffset(0),
      access: 'write',
      read: async () => ({ eventState: 'detached', events: [] }),
      append: async () => {},
      flush: async () => {},
      close: async () => {},
      [Symbol.asyncDispose]: async () => {},
    }),
  } as never)
  if (options.activity !== undefined) {
    const activity = options.activity
    ctx.on('workspace/session-activity', () => Promise.resolve([...activity]))
  }
  const controller = await createSessionTestController(ctx, {
    ...defaults,
    ...options.deleteUndoWindowMs === undefined ? {} : { deleteUndoWindowMs: options.deleteUndoWindowMs },
  })
  const removed: string[] = []
  ctx.on('api-session/removed', (sessionId) => { removed.push(sessionId) })
  return { ctx, controller, deleted, forgetSession, removed }
}

describe('SessionController.delete', () => {
  it('removes a cold Session, its workspace references, and emits removal', async () => {
    const target = header('cold-delete')
    const { controller, deleted, forgetSession, removed } = await setup([target])

    await expect(controller.delete({ sessionId: target.id })).resolves.toEqual({ deleted: true })
    expect(forgetSession).toHaveBeenCalledWith(target.id)
    expect(deleted).toEqual([target.id])
    expect(removed).toEqual([target.id])
  })

  it('reports absence without touching storage', async () => {
    const { controller, deleted, forgetSession } = await setup([])
    await expect(controller.delete({ sessionId: SessionId('missing') })).resolves.toEqual({ deleted: false })
    expect(forgetSession).not.toHaveBeenCalled()
    expect(deleted).toEqual([])
  })

  it('refuses a Session with running work and writes nothing', async () => {
    const target = header('busy-delete')
    const { controller, deleted, forgetSession } = await setup([target], {
      activity: [{ kind: 'turn' }],
    })

    await expect(controller.delete({ sessionId: target.id })).rejects.toMatchObject({
      code: 'session/delete-active',
      details: { sessionId: target.id, activity: [{ kind: 'turn' }] },
    })
    expect(forgetSession).not.toHaveBeenCalled()
    expect(deleted).toEqual([])
  })

  it('refuses a subagent conversation', async () => {
    const target = header('child-delete', 'subagent')
    const { controller, deleted } = await setup([target])

    await expect(controller.delete({ sessionId: target.id })).rejects.toMatchObject({
      code: 'session/delete-subagent',
      details: { sessionId: target.id },
    })
    expect(deleted).toEqual([])
  })

  it('still removes the live Session descriptor and log when an Agent exists', async () => {
    const target = header('live-delete')
    const { ctx, controller, deleted, removed } = await setup([target])
    // A live Session without a retained handle represents an Agent this
    // controller did not create; deletion must refuse rather than orphan it.
    await createLiveSession(ctx, { id: target.id, ...(target.cwd === undefined ? {} : { meta: { cwd: target.cwd } }) })
    await expect(controller.delete({ sessionId: target.id }))
      .rejects.toMatchObject({ code: 'gateway/internal' })
    expect(deleted).toEqual([])
    expect(removed).toEqual([])
  })

  it('disposes a real live Agent and deletes its stored log', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-session-delete-'))
    const ctx = new Context()
    onTestFinished(async () => {
      await ctx.fiber.dispose()
      await rm(root, { recursive: true, force: true })
    })
    await mountAgentLoopTestDependencies(ctx)
    await mountAgentLoopTestHarness(ctx)
    const gateway: Partial<TypertGatewayService> = { getPendingRemoteEvents: () => [] }
    ctx.provide('typertGateway', gateway as TypertGatewayService)
    await ctx.plugin(JsonlSessionPersistence, { root: join(root, 'sessions'), compression: 'none' })
    const forgetSession = vi.fn(async () => {})
    ctx.provide('workspaceRegistry', {
      get: () => undefined,
      list: () => [],
      archivedSessionIds: [],
      pinnedSessionIds: [],
      projectOf: () => undefined,
      forgetSession,
    } as never)
    const controller = await createSessionTestController(ctx, defaults)
    const created = await controller.create({ cwd: join(root, 'project') })
    expect(ctx.sessions.get(created.sessionId)).toBeDefined()
    expect(ctx.agents.get(created.sessionId)).toBeDefined()

    await expect(controller.delete({ sessionId: created.sessionId })).resolves.toEqual({ deleted: true })
    expect(ctx.sessions.get(created.sessionId)).toBeUndefined()
    expect(ctx.agents.get(created.sessionId)).toBeUndefined()
    expect(forgetSession).toHaveBeenCalledWith(created.sessionId)
    expect(await ctx.sessionPersistence.stat(created.sessionId)).toBeUndefined()
  })

  it('hides a deleted Session at once and keeps it restorable inside the undo window', async () => {
    vi.useFakeTimers()
    onTestFinished(() => { vi.useRealTimers() })
    const target = header('undo-delete')
    const { controller, deleted, forgetSession, removed } = await setup([target], { deleteUndoWindowMs: 1_000 })

    await expect(controller.delete({ sessionId: target.id })).resolves.toEqual({ deleted: true })
    expect(removed).toEqual([target.id])
    expect(forgetSession).not.toHaveBeenCalled()
    expect(deleted).toEqual([])
    const signal = new AbortController().signal
    await expect(controller.list({}, signal)).resolves.toMatchObject({ items: [] })

    expect(controller.restore({ sessionId: target.id })).toEqual({ restored: true })
    await vi.advanceTimersByTimeAsync(2_000)
    expect(deleted).toEqual([])
    expect(forgetSession).not.toHaveBeenCalled()
    await expect(controller.list({}, signal)).resolves.toMatchObject({ items: [{ sessionId: target.id }] })
  })

  it('removes the stored log when the undo window closes', async () => {
    vi.useFakeTimers()
    onTestFinished(() => { vi.useRealTimers() })
    const target = header('window-delete')
    const { controller, deleted, forgetSession } = await setup([target], { deleteUndoWindowMs: 1_000 })

    await controller.delete({ sessionId: target.id })
    await vi.advanceTimersByTimeAsync(1_000)

    expect(forgetSession).toHaveBeenCalledWith(target.id)
    expect(deleted).toEqual([target.id])
    expect(controller.restore({ sessionId: target.id })).toEqual({ restored: false })
  })
})
