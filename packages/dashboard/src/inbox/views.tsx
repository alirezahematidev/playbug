import { Plus, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { Problem } from '../components/notice'
import { Button, cn, Field, Input, Toggle } from '../components/ui'
import { Dialog } from '../components/ui/dialog'
import { type CapsuleQuery, useCapsuleCount, useDeleteView, useSaveView } from '../lib/api'
import type { View } from '../lib/inbox-query'

/** The lists people go back to, as tabs. Each says how much is in it. */
export function ViewTabs({
  views,
  current,
  onChange,
  ask,
}: {
  views: View[]
  current: string | null
  onChange: (view: View) => void
  /** What the server is asked for a view's count. */
  ask: (view: View) => CapsuleQuery
}) {
  return (
    <div
      role="tablist"
      aria-label="Views"
      className="no-scrollbar flex gap-5 overflow-x-auto border-b border-line px-4 sm:px-5"
    >
      {views.map(view => (
        <Tab key={view.id} view={view} active={view.id === current} onClick={() => onChange(view)} query={ask(view)} />
      ))}
    </div>
  )
}

function Tab({
  view,
  active,
  query,
  onClick,
}: {
  view: View
  active: boolean
  query: CapsuleQuery
  onClick: () => void
}) {
  const { data } = useCapsuleCount(query)
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      onClick={onClick}
      className={cn(
        'flex shrink-0 items-baseline gap-1.5 border-b-2 py-2.5 text-sm font-medium whitespace-nowrap transition-colors',
        active ? 'border-accent text-fg' : 'border-transparent muted hover:text-fg',
      )}
    >
      <span dir="auto">{view.name}</span>
      {/* Room for it before it is known, so the tabs beside it do not move. */}
      <span className="min-w-2 text-xs font-normal tabular-nums subtle">{data ?? ''}</span>
    </button>
  )
}

export function SaveView({ query }: { query: string }) {
  const save = useSaveView()
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const [shared, setShared] = useState(false)
  return (
    <>
      <Button onClick={() => setOpen(true)}>
        <Plus className="size-3.5" />
        Save this view
      </Button>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title="Save this view"
        description="The search and filters as they are now, as a tab of their own."
        footer={
          <>
            <Button onClick={() => setOpen(false)}>Cancel</Button>
            <Button type="submit" form="save-view" variant="primary" loading={save.isPending} disabled={!name.trim()}>
              Save
            </Button>
          </>
        }
      >
        <form
          id="save-view"
          className="grid gap-2"
          onSubmit={event => {
            event.preventDefault()
            save.mutate(
              { name: name.trim(), query, shared },
              {
                onSuccess: () => {
                  setOpen(false)
                  setName('')
                },
              },
            )
          }}
        >
          <Field label="Name">
            <Input
              value={name}
              onChange={event => setName(event.target.value)}
              placeholder="Checkout 500s"
              maxLength={80}
              dir="auto"
            />
          </Field>
          <Toggle checked={shared} onChange={setShared} label="Everybody sees it" hint="Off, it is only yours." />
          <Problem error={save.error} />
        </form>
      </Dialog>
    </>
  )
}

export function DeleteView({ id, name, onDeleted }: { id: string; name: string; onDeleted: () => void }) {
  const remove = useDeleteView()
  return (
    <Button
      loading={remove.isPending}
      title={remove.error?.message}
      onClick={() => remove.mutate(id, { onSuccess: onDeleted })}
    >
      {remove.isPending ? null : <Trash2 className="size-3.5" />}
      Delete “{name}”
    </Button>
  )
}
