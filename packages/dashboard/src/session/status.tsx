import { type CapsuleDetail, type Severity, type Status, severityLabels, statusLabels } from '@playbug/core'
import { Ban, Check, ChevronDown, CircleHelp, Play, RotateCcw, ShieldCheck, Undo2, UserRound } from 'lucide-react'
import { type ReactNode, useState } from 'react'
import { Problem } from '../components/notice'
import { useSession } from '../components/session'
import { Badge, Button, cn, DropdownMenu, Field, Textarea } from '../components/ui'
import { Dialog } from '../components/ui/dialog'
import { type CapsulePatch, type usePatchCapsule, useUsers } from '../lib/api'

type Patch = ReturnType<typeof usePatchCapsule>

const moves: Record<Status, { label: string; icon: ReactNode }> = {
  open: { label: 'Back to open', icon: <Undo2 className="size-3.5" /> },
  triaged: { label: 'Triaged', icon: <Check className="size-3.5" /> },
  in_progress: { label: 'Start', icon: <Play className="size-3.5" /> },
  fixed: { label: 'Fixed', icon: <Check className="size-3.5" /> },
  verified: { label: 'Verified', icon: <ShieldCheck className="size-3.5" /> },
  reopened: { label: 'Reopen', icon: <RotateCcw className="size-3.5" /> },
  wont_fix: { label: 'Won’t fix', icon: <Ban className="size-3.5" /> },
  cannot_reproduce: { label: 'Can’t reproduce…', icon: <CircleHelp className="size-3.5" /> },
}

/** What usually comes next, and the other answers under the arrow beside it. */
const next: Record<Status, { first: Status; others: Status[] }> = {
  open: { first: 'in_progress', others: ['triaged', 'fixed', 'cannot_reproduce', 'wont_fix'] },
  triaged: { first: 'in_progress', others: ['fixed', 'cannot_reproduce', 'wont_fix', 'open'] },
  in_progress: { first: 'fixed', others: ['cannot_reproduce', 'wont_fix', 'open'] },
  reopened: { first: 'in_progress', others: ['fixed', 'cannot_reproduce', 'wont_fix'] },
  fixed: { first: 'verified', others: ['reopened'] },
  verified: { first: 'reopened', others: [] },
  wont_fix: { first: 'reopened', others: [] },
  cannot_reproduce: { first: 'reopened', others: ['in_progress'] },
}

export function StatusActions({ capsule, patch }: { capsule: CapsuleDetail; patch: Patch }) {
  const { user } = useSession()
  /** "Can't reproduce" is worth little without what was tried, so it waits for a sentence. */
  const [asking, setAsking] = useState(false)
  const [reason, setReason] = useState('')
  const { first, others } = next[capsule.status]

  const move = (status: Status) => {
    if (status === 'cannot_reproduce') return setAsking(true)
    // Whoever starts on something nobody has is the one who has it.
    const mine = status === 'in_progress' && !capsule.assigneeId ? { assigneeId: user.id } : {}
    patch.mutate({ status, ...mine })
  }

  return (
    <>
      <span className="flex">
        <Button
          onClick={() => move(first)}
          loading={patch.isPending}
          className={cn(others.length && 'rounded-r-none border-r-0')}
        >
          {patch.isPending ? null : moves[first].icon}
          {moves[first].label}
        </Button>
        {others.length ? (
          <DropdownMenu
            trigger={
              <Button className="rounded-l-none px-2" aria-label="Change the status" disabled={patch.isPending}>
                <ChevronDown className="size-3.5" />
              </Button>
            }
            items={others.map(status => ({ ...moves[status], onSelect: () => move(status) }))}
          />
        ) : null}
      </span>
      <Dialog
        open={asking}
        onOpenChange={setAsking}
        title="What did you try?"
        description="The reporter is told, so they know what to add."
        footer={
          <>
            <Button onClick={() => setAsking(false)}>Cancel</Button>
            <Button
              variant="primary"
              loading={patch.isPending}
              disabled={!reason.trim()}
              onClick={() =>
                patch.mutate(
                  { status: 'cannot_reproduce', reason: reason.trim() },
                  {
                    onSuccess: () => {
                      setAsking(false)
                      setReason('')
                    },
                  },
                )
              }
            >
              Can’t reproduce
            </Button>
          </>
        }
      >
        <Field label="What you tried">
          <Textarea
            dir="auto"
            value={reason}
            onChange={event => setReason(event.target.value)}
            placeholder="Same steps on staging with a new account. The order went through."
          />
        </Field>
        <Problem error={patch.error} className="mt-2" />
      </Dialog>
    </>
  )
}

export function Facts({ capsule, patch }: { capsule: CapsuleDetail; patch: Patch }) {
  const { data: people } = useUsers()
  const change = (what: CapsulePatch) => patch.mutate(what)
  const assignee = people?.find(person => person.id === capsule.assigneeId)?.name
  const severity = <Badge tone={capsule.severity}>{severityLabels[capsule.severity]}</Badge>
  const owner = (
    <Badge>
      <UserRound className="size-3" />
      {assignee ?? 'Unassigned'}
    </Badge>
  )
  return (
    <>
      <DropdownMenu
        align="start"
        trigger={
          <button
            type="button"
            aria-label={`Severity: ${severityLabels[capsule.severity]}`}
            className="rounded-md transition-opacity hover:opacity-80"
          >
            {severity}
          </button>
        }
        items={(Object.keys(severityLabels) as Severity[]).map(value => ({
          label: severityLabels[value],
          icon: <Check className={cn('size-3.5', value !== capsule.severity && 'invisible')} />,
          onSelect: () => change({ severity: value }),
        }))}
      />
      <Badge tone={capsule.status}>{statusLabels[capsule.status]}</Badge>
      <DropdownMenu
        align="start"
        trigger={
          <button
            type="button"
            aria-label={`Assignee: ${assignee ?? 'nobody'}`}
            className="rounded-md transition-opacity hover:opacity-80"
          >
            {owner}
          </button>
        }
        items={[
          {
            label: 'Nobody',
            icon: <Check className={cn('size-3.5', capsule.assigneeId && 'invisible')} />,
            onSelect: () => change({ assigneeId: null }),
          },
          ...(people ?? []).map(person => ({
            label: person.name,
            icon: <Check className={cn('size-3.5', person.id !== capsule.assigneeId && 'invisible')} />,
            onSelect: () => change({ assigneeId: person.id }),
          })),
        ]}
      />
    </>
  )
}
