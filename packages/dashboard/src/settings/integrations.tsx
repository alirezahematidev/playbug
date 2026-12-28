import {
  type JiraConnection,
  type JiraMapping,
  type Severity,
  severities,
  severityLabels,
  type TeamsEvent,
  teamsEventLabels,
  teamsEvents,
} from '@playbug/core'
import { useState } from 'react'
import { ListField } from '../components/list-field'
import { Notice, Problem } from '../components/notice'
import { Badge, Button, Field, Input, Select, Spinner, Toggle } from '../components/ui'
import { Picker } from '../components/ui/picker'
import {
  useCheckMapping,
  useJira,
  useJiraProjects,
  useSaveJira,
  useSaveTeams,
  useTeams,
  useTestJira,
  useTestTeams,
} from '../lib/api'
import { SaveButton, SectionForm, useSettingsSection, useUnsaved } from './form'

const hostOf = (url: string): string => {
  try {
    return new URL(url).host
  } catch {
    return ''
  }
}

export function JiraConnectionForm({ onSaved }: { onSaved?: () => void }) {
  const { data, error } = useJira()
  const save = useSaveJira()
  const test = useTestJira()
  const [draft, setDraft] = useState<JiraConnection | null>(null)
  const [token, setToken] = useState('')
  const connection = draft ?? data?.connection
  const dirty = Boolean(token) || (draft !== null && JSON.stringify(draft) !== JSON.stringify(data?.connection))
  useUnsaved(dirty)

  if (!connection || !data) return error ? <Problem error={error} className="p-5" /> : <Spinner />
  const change = (patch: Partial<JiraConnection>) => {
    setDraft({ ...connection, ...patch })
    test.reset()
  }
  // A saved token is only ever sent to the host it was saved for.
  const covered = data.token.configured && data.token.host === hostOf(connection.baseUrl)
  const input = { connection, ...(token ? { token } : {}) }

  return (
    <form
      className="grid gap-4 p-5"
      onSubmit={event => {
        event.preventDefault()
        save.mutate(input, {
          onSuccess: () => {
            setToken('')
            setDraft(null)
            onSaved?.()
          },
        })
      }}
    >
      <Toggle
        checked={connection.enabled}
        onChange={enabled => change({ enabled })}
        label="Connect Jira"
        hint="Jira Cloud, or a Jira Server or Data Center on your own network."
      />
      {connection.enabled ? (
        <>
          <Field label="Address" hint="For example https://acme.atlassian.net or https://jira.internal">
            <Input
              value={connection.baseUrl}
              onChange={event => change({ baseUrl: event.target.value.trim() })}
              inputMode="url"
              spellCheck={false}
            />
          </Field>
          <Field label="Signs in with">
            <Select
              value={connection.authMode}
              onChange={authMode => change({ authMode })}
              className="w-full"
              options={[
                { value: 'pat' as const, label: 'Personal access token', hint: 'Jira Server or Data Center' },
                { value: 'basic' as const, label: 'Email and API token', hint: 'Jira Cloud' },
              ]}
            />
          </Field>
          {connection.authMode === 'basic' ? (
            <Field label="Email">
              <Input
                type="email"
                value={connection.email}
                onChange={event => change({ email: event.target.value.trim() })}
              />
            </Field>
          ) : null}
          <Field
            label={covered ? 'Replace the token' : 'Token'}
            hint={
              covered
                ? 'One is saved. Leave this empty to keep it.'
                : data.token.host
                  ? `The saved token is for ${data.token.host} and is only ever sent there.`
                  : 'Used when a person has not added their own. Stored encrypted, and never shown again.'
            }
          >
            <Input
              type="password"
              value={token}
              onChange={event => {
                setToken(event.target.value)
                test.reset()
              }}
              autoComplete="off"
              data-1p-ignore
            />
          </Field>
          <div className="flex min-h-9 flex-wrap items-center gap-3">
            <Button
              loading={test.isPending}
              disabled={!connection.baseUrl || (!token && !covered)}
              onClick={() => test.mutate(input)}
            >
              Test
            </Button>
            {test.data?.ok ? (
              <Badge tone="fixed">
                Connected as {test.data.user}
                {test.data.deployment ? ` · Jira ${test.data.deployment} ${test.data.version ?? ''}` : ''}
              </Badge>
            ) : null}
            <Problem
              error={test.error ?? (test.data && !test.data.ok ? new Error(test.data.error) : null)}
              className="min-w-48 flex-1"
            />
          </div>
        </>
      ) : null}
      <Problem error={save.error} />
      <SaveButton dirty={dirty} pending={save.isPending} saved={save.isSuccess} />
    </form>
  )
}

