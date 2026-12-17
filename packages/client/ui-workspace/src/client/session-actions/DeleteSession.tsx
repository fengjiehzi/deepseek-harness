/** Permanent-delete confirmation dialog for one Session. */
import { useCallback, useState } from 'react'
import type { SessionActivity } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SessionDeleteDialogProps, SessionDeleteDialogRequest } from '../contract/slots.ts'
import { activityLine } from './activity.ts'
import browserCss from '../rows/WorkspaceBrowser.module.css'

/** Host refusal the dialog can render structurally; anything else renders as a message. */
interface DeleteRefusal {
  readonly code: string
  readonly message: string
  /** What the Host reported running, when the refusal was `session/delete-active`. */
  readonly activity?: readonly SessionActivity[]
}

/**
 * Read one structured Host refusal off a rejected delete. Client plugin
 * bundles do not share error-class identity, so the check goes by name and code.
 * @param reason - rejection from the injected delete operation.
 * @returns the structured refusal, or undefined for any other failure.
 */
function deleteRefusal(reason: unknown): DeleteRefusal | undefined {
  if (!(reason instanceof Error) || reason.name !== 'SessionDeleteError') return undefined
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
 * The `shell.overlay` entry: nothing while no deletion is pending, otherwise
 * one dialog per request (keyed by the Session). Confirming removes the
 * Session permanently; cancelling leaves it untouched.
 * @param props - the request hook, its settlement, the delete hop, and the locale seat.
 * @returns the open dialog, or null.
 */
export function SessionDeleteDialog({
  useSessionDeleteRequest, settleSessionDelete, deleteSession, t,
}: SessionDeleteDialogProps) {
  const request = useSessionDeleteRequest(pending => pending)
  if (request === null) return null
  return (
    <DeleteSessionForm
      key={request.sessionId}
      request={request}
      settleSessionDelete={settleSessionDelete}
      deleteSession={deleteSession}
      t={t}
    />
  )
}

/** One request's dialog: in-flight and error state die with it. */
function DeleteSessionForm({ request, settleSessionDelete, deleteSession, t }: {
  request: SessionDeleteDialogRequest
  settleSessionDelete: SessionDeleteDialogProps['settleSessionDelete']
  deleteSession: SessionDeleteDialogProps['deleteSession']
  t: SessionDeleteDialogProps['t']
}) {
  const [deleting, setDeleting] = useState(false)
  const [failure, setFailure] = useState<DeleteRefusal | null>(null)
  const close = useCallback((): void => {
    if (!deleting) settleSessionDelete()
  }, [deleting, settleSessionDelete])
  const confirm = useCallback((): void => {
    if (deleting) return
    setDeleting(true)
    setFailure(null)
    deleteSession(request.sessionId).then(() => {
      setDeleting(false)
      settleSessionDelete()
    }).catch((reason: unknown) => {
      setDeleting(false)
      setFailure(deleteRefusal(reason)
        ?? { code: 'unknown', message: reason instanceof Error ? reason.message : String(reason) })
    })
  }, [deleting, deleteSession, request.sessionId, settleSessionDelete])
  return (
    <Modal
      open
      onClose={close}
      closeLabel={t('close')}
      title={t('deleteSession.title')}
      description={t('deleteSession.desc', { title: request.displayTitle })}
      footer={(
        <>
          <Button variant="outline" disabled={deleting} onClick={close}>{t('cancel')}</Button>
          <Button
            variant="outline"
            className={browserCss.deleteAction}
            disabled={deleting}
            onClick={confirm}
          >
            {t('deleteSession.confirm')}
          </Button>
        </>
      )}
    >
      <div className={browserCss.deleteStatus} role="note">{t('deleteSession.warning')}</div>
      {deleting && <div className={browserCss.deleteStatus} role="status">{t('deleteSession.pending')}</div>}
      {failure !== null && (
        <div className={browserCss.renameError} role="alert">
          <div>
            {failure.code === 'session/delete-active'
              ? t('deleteSession.running')
              : failure.code === 'session/delete-subagent'
                ? t('deleteSession.subagent')
                : `${failure.code}: ${failure.message}`}
          </div>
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
