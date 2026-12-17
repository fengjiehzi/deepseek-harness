/**
 * The bounded undo window between a delete request and the irreversible removal
 * of a Session's stored log.
 *
 * A delete hides the Session at once and arms one purge; a restore clears the
 * armed purge while the identity is still pending. Every purge either runs from
 * its timer or from {@link PendingSessionDeletes.flush}, never twice, and a
 * window of zero removes the log before the delete resolves.
 */

import type { SessionId } from '@deepseek-ai/dsh-session'

/** Timer handle of one armed purge. */
type PurgeTimer = ReturnType<typeof setTimeout>

/**
 * Tracks Sessions whose delete request has been accepted but whose log is still
 * stored, so the caller can offer a restore.
 */
export class PendingSessionDeletes {
  private readonly armed = new Map<SessionId, PurgeTimer>()

  /**
   * @param windowMs - positive undo window in milliseconds; zero removes immediately.
   * @param purge - irreversible removal of one stored log and its derived state.
   * @param onFailure - reports a purge that failed outside any caller's await.
   */
  constructor(
    private readonly windowMs: number,
    private readonly purge: (sessionId: SessionId) => Promise<void>,
    private readonly onFailure: (sessionId: SessionId, error: unknown) => void,
  ) {}

  /**
   * Whether a delete request for this Session is still restorable.
   * @param sessionId - Session to test.
   * @returns whether the identity is inside its undo window.
   */
  has(sessionId: SessionId): boolean {
    return this.armed.has(sessionId)
  }

  /**
   * Accept one delete: remove the log now, or arm its removal for the end of
   * the undo window. A repeated request for the same Session keeps the purge
   * already armed.
   * @param sessionId - Session whose log should be removed.
   */
  async delete(sessionId: SessionId): Promise<void> {
    if (this.armed.has(sessionId)) return
    if (this.windowMs <= 0) {
      await this.purge(sessionId)
      return
    }
    const timer = setTimeout(() => {
      this.armed.delete(sessionId)
      void this.purge(sessionId).catch((error: unknown) => { this.onFailure(sessionId, error) })
    }, this.windowMs)
    timer.unref()
    this.armed.set(sessionId, timer)
  }

  /**
   * Cancel one armed purge.
   * @param sessionId - Session whose delete request should be withdrawn.
   * @returns whether a purge was armed and is now cancelled.
   */
  restore(sessionId: SessionId): boolean {
    const timer = this.armed.get(sessionId)
    if (timer === undefined) return false
    clearTimeout(timer)
    this.armed.delete(sessionId)
    return true
  }

  /**
   * Run every armed purge now, for shutdown; a failure is reported and the
   * remaining purges still run.
   */
  async flush(): Promise<void> {
    const pending = [...this.armed]
    this.armed.clear()
    for (const [sessionId, timer] of pending) {
      clearTimeout(timer)
      try {
        await this.purge(sessionId)
      } catch (error: unknown) {
        this.onFailure(sessionId, error)
      }
    }
  }
}
