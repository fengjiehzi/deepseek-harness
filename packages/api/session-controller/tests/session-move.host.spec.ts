/**
 * Session Controller move-to-project delegation: the working directory commits
 * to the target project before the account move, a refusal restores the
 * previous directory, and every registry refusal maps to its stable code.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { createLiveSession, MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import SessionStore from '@deepseek-ai/dsh-session-store'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import type { Agent, AgentHandle, CreateAgentOptions } from '@deepseek-ai/dsh-agent'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import {
  WorkspaceActiveSessionError,
  WorkspaceMissingTargetDirectoryError,
  WorkspaceUnknownSessionError,
} from '@deepseek-ai/dsh-workspace'
import { createSessionTestRemote } from './test-remote.ts'

const sid = (id: string): SessionId => id as SessionId
const SOURCE = 'workspace-source'
const TARGET = 'workspace-target'
const ORIGINAL = '/proj/original'
const TARGET_PATH = '/proj/target'

const contexts = new Set<Context>()

afterEach(async () => {
  await Promise.all([...contexts].map(ctx => ctx.fiber.dispose()))
  contexts.clear()
})

interface WorkspaceStub {
  readonly id: string
  readonly path: string
  readonly title: string
  status: () => Promise<'ok' | 'missing-dir'>
}

interface Harness {
  readonly ctx: Context
  readonly session: Session
  readonly directories: Map<SessionId, string>
  readonly set: ReturnType<typeof vi.fn>
  readonly moveSession: ReturnType<typeof vi.fn>
  readonly target: WorkspaceStub
  readonly remote: ReturnType<typeof createSessionTestRemote>
}

interface HarnessOptions {
  readonly status?: 'ok' | 'missing-dir'
  readonly workingDirectory?: boolean
  readonly moveError?: Error
}

async function harness(options: HarnessOptions = {}): Promise<Harness> {
  const ctx = new Context()
  contexts.add(ctx)
  await ctx.plugin(SessionStore)
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(AgentRegistry)
  ctx.agents.setFactory({
    createAgent: async (ownerCtx: Context, createOptions: CreateAgentOptions): Promise<AgentHandle> => {
      const session = await createLiveSession(ownerCtx, {
        id: createOptions.sessionId,
        ...createOptions.seed === undefined ? {} : { seed: [...createOptions.seed] },
        ...createOptions.meta === undefined ? {} : { meta: createOptions.meta },
      })
      const agent = { id: session.id, session, status: 'idle', ctx: ownerCtx } as Agent
      await ownerCtx.agents.register(agent)
      return { agent, dispose: () => Promise.resolve() }
    },
    resume: () => Promise.reject(new Error('resume must not run: the source is attached')),
    createFromData: () => Promise.reject(new Error('createFromData must not run')),
  })
  const session = await createLiveSession(ctx, { id: sid('session-move'), meta: { cwd: ORIGINAL } })
  await ctx.agents.register({ id: session.id, session, status: 'idle', ctx } as Agent)

  const target: WorkspaceStub = {
    id: TARGET,
    path: TARGET_PATH,
    title: 'Target',
    status: async () => options.status ?? 'ok',
  }
  const moveSession = vi.fn(async (_sessionId: SessionId, workspaceId: string) => {
    if (options.moveError !== undefined) throw options.moveError
    return { targetWorkspaceId: workspaceId as never, sourceWorkspaceId: SOURCE as never, moved: true }
  })
  ctx.provide('workspaceRegistry', {
    get: (workspaceId: string) => workspaceId === TARGET ? target : undefined,
    list: () => [target],
    archivedSessionIds: [],
    projectOf: () => undefined,
    moveSession,
  } as never)

  const directories = new Map<SessionId, string>([[session.id, ORIGINAL]])
  const set = vi.fn(async (agent: Agent, path: string) => {
    directories.set(agent.session.id, path)
    return path
  })
  if (options.workingDirectory !== false) {
    ctx.provide('workingDirectory', {
      get: (active: Session) => directories.get(active.id) ?? active.header.cwd,
      set,
    } as never)
  }

  const remote = createSessionTestRemote(ctx, {
    defaultModelSelection: () => ({ provider: 'p', model: 'm' }),
    cwd: '/tmp',
  })
  return { ctx, session, directories, set, moveSession, target, remote }
}

describe('sessions.moveToWorkspace', () => {
  it('commits the target directory, then the account move', async () => {
    const h = await harness()
    const response = await (await h.remote).moveToWorkspace({ sessionId: h.session.id, workspaceId: TARGET as never })
    expect(response.ok).toBe(true)
    if (!response.ok) return
    expect(response.value).toEqual({ workspaceId: TARGET, moved: true })
    expect(h.set).toHaveBeenCalledTimes(1)
    expect(h.set.mock.calls[0]?.[1]).toBe(TARGET_PATH)
    expect(h.moveSession).toHaveBeenCalledWith(h.session.id, TARGET)
    // The directory write precedes the account write.
    expect(h.set.mock.invocationCallOrder[0]!).toBeLessThan(h.moveSession.mock.invocationCallOrder[0]!)
  })

  it('keeps the recorded header cwd unchanged', async () => {
    const h = await harness()
    await (await h.remote).moveToWorkspace({ sessionId: h.session.id, workspaceId: TARGET as never })
    expect(h.session.header.cwd).toBe(ORIGINAL)
    expect(h.directories.get(h.session.id)).toBe(TARGET_PATH)
  })

  it('maps an unknown target workspace without touching the directory', async () => {
    const h = await harness()
    const response = await (await h.remote).moveToWorkspace({ sessionId: h.session.id, workspaceId: 'missing' as never })
    expect(response.ok).toBe(false)
    if (!response.ok) expect(response.error.code).toBe('workspace/not-found')
    expect(h.set).not.toHaveBeenCalled()
    expect(h.moveSession).not.toHaveBeenCalled()
  })

  it('maps an unavailable target directory', async () => {
    const h = await harness({ status: 'missing-dir' })
    const response = await (await h.remote).moveToWorkspace({ sessionId: h.session.id, workspaceId: TARGET as never })
    expect(response.ok).toBe(false)
    if (!response.ok) expect(response.error).toMatchObject({
      code: 'workspace/missing-directory',
      details: { workspaceId: TARGET, path: TARGET_PATH },
    })
    expect(h.set).not.toHaveBeenCalled()
  })

  it('answers internal without a working-directory service', async () => {
    const h = await harness({ workingDirectory: false })
    const response = await (await h.remote).moveToWorkspace({ sessionId: h.session.id, workspaceId: TARGET as never })
    expect(response.ok).toBe(false)
    if (!response.ok) expect(response.error.message).toMatch(/working-directory service/)
    expect(h.moveSession).not.toHaveBeenCalled()
  })

  it('maps running work and restores the previous directory', async () => {
    const h = await harness()
    const active = new WorkspaceActiveSessionError(h.session.id, [{ kind: 'turn' }], 'move')
    h.moveSession.mockRejectedValueOnce(active)
    const response = await (await h.remote).moveToWorkspace({ sessionId: h.session.id, workspaceId: TARGET as never })
    expect(response.ok).toBe(false)
    if (!response.ok) expect(response.error).toMatchObject({
      code: 'workspace/session-active',
      details: { sessionId: h.session.id, activity: [{ kind: 'turn' }] },
    })
    expect(h.set).toHaveBeenCalledTimes(2)
    expect(h.set.mock.calls[0]?.[1]).toBe(TARGET_PATH)
    expect(h.set.mock.calls[1]?.[1]).toBe(ORIGINAL)
    expect(h.directories.get(h.session.id)).toBe(ORIGINAL)
  })

  it('maps an unknown session refusal', async () => {
    const h = await harness()
    h.moveSession.mockRejectedValueOnce(new WorkspaceUnknownSessionError(h.session.id, 'move'))
    const response = await (await h.remote).moveToWorkspace({ sessionId: h.session.id, workspaceId: TARGET as never })
    expect(response.ok).toBe(false)
    if (!response.ok) expect(response.error.code).toBe('session/not-found')
  })

  it('maps a registry-side missing directory', async () => {
    const h = await harness()
    h.moveSession.mockRejectedValueOnce(new WorkspaceMissingTargetDirectoryError(TARGET as never, TARGET_PATH))
    const response = await (await h.remote).moveToWorkspace({ sessionId: h.session.id, workspaceId: TARGET as never })
    expect(response.ok).toBe(false)
    if (!response.ok) expect(response.error).toMatchObject({
      code: 'workspace/missing-directory',
      details: { workspaceId: TARGET, path: TARGET_PATH },
    })
  })

  it('passes the moved:false no-op through', async () => {
    const h = await harness()
    h.moveSession.mockResolvedValueOnce({ targetWorkspaceId: TARGET as never, moved: false })
    const response = await (await h.remote).moveToWorkspace({ sessionId: h.session.id, workspaceId: TARGET as never })
    expect(response.ok).toBe(true)
    if (response.ok) expect(response.value.moved).toBe(false)
  })
})
