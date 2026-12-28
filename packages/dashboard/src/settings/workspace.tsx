import { CheckCircle2, TriangleAlert } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Notice, Problem } from '../components/notice'
import { Button, Field, Input, NumberInput, Spinner } from '../components/ui'
import { Confirm } from '../components/ui/confirm'
import { useCheckUrl } from '../lib/api'
import { SectionForm, useSettingsSection } from './form'

export function WorkspaceSettings({ onSaved, formId }: { onSaved?: () => void; formId?: string }) {
  const section = useSettingsSection()
  const { draft, saved, change, commit, save } = section
  const [confirming, setConfirming] = useState(false)

  // Shortening retention deletes sessions the moment it is saved, and unlike every other
  // setting here, undoing it brings nothing back.
  const shortens =
    draft && saved
      ? draft.retentionDays > 0 && (saved.retentionDays === 0 || draft.retentionDays < saved.retentionDays)
      : false
  const store = () =>
    // Nothing to save is saved: the wizard's button also means "next".
    (section.dirty ? commit() : Promise.resolve()).then(
      () => {
        setConfirming(false)
        onSaved?.()
      },
      // Drawn by the form.
      () => setConfirming(false),
    )

  return (
    <>
      <SectionForm section={section} formId={formId} onSubmit={() => (shortens ? setConfirming(true) : void store())}>
        {settings => (
          <>
            <Field label="Workspace name" hint="Shown at the top of every page and in the extension.">
              <Input
                value={settings.workspaceName}
                onChange={event => change({ workspaceName: event.target.value })}
                maxLength={80}
                dir="auto"
              />
            </Field>
            <Field
              label="Keep sessions for"
              hint="Older ones are deleted with everything in them. 0 keeps everything, and recordings are large."
            >
              <NumberInput
                unit="days"
                by={30}
                max={3650}
                value={settings.retentionDays}
                onChange={retentionDays => change({ retentionDays })}
              />
            </Field>
            <PublicUrl />
          </>
        )}
      </SectionForm>

      <Confirm
        open={confirming}
        onOpenChange={setConfirming}
        title="Delete sessions older than the new limit?"
        body={
          <>
            Keeping sessions for {draft?.retentionDays} day{draft?.retentionDays === 1 ? '' : 's'} deletes every older
            one now. A ticket in Jira stays, but its link will lead to nothing. This cannot be undone.
          </>
        }
        action={`Save and delete older than ${draft?.retentionDays}d`}
        pending={save.isPending}
        onConfirm={() => void store()}
      />
    </>
  )
}

/** Whether the links in tickets and messages lead back here. Chosen when Playbug starts, so checked and not edited. */
function PublicUrl() {
  const check = useCheckUrl()
  const { mutate } = check
  useEffect(() => mutate(), [mutate])

  return (
    <div className="grid gap-1.5">
      <span className="text-xs font-medium">Public address</span>
      <Notice
        tone={check.data ? (check.data.ok ? 'good' : 'warning') : 'plain'}
        className="flex min-h-16 flex-wrap items-center gap-3"
      >
        {check.isPending || check.isIdle ? (
          <Spinner className="w-full py-0" />
        ) : (
          <>
            {check.data?.ok ? (
              <CheckCircle2 className="size-4 shrink-0 text-leaf" />
            ) : (
              <TriangleAlert className="size-4 shrink-0 text-warning" />
            )}
            <span className="grid min-w-48 flex-1 gap-0.5">
              <span className="font-mono break-all">{check.data?.url}</span>
              {check.data?.ok ? (
                <span className="muted">Links in tickets and messages will work.</span>
              ) : check.data ? (
                <span>{check.data.error} Until this works, links in tickets and messages will not.</span>
              ) : (
                <Problem error={check.error} />
              )}
            </span>
            <Button size="sm" onClick={() => mutate()}>
              Check again
            </Button>
          </>
        )}
      </Notice>
    </div>
  )
}
