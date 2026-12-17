import { describe, expect, it, vi, afterEach } from 'vitest'
import { SessionId } from '@deepseek-ai/dsh-session'
import { PendingSessionDeletes } from '../src/pending-deletes.ts'

const target = SessionId('session-undo')

afterEach(() => {
  vi.useRealTimers()
})

describe('PendingSessionDeletes', () => {
  it('removes the log before resolving when the window is zero', async () => {
    const purge = vi.fn(async () => {})
    const buffer = new PendingSessionDeletes(0, purge, vi.fn())

    await buffer.delete(target)

    expect(purge).toHaveBeenCalledWith(target)
    expect(buffer.has(target)).toBe(false)
  })

  it('arms one purge per Session and keeps the first request', async () => {
    vi.useFakeTimers()
    const purge = vi.fn(async () => {})
    const buffer = new PendingSessionDeletes(1_000, purge, vi.fn())

    await buffer.delete(target)
    await buffer.delete(target)

    expect(buffer.has(target)).toBe(true)
    expect(purge).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(purge).toHaveBeenCalledTimes(1)
    expect(buffer.has(target)).toBe(false)
  })

  it('restores an armed purge and reports a missing one', async () => {
    vi.useFakeTimers()
    const purge = vi.fn(async () => {})
    const buffer = new PendingSessionDeletes(1_000, purge, vi.fn())

    expect(buffer.restore(target)).toBe(false)
    await buffer.delete(target)
    expect(buffer.restore(target)).toBe(true)

    await vi.advanceTimersByTimeAsync(2_000)
    expect(purge).not.toHaveBeenCalled()
  })

  it('flushes every armed purge and keeps going after a failure', async () => {
    vi.useFakeTimers()
    const other = SessionId('session-other')
    const failure = new Error('storage unavailable')
    const purge = vi.fn(async (sessionId: SessionId) => {
      if (sessionId === target) throw failure
    })
    const onFailure = vi.fn()
    const buffer = new PendingSessionDeletes(1_000, purge, onFailure)

    await buffer.delete(target)
    await buffer.delete(other)
    await buffer.flush()

    expect(purge.mock.calls).toEqual([[target], [other]])
    expect(onFailure).toHaveBeenCalledWith(target, failure)
    expect(buffer.has(other)).toBe(false)

    await vi.advanceTimersByTimeAsync(2_000)
    expect(purge).toHaveBeenCalledTimes(2)
  })

  it('reports a purge failure that no caller awaits', async () => {
    vi.useFakeTimers()
    const failure = new Error('storage unavailable')
    const purge = vi.fn(async () => { throw failure })
    const onFailure = vi.fn()
    const buffer = new PendingSessionDeletes(1_000, purge, onFailure)

    await buffer.delete(target)
    await vi.advanceTimersByTimeAsync(1_000)

    expect(onFailure).toHaveBeenCalledWith(target, failure)
  })
})
