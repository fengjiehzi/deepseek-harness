/** Move-to-project dialog: choose another registered project for one Session. */
import { useCallback, useState } from 'react'
import type { SessionActivity, WorkspaceId, WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SessionMoveDialogProps, SessionMoveDialogRequest } from '../contract/slots.ts'
import { distinguishingPathSuffixes } from '../path-suffix.ts'
import { activityLine } from './activity.ts'
import browserCss from '../rows/WorkspaceBrowser.module.css'

/** Host refusal the dialog can render structurally; anything else renders as a message. */
interface MoveRefusal {
  readonly code: string
  readonly message: string
  /** What the Host reported running, when the refusal was `workspace/session-active`. */
  readonly activity?: readonly SessionActivity[]
}

/**
 * Read one structured Host refusal off a rejected move. Client plugin bundles
 * do not share error-class identity, so the check goes by name and code.
 * @param reason - rejection from the injected move operation.
 * @returns the structured refusal, or undefined for any other failure.
 */
function moveRefusal(reason: unknown): MoveRefusal | undefined {
  if (!(reason instanceof Error) || reason.name !== 'SessionMoveError') return undefined
  const rpcError = (reason as {
    readonly rpcError?: {
      readonly code?: string
      readonly message?: string
      readonly details?: { readonly activity?: readonly SessionActivity[] }
    }
  }).rpcError
  if (rpcError?.code === undefined) return undefined
  return {
    code: rpcError.code,
    message: rpcError.message ?? '',
    ...rpcError.details?.activity === undefined ? {} : { activity: rpcError.details.activity },
  }
}

/**
 * The `shell.overlay` entry: nothing while no move is pending, otherwise one
 * dialog per request (keyed by the addressed Sessions).
 * @param props - the request hook, the live project list, settlement, the move hop, and the locale seat.
 * @returns the open dialog, or null.
 */
export function SessionMoveDialog({
  useSessionMoveRequest, useWorkspaces, settleSessionMove, moveSession, t,
}: SessionMoveDialogProps) {
  const request = useSessionMoveRequest(pending => pending)
  const workspaces = useWorkspaces(snapshot => snapshot.items)
  if (request === null) return null
  return (
    <MoveSessionForm
      key={request.sessionIds.join('/')}
      request={request}
      workspaces={workspaces}
      settleSessionMove={settleSessionMove}
      moveSession={moveSession}
      t={t}
    />
  )
}

/** One request's dialog: its selection, in-flight state, and failure die with it. */
function MoveSessionForm({ request, workspaces, settleSessionMove, moveSession, t }: {
  request: SessionMoveDialogRequest
  workspaces: readonly WorkspaceView[]
  settleSessionMove: SessionMoveDialogProps['settleSessionMove']
  moveSession: SessionMoveDialogProps['moveSession']
  t: SessionMoveDialogProps['t']
}) {
  const targets = workspaces.filter(workspace => workspace.workspaceId !== request.currentWorkspaceId)
  const [selected, setSelected] = useState<WorkspaceId | null>(targets[0]?.workspaceId ?? null)
  const [moving, setMoving] = useState(false)
  const [failure, setFailure] = useState<MoveRefusal | null>(null)
  // Same-titled projects are told apart by the shortest distinguishing path run.
  const suffixes = distinguishingPathSuffixes(workspaces.map(workspace => ({
    id: workspace.workspaceId, title: workspace.title, path: workspace.path,
  })))
  const close = useCallback((): void => {
    if (!moving) settleSessionMove()
  }, [moving, settleSessionMove])
  const confirm = useCallback((): void => {
    if (moving || selected === null) return
    setMoving(true)
    setFailure(null)
    moveSession(request.sessionIds, selected).then(() => {
      setMoving(false)
      settleSessionMove()
    }).catch((reason: unknown) => {
      setMoving(false)
      setFailure(moveRefusal(reason)
        ?? { code: 'unknown', message: reason instanceof Error ? reason.message : String(reason) })
    })
  }, [moving, moveSession, request.sessionIds, selected, settleSessionMove])
  return (
    <Modal
      open
      onClose={close}
      closeLabel={t('close')}
      title={t('move.title')}
      description={request.sessionIds.length === 1
        ? t('move.desc', { title: request.displayTitle ?? '' })
        : t('move.descMany', { n: request.sessionIds.length })}
      footer={(
        <>
          <Button variant="outline" disabled={moving} onClick={close}>{t('cancel')}</Button>
          <Button variant="primary" disabled={moving || selected === null} onClick={confirm}>
            {t('move.confirm')}
          </Button>
        </>
      )}
    >
      {targets.length === 0
        ? <div className={browserCss.deleteStatus} role="status">{t('move.noTargets')}</div>
        : (
          <ul className={browserCss.moveTargets} aria-label={t('move.target')}>
            {targets.map((workspace) => {
              const suffix = suffixes.get(workspace.workspaceId)
              return (
                <li key={workspace.workspaceId} className={browserCss.moveTarget}>
                  <label>
                    <input
                      type="radio"
                      name="session-move-target"
                      value={workspace.workspaceId}
                      checked={selected === workspace.workspaceId}
                      disabled={moving}
                      onChange={() => { setSelected(workspace.workspaceId); setFailure(null) }}
                    />
                    <span className={browserCss.moveTargetTitle}>{workspace.title}</span>
                    <span className={browserCss.moveTargetPath}>{suffix ?? workspace.path}</span>
                  </label>
                </li>
              )
            })}
          </ul>
        )}
      {moving && <div className={browserCss.deleteStatus} role="status">{t('move.pending')}</div>}
      {failure !== null && (
        <div className={browserCss.renameError} role="alert">
          <div>{failure.code}: {failure.message}</div>
          {failure.activity !== undefined && failure.activity.length > 0 && (
            <ul className={browserCss.archiveActivity} aria-label={t('archive.confirm.activity')}>
              {failure.activity.map((entry, index) => (
                <li key={`${entry.kind}-${String(index)}`}>{activityLine(entry, t)}</li>
              ))}
            </ul>
          )}
        </div>
      )}
    </Modal>
  )
}
