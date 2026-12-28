import { type Severity, type Status, severityLabels, statusLabels } from '@playbug/core'
import { ChevronDown, X } from 'lucide-react'
import { useState } from 'react'
import { Problem } from '../components/notice'
import { Button, DropdownMenu } from '../components/ui'
import { Confirm } from '../components/ui/confirm'
import { type CapsulePatch, type CapsuleRow, type Person, useMergeCapsules, usePatchCapsules } from '../lib/api'

/** "Can't reproduce" is not here: it needs a sentence about each one. */
const targets: Status[] = ['triaged', 'in_progress', 'fixed', 'verified', 'wont_fix', 'open']

/** What can be done to several at once, over the list for as long as any are ticked. */
export function Bulk({ picked, people, onClear }: { picked: CapsuleRow[]; people: Person[]; onClear: () => void }) {
  const patch = usePatchCapsules()
  const merge = useMergeCapsules()
  const [asking, setAsking] = useState(false)
  if (!picked.length) return null
  const ids = picked.map(capsule => capsule.id)
  const change = (what: CapsulePatch) => patch.mutate({ ids, patch: what }, { onSuccess: onClear })
  // The first report is the one people have been working on, or a ticket already points at.
  const [keep] = [...picked].sort(
    (a, b) => Number(Boolean(b.jira)) - Number(Boolean(a.jira)) || a.createdAt - b.createdAt,
  )
  const busy = patch.isPending || merge.isPending
  const menu = (label: string, items: { label: string; onSelect: () => void }[]) => (
    <DropdownMenu
      align="start"
      trigger={
        <Button size="sm" disabled={busy}>
          {label}
          <ChevronDown className="size-3.5" />
        </Button>
      }
      items={items}
    />
  )

  return (
    <div
      role="toolbar"
      aria-label="Selected sessions"
      className="flex flex-wrap items-center gap-2 border-b border-line bg-accent-wash px-4 py-2 sm:px-5"
    >
      <span className="mr-1 text-sm font-medium text-accent tabular-nums">{picked.length} selected</span>
      {menu(
        'Status',
        targets.map(status => ({ label: statusLabels[status], onSelect: () => change({ status }) })),
      )}
      {menu('Assign', [
        { label: 'Nobody', onSelect: () => change({ assigneeId: null }) },
        ...people.map(person => ({ label: person.name, onSelect: () => change({ assigneeId: person.id }) })),
      ])}
      {menu(
        'Severity',
        (Object.keys(severityLabels) as Severity[]).map(severity => ({
          label: severityLabels[severity],
          onSelect: () => change({ severity }),
        })),
      )}
      {picked.length > 1 ? (
        <Button size="sm" disabled={busy} onClick={() => setAsking(true)}>
          Same bug
        </Button>
      ) : null}
      <span className="flex-1" />
      <Button size="icon" variant="ghost" aria-label="Clear the selection" onClick={onClear}>
        <X className="size-4" />
      </Button>
      <Problem error={patch.error ?? merge.error} className="w-full" />
      <Confirm
        open={asking}
        onOpenChange={setAsking}
        title={`Are these ${picked.length} the same bug?`}
        body={
          <>
            <span className="font-medium" dir="auto">
              {keep?.title}
            </span>{' '}
            stays in the inbox{keep?.jira ? `, with ${keep.jira.key}` : ''}. The other
            {picked.length > 2 ? `s point at it and leave` : ' points at it and leaves'} these lists. Nothing is
            deleted, and it can be undone from {picked.length > 2 ? 'each one' : 'it'}.
          </>
        }
        action="They are the same"
        pending={merge.isPending}
        onConfirm={() => {
          if (!keep) return
          merge.mutate(
            { ids: ids.filter(id => id !== keep.id), into: keep.id },
            { onSuccess: onClear, onSettled: () => setAsking(false) },
          )
        }}
      />
    </div>
  )
}
