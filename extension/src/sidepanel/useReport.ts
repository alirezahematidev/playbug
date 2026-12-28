import type { Failure } from '@playbug/core'
import { failureSignature } from '@playbug/core'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { placeOf, type Place, type Workspace } from '../config'
import { setShots } from '../gathered'
import { gzip } from '../gzip'
import { queue } from '../outbox'
import {
  capsuleFailures,
  culpritOf,
  finish,
  type Form,
  type Held,
  pack,
  settled,
  stepsFrom,
  suggestSeverity,
  warningsFor,
} from '../report'
import { all, drop, get, put } from '../store'
import { keep, readKept } from './useStored'

const formKey = (id: string) => `playbug:form:${id}`
/** The failure ticked while recording, before there is a report to keep it on. */
export const PICKED = 'playbug:culprit'
/** A bug somebody has just reopened. The next report is about it. */
export const AGAIN = 'playbug:again'

const blank = (held: Held, place: Place | null, workspace: Workspace): Form => {
  const failures = capsuleFailures(held.capsule)
  const culprit = settled(readKept<Failure | null>(PICKED, null), failures)
  return {
    title: '',
    steps: stepsFrom(held.capsule.actions),
    expected: '',
    actual: '',
    note: '',
    severity: suggestSeverity(failures, culprit).severity,
    area: '',
    assigneeId: '',
    culprit,
    jira: Boolean(workspace.jira && place?.project.jira),
    labels: [],
    epic: '',
    sprint: '',
    jiraAssignee: '',
    tester: '',
    announce: true,
    addTo: readKept<Form['addTo']>(AGAIN, null),
    isNew: false,
    hides: [],
  }
}

/** One finished recording and what somebody has written about it so far. */
export function useReport(id: string, workspace: Workspace, onGone: () => void) {
  const [held, setHeld] = useState<Held | null>(null)
  const [form, setForm] = useState<Form | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    get<Held>('reports', id)
      .then(found => {
        if (!live) return
        if (!found) {
          console.warn('[playbug] the report that was open is not here any more')
          return onGone()
        }
        const start = blank(found, placeOf(workspace, found.capsule.environment.url), workspace)
        setHeld(found)
        // Over the defaults, so a form kept by an older version has every field.
        setForm({ ...start, ...readKept<Partial<Form>>(formKey(id), {}) })
      })
      .catch((failure: Error) => live && setError(`This report could not be opened: ${failure.message}`))
    return () => {
      live = false
    }
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- once per report. The workspace is only read for defaults, and a refresh of it must not reset the form.
  }, [id])

  const patch = useCallback(
    (change: Partial<Form>) =>
      setForm(current => {
        if (!current) return current
        const next = { ...current, ...change }
        keep(formKey(id), next)
        return next
      }),
    [id],
  )

  return { held, form, patch, error }
}

/** Everything the two steps show that is worked out from the recording. */
export function useFindings(held: Held, form: Form, shots: number, maxBytes: number) {
  const failures = useMemo(() => capsuleFailures(held.capsule), [held])
  const suggested = useMemo(() => suggestSeverity(failures, form.culprit), [failures, form.culprit])
  const signature = useMemo(
    () => failureSignature({ ...held.capsule, culprit: culpritOf(form.culprit) }),
    [held, form.culprit],
  )
  // The recording as it is, which is what the size is made of. The words are nothing.
  const bytes = useMemo(() => JSON.stringify(held.capsule).length, [held])
  const warnings = useMemo(() => warningsFor(held, shots, maxBytes, bytes), [held, shots, maxBytes, bytes])
  return { failures, suggested, signature, bytes, warnings }
}

/** Throws the recording away, and the words with it. */
export async function dropReport(id: string): Promise<void> {
  await drop('reports', id)
  keep(formKey(id), null)
}

export interface Saved {
  id: string
  at: number
  title: string
  url: string
}

/** Every report somebody put off, newest first. */
export async function savedReports(): Promise<Saved[]> {
  const held = await all<Held>('reports')
  return held
    .sort((a, b) => b.at - a.at)
    .map(({ id, at, capsule }) => ({
      id,
      at,
      title: readKept<Partial<Form>>(formKey(id), {}).title?.trim() || 'Untitled report',
      url: capsule.environment.url,
    }))
}

/** Puts a report away with its screenshots, so the next one does not start with them. */
export async function saveForLater(held: Held, shots: Held['shots']): Promise<void> {
  await put('reports', held.id, { ...held, shots })
  await setShots([])
}

/** Hands the report to the worker. It is on disk before the recording it was made from is let go. */
export async function sendReport(
  held: Held,
  form: Form,
  shots: Held['shots'],
  workspace: Workspace,
  serverUrl: string,
) {
  const capsule = finish(held, form, shots, workspace.user.name)
  const body = await gzip(pack(capsule, workspace.capture.maxCapsuleBytes))
  await queue({
    id: held.id,
    title: capsule.title,
    bytes: typeof body === 'string' ? body.length : body.byteLength,
    body,
    serverUrl,
    userId: workspace.user.id,
    assigneeId: form.assigneeId || undefined,
    addTo: form.addTo ?? undefined,
    ticket:
      form.jira && !form.addTo
        ? {
            labels: form.labels,
            epicKey: form.epic || undefined,
            sprintId: form.sprint ? Number(form.sprint) : undefined,
            assignee: form.jiraAssignee || undefined,
            tester: form.tester || undefined,
            announce: form.announce,
          }
        : undefined,
  })
  await dropReport(held.id)
  await setShots([])
  keep(PICKED, null)
  keep(AGAIN, null)
  // Not waited for: the report is safe, and how the sending goes comes back through storage.
  void chrome.runtime
    .sendMessage({ type: 'playbug:outbox' })
    .catch((error: unknown) => console.warn('[playbug] the worker will send this when it next wakes:', error))
}
