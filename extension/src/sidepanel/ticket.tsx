import { useEffect, useState } from 'react'
import { api, cachedJiraMeta, freshJiraMeta, type JiraMeta, type JiraPerson } from '../api'
import type { Form } from '../report'
import { Captioned, Check } from './bits'
import { Picker } from './ui/picker'

/**
 * Where the ticket gets its shape. Sending files it, so these are asked on the form
 * rather than on the screen after it, where the answer would come too late.
 */
export function TicketFields({
  project,
  form,
  onChange,
}: {
  project: string
  form: Form
  onChange: (patch: Partial<Form>) => void
}) {
  const { meta, error: metaError } = useJiraMeta(project)
  const labels = useJiraSearch(project, api.jiraLabels, meta?.labels ?? NO_LABELS, (name, needle) =>
    name.toLowerCase().includes(needle),
  )
  const assignees = usePeopleSearch(project, meta?.assignees)
  const testers = usePeopleSearch(project, meta?.assignees)

  return (
    <div className="flex flex-col gap-4">
      <h2>On the ticket</h2>

      <Captioned label="Labels">
        <Picker
          label="Labels"
          multiple
          options={labels.options.map(name => ({
            value: name,
            label: name,
          }))}
          value={form.labels}
          onChange={picked => onChange({ labels: picked })}
          onCreate={name => onChange({ labels: [...form.labels, name] })}
          onSearch={labels.search}
          loading={labels.loading}
          placeholder="None"
          empty={emptyReason(meta, metaError, 'labels', 'No labels in this project yet')}
        />
        <span className="text-xs muted">
          {metaError
            ? 'Type one and it is created with the ticket.'
            : 'Pick the ones the project already uses, or type a new one.'}
        </span>
      </Captioned>

      <Captioned label="Epic link">
        <Picker
          label="Epic link"
          options={(meta?.epics ?? []).map(epic => ({
            value: epic.key,
            label: epic.summary,
            hint: epic.key,
          }))}
          value={form.epic ? [form.epic] : []}
          onChange={([epic]) => onChange({ epic: epic ?? '' })}
          loading={!meta && !metaError}
          placeholder="No epic"
          empty={emptyReason(meta, metaError, 'epics', 'No open epics in this project')}
        />
        {/* A list that answered from the wrong place still answers, and reads as
            correct until somebody recognises none of the names in it. */}
        {meta?.epics.length && meta.errors.epics ? (
          <span className="text-xs text-warning">{meta.errors.epics}</span>
        ) : null}
      </Captioned>

      <Captioned label="Sprint">
        <Picker
          label="Sprint"
          options={(meta?.sprints ?? []).map(sprint => ({
            value: String(sprint.id),
            label: sprint.name,
            hint: sprint.state === 'active' ? `Active${sprint.board ? ` · ${sprint.board}` : ''}` : sprint.board,
          }))}
          value={form.sprint ? [form.sprint] : []}
          onChange={([sprint]) => onChange({ sprint: sprint ?? '' })}
          loading={!meta && !metaError}
          placeholder="No sprint"
          empty={emptyReason(meta, metaError, 'sprints', 'No open sprints')}
        />
      </Captioned>

      <Captioned label="Jira assignee">
        <Picker
          label="Jira assignee"
          options={assignees.options}
          value={form.jiraAssignee ? [form.jiraAssignee] : []}
          onChange={([assignee]) => {
            assignees.choose(assignee)
            onChange({ jiraAssignee: assignee ?? '' })
          }}
          onSearch={assignees.search}
          loading={assignees.loading}
          chosenLabel={assignees.nameOf(form.jiraAssignee)}
          placeholder="Unassigned"
          empty={emptyReason(meta, metaError, 'assignees', 'Nobody assignable in this project')}
        />
      </Captioned>

      <Captioned label="Tester">
        <Picker
          label="Tester"
          options={testers.options}
          value={form.tester ? [form.tester] : []}
          onChange={([tester]) => {
            testers.choose(tester)
            onChange({ tester: tester ?? '' })
          }}
          onSearch={testers.search}
          loading={testers.loading}
          chosenLabel={testers.nameOf(form.tester)}
          placeholder="Nobody"
          empty={emptyReason(meta, metaError, 'assignees', 'Nobody assignable in this project')}
        />
        {/* A field the team added to their own Jira, found by name. A Jira
            without one still files the ticket, minus this. */}
        <span className="text-xs muted">Whoever verifies the fix. Usually you.</span>
      </Captioned>

      {/* Only when it would do something: the server has to hold a webhook,
          and a switch that quietly posted nothing would be worse than not
          offering it. Last in the block because it is the only choice here
          that reaches somebody who did not file this — and the only place the
          choice is made at all, since there is no server-side switch. */}
      {meta?.teams ? (
        <Check checked={form.announce} onChange={announce => onChange({ announce })}>
          Announce it in Teams
        </Check>
      ) : null}
    </div>
  )
}

