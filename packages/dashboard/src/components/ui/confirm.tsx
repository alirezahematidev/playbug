import type { ReactNode } from 'react'
import { Button } from '../ui'
import { Dialog } from './dialog'

/**
 * Asking before something irreversible, in this product's own window rather than
 * the browser's.
 *
 * `confirm()` was doing this job, and it is the one dialog nobody reads: it lands
 * in the corner of the screen in the OS's font, says "a page at playbug says", and
 * offers OK and Cancel whatever is about to happen. Deleting a Jira issue and
 * deleting a session are different weights of decision and both looked identical.
 *
 * The destructive action is named — "Delete WEB-1234", not "OK" — because the
 * button label is the last thing read before the click that cannot be taken back.
 */
export function Confirm({
  open,
  onOpenChange,
  title,
  body,
  action,
  onConfirm,
  pending,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  body: ReactNode
  /** The button's words. Name the thing being destroyed. */
  action: string
  onConfirm: () => void
  pending?: boolean
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      footer={
        <>
          <Button onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button variant="danger" loading={pending} onClick={onConfirm}>
            {action}
          </Button>
        </>
      }
    >
      <p className="text-sm leading-relaxed">{body}</p>
    </Dialog>
  )
}