/** The workspace's webhook, or one project's own in place of it. */
export function TeamsForm({ project, onSaved }: { project?: string; onSaved?: () => void }) {
  const teams = useTeams(project)
  const save = useSaveTeams()
  const test = useTestTeams()
  const [webhook, setWebhook] = useState('')
  useUnsaved(Boolean(webhook))

  if (!teams.data) return teams.error ? <Problem error={teams.error} /> : <Spinner className="py-6" />
  const { configured, host } = teams.data
  return (
    <form
      className="grid gap-4"
      onSubmit={event => {
        event.preventDefault()
        save.mutate(
          { project, webhook: webhook.trim() },
          {
            onSuccess: () => {
              setWebhook('')
              onSaved?.()
            },
          },
        )
      }}
    >
      {configured ? (
        <Notice tone="good">
          Posting through <span className="font-mono">{host}</span>. Which channel it lands in is up to the workflow in
          Teams.
        </Notice>
      ) : (
        <Notice>
          {project
            ? 'Uses the workspace’s channel. Add a webhook here to send this project’s messages somewhere else.'
            : 'Nothing is posted yet. In a Teams channel, open ⋯ → Workflows → “Send webhook alerts to a channel”, and paste the address it gives you.'}
        </Notice>
      )}
      <Field
        label={configured ? 'Replace the webhook' : 'Webhook'}
        hint="Anyone who has this address can post to the channel, so it is stored encrypted and never shown again."
      >
        <Input
          type="password"
          value={webhook}
          onChange={event => {
            setWebhook(event.target.value)
            test.reset()
          }}
          placeholder="https://"
          autoComplete="off"
          data-1p-ignore
        />
      </Field>
      <Problem error={save.error} />
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" variant="primary" loading={save.isPending} disabled={!webhook.trim()}>
          Save webhook
        </Button>
        <Button
          loading={test.isPending}
          disabled={!webhook.trim() && !configured}
          onClick={() => test.mutate({ project, ...(webhook.trim() ? { webhook: webhook.trim() } : {}) })}
        >
          Send a test card
        </Button>
        {configured ? (
          <Button disabled={save.isPending} onClick={() => save.mutate({ project, webhook: null })}>
            Remove
          </Button>
        ) : null}
      </div>
      {test.data?.ok ? <p className="text-xs text-leaf">Posted. Look for it in the channel.</p> : null}
      <Problem
        error={test.error ?? (test.data && !test.data.ok ? new Error(test.data.error ?? 'Teams refused it.') : null)}
      />
    </form>
  )
}

/** What the channel hears about. Workspace-wide, whichever webhook a message goes through. */
export function TeamsEvents() {
  const section = useSettingsSection()
  return (
    <SectionForm section={section}>
      {({ teams }) => (
        <fieldset className="grid divide-y divide-[var(--border)]">
          <legend className="text-xs font-medium">Post a message when</legend>
          {teamsEvents.map((event: TeamsEvent) => (
            <Toggle
              key={event}
              checked={teams.events.includes(event)}
              onChange={on =>
                section.change({
                  teams: { events: teamsEvents.filter(other => (other === event ? on : teams.events.includes(other))) },
                })
              }
              label={teamsEventLabels[event]}
            />
          ))}
        </fieldset>
      )}
    </SectionForm>
  )
}