/**
 * Why a picker has nothing in it. "This project has no open sprints" and "Jira
 * would not answer" look identical in an empty dropdown and are not the same
 * problem — one is a fact and the other is a thing somebody has to go fix.
 */
function emptyReason(meta: JiraMeta | null, failed: string | null, list: string, none: string): string {
  if (failed) return `Jira could not be reached: ${failed}`
  const refused = meta?.errors?.[list]
  return refused ? `Jira refused this list: ${refused}` : none
}

const NO_LABELS: string[] = []
const NOBODY: JiraPerson[] = []

/**
 * People, searched in Jira as they are typed: a blank query is only the first page of
 * the directory.
 *
 * Remembers the name of whoever was chosen, because the next search will not list them
 * and the control would fall back to a bare username.
 */
function usePeopleSearch(project: string, fallback: JiraPerson[] = NOBODY) {
  const { options, loading, search } = useJiraSearch(project, api.jiraPeople, fallback, (person, needle) =>
    `${person.displayName} ${person.name}`.toLowerCase().includes(needle),
  )
  const [chosen, setChosen] = useState<JiraPerson | null>(null)
  return {
    options: options.map(person => ({ value: person.name, label: person.displayName, hint: person.name })),
    loading,
    search,
    choose: (name?: string) => setChosen(options.find(person => person.name === name) ?? null),
    nameOf: (name: string) => (chosen?.name === name ? chosen.displayName : undefined),
  }
}

/**
 * One search box's worth of Jira. The lists on `meta` are only what Jira suggests for a
 * blank query: filtering those is how somebody types the label they meant, sees nothing,
 * and files the ticket with a second spelling of it. They stay the fallback for a search
 * that fails. `ask` must be stable across renders.
 */
function useJiraSearch<T>(
  project: string,
  ask: (project: string, query: string) => Promise<T[]>,
  fallback: T[],
  matches: (item: T, needle: string) => boolean,
): { options: T[]; loading: boolean; search: (query: string) => void } {
  const [query, setQuery] = useState('')
  const [found, setFound] = useState<T[] | null>(null)
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    let live = true
    setLoading(true)
    // No wait for the list the picker opens with; a wait per keystroke after.
    const timer = setTimeout(
      () => {
        void ask(project, query)
          .then(next => live && setFound(next))
          .catch((error: Error) => {
            console.warn('[playbug] a Jira search failed, falling back to the kept list', error)
            if (live) setFound(null)
          })
          .finally(() => live && setLoading(false))
      },
      query ? 250 : 0,
    )
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [project, query, ask])

  const needle = query.trim().toLowerCase()
  return {
    options: found ?? (needle ? fallback.filter(item => matches(item, needle)) : fallback),
    loading,
    // `setQuery` from `useState` is stable, which is what the picker's effect needs.
    search: setQuery,
  }
}

/** The pickers' options: last time's answer immediately, this time's when it lands. */
function useJiraMeta(project: string): {
  meta: JiraMeta | null
  error: string | null
} {
  const [meta, setMeta] = useState<JiraMeta | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    let fresh = false

    void cachedJiraMeta(project).then(cached => {
      // The network can win the race on a fast server; never paint over it.
      if (live && cached && !fresh) setMeta(cached)
    })

    void freshJiraMeta(project)
      .then(next => {
        fresh = true
        if (live) {
          setMeta(next)
          setError(null)
        }
      })
      // The pickers are a convenience, not the feature: with no options the label
      // field is still free text and the ticket is still filed. And with a cache
      // behind them there are options, so an unreachable server is a line under
      // the form rather than five empty dropdowns.
      .catch((failure: Error) => live && setError(failure.message))

    return () => {
      live = false
    }
  }, [project])

  return { meta, error }
}
