import type { Settings } from '@playbug/core'
import { Check, Save } from 'lucide-react'
import { type ReactNode, useEffect, useState } from 'react'
import { Problem } from '../components/notice'
import { Button, cn, Spinner } from '../components/ui'
import { Confirm } from '../components/ui/confirm'
import { useSaveSettings, useSettings } from '../lib/api'

let unsaved = 0
/** Whether any form on screen holds something that has not been saved. */
export const hasUnsaved = (): boolean => unsaved > 0

/** Asks before the tab closes on something typed and not saved. */
export function useUnsaved(dirty: boolean): void {
  useEffect(() => {
    if (!dirty) return
    unsaved += 1
    const ask = (event: BeforeUnloadEvent) => event.preventDefault()
    window.addEventListener('beforeunload', ask)
    return () => {
      unsaved -= 1
      window.removeEventListener('beforeunload', ask)
    }
  }, [dirty])
}

/**
 * Moving between forms that live on one page, which the browser knows nothing about.
 * `leave` goes at once when nothing would be lost, and `asking` is the question otherwise.
 */
export function useLeaving(): { leave: (go: () => void) => void; asking: ReactNode } {
  const [going, setGoing] = useState<(() => void) | null>(null)
  return {
    leave: go => (hasUnsaved() ? setGoing(() => go) : go()),
    asking: (
      <Confirm
        open={Boolean(going)}
        onOpenChange={open => !open && setGoing(null)}
        title="Leave without saving?"
        body="What you typed on this page has not been saved."
        action="Leave it"
        onConfirm={() => {
          going?.()
          setGoing(null)
        }}
      />
    ),
  }
}

/**
 * One section of the workspace settings. Only what this section changed is laid over the
 * latest copy, so two admins in two sections do not undo each other.
 */
export function useSettingsSection() {
  const { data, error, refetch } = useSettings()
  const save = useSaveSettings()
  const [patch, setPatch] = useState<Partial<Settings>>({})
  const saved = data?.settings
  const draft = saved ? { ...saved, ...patch } : undefined
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved)
  useUnsaved(dirty)
  return {
    data,
    draft,
    saved,
    dirty,
    save,
    loadError: error,
    refetch,
    change: (next: Partial<Settings>) => setPatch(current => ({ ...current, ...next })),
    commit: async () => {
      if (!draft) return
      await save.mutateAsync(draft)
      setPatch({})
    },
  }
}
export type SettingsSection = ReturnType<typeof useSettingsSection>

/** The form around a section: loading, failing, and a button that says where things stand. */
export function SectionForm({
  section,
  onSubmit,
  formId,
  children,
}: {
  section: SettingsSection
  /** The button is somewhere else on the page, and submits the form by this id. */
  formId?: string
  /** Instead of saving straight away, for a change worth asking about first. */
  onSubmit?: () => void
  children: (draft: Settings) => ReactNode
}) {
  const { draft, dirty, save, loadError } = section
  if (!draft) return loadError ? <Problem error={loadError} className="p-5" /> : <Spinner />
  return (
    <form
      id={formId}
      className={cn('grid gap-4', !formId && 'p-5')}
      onSubmit={event => {
        event.preventDefault()
        // Its failure is drawn below, by the mutation itself.
        if (onSubmit) onSubmit()
        else section.commit().catch(() => {})
      }}
    >
      {children(draft)}
      <Problem error={save.error} />
      {formId ? null : <SaveButton dirty={dirty} pending={save.isPending} saved={save.isSuccess} />}
    </form>
  )
}

export function SaveButton({
  dirty,
  pending,
  saved,
  label = 'Save changes',
}: {
  dirty: boolean
  pending: boolean
  saved: boolean
  label?: string
}) {
  return (
    <div>
      <Button type="submit" variant="primary" loading={pending} disabled={!dirty}>
        {pending ? null : saved && !dirty ? <Check className="size-3.5" /> : <Save className="size-3.5" />}
        {saved && !dirty ? 'Saved' : label}
      </Button>
    </div>
  )
}