/** Where one project's bugs go in Jira. A field Jira requires is asked for here, not when somebody files. */
export function JiraMappingFields({ value, onChange }: { value: JiraMapping; onChange: (value: JiraMapping) => void }) {
  const jira = useJira()
  const connected = Boolean(jira.data?.connection.enabled && jira.data.token.configured)
  const projects = useJiraProjects(connected)
  const check = useCheckMapping()
  const change = (patch: Partial<JiraMapping>) => {
    onChange({ ...value, ...patch })
    check.reset()
  }
  if (jira.data && !connected) {
    return <Notice>Connect Jira under Integrations first. Then choose where this project’s tickets go.</Notice>
  }
  const found = check.data

  return (
    <div className="grid gap-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          label="Jira project"
          hint={
            projects.error ? (
              <Problem error={projects.error} />
            ) : (
              (projects.data?.find(entry => entry.key === value.projectKey)?.name ??
              'Pick one, or type its key, such as SHOP.')
            )
          }
        >
          {/* A key can be typed as well as picked: the list is only the projects this token sees. */}
          <Picker
            multiple={false}
            label="Jira project"
            placeholder="No tickets"
            loading={projects.isLoading}
            options={[
              { value: '', label: 'No tickets' },
              ...(projects.data ?? []).map(({ key, name }) => ({ value: key, label: `${key} · ${name}` })),
            ]}
            value={value.projectKey ? [value.projectKey] : []}
            onChange={([key = '']) => change({ projectKey: key })}
            onCreate={key => change({ projectKey: key.toUpperCase() })}
          />
        </Field>
        <Field label="Issue type">
          {found?.issueTypes.length ? (
            <Select
              value={value.issueType}
              onChange={issueType => change({ issueType })}
              className="w-full"
              options={found.issueTypes.map(type => ({ value: type, label: type }))}
            />
          ) : (
            <Input value={value.issueType} onChange={event => change({ issueType: event.target.value })} />
          )}
        </Field>
      </div>

      <div className="flex min-h-9 flex-wrap items-center gap-3">
        <Button loading={check.isPending} disabled={!value.projectKey} onClick={() => check.mutate(value)}>
          Check with Jira
        </Button>
        {found ? (
          !found.issueTypeFound ? (
            <Badge tone="error">
              {value.projectKey} has no “{value.issueType}”
            </Badge>
          ) : found.missing.length ? (
            <Badge tone="major">Jira also requires {found.missing.join(', ')}</Badge>
          ) : (
            <Badge tone="fixed">Ready to file</Badge>
          )
        ) : null}
        <Problem error={check.error} />
      </div>
      {found?.required.map(field => (
        <RequiredField
          key={field.id}
          field={field}
          value={value.fieldDefaults[field.id]}
          // Not through `change`: that would take the list of fields away while they are filled in.
          onChange={next => {
            const { [field.id]: _old, ...rest } = value.fieldDefaults
            onChange({ ...value, fieldDefaults: next === undefined ? rest : { ...rest, [field.id]: next } })
          }}
        />
      ))}

      <div className="grid gap-1.5">
        <span className="text-xs font-medium">Priority for each severity</span>
        <div className="grid gap-3 sm:grid-cols-4">
          {severities.map((severity: Severity) => (
            <Field key={severity} label={severityLabels[severity]}>
              <Input
                value={value.priorityMap[severity] ?? ''}
                onChange={event => change({ priorityMap: { ...value.priorityMap, [severity]: event.target.value } })}
              />
            </Field>
          ))}
        </div>
        <span className="text-2xs muted">Names as Jira writes them. Empty leaves the priority out.</span>
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        <ListField label="Components" value={value.components} onChange={components => change({ components })} />
        <ListField
          label="Means fixed"
          hint="Jira statuses that mark a session fixed."
          value={value.doneStatuses}
          onChange={doneStatuses => change({ doneStatuses })}
        />
        <ListField
          label="Means in progress"
          hint="Jira statuses that say somebody is on it."
          value={value.activeStatuses}
          onChange={activeStatuses => change({ activeStatuses })}
        />
      </div>
    </div>
  )
}

interface RequiredFieldInfo {
  id: string
  name: string
  type: string
  options: { id: string; name: string }[]
}

/** One default, shaped the way Jira takes that kind of field. */
export function RequiredField({
  field,
  value,
  onChange,
}: {
  field: RequiredFieldInfo
  value: unknown
  onChange: (value: unknown) => void
}) {
  const many = field.type === 'array'
  const first = many && Array.isArray(value) ? (value[0] as unknown) : value
  const label = `${field.name} (required by Jira)`
  if (field.options.length) {
    const chosen = (first as { id?: string } | undefined)?.id
    return (
      <Field label={label}>
        <Select
          value={chosen ?? ''}
          onChange={id => onChange(many ? [{ id }] : { id })}
          className="w-full"
          placeholder="Choose what to send"
          options={field.options.map(option => ({ value: option.id, label: option.name }))}
        />
      </Field>
    )
  }
  const user = field.type === 'user'
  const text = user ? ((first as { name?: string } | undefined)?.name ?? '') : String(first ?? '')
  return (
    <Field label={label} hint={user ? 'A Jira username.' : 'Sent with every ticket.'}>
      <Input
        type={field.type === 'number' ? 'number' : field.type === 'date' ? 'date' : 'text'}
        value={text}
        onChange={({ target: { value: typed } }) => {
          if (!typed) return onChange(undefined)
          const one = field.type === 'number' ? Number(typed) : user ? { name: typed } : typed
          onChange(many ? [one] : one)
        }}
      />
    </Field>
  )
}
