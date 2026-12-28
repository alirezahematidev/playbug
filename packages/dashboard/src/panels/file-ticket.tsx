import type { CapsuleDetail } from '@playbug/core'
import { CopyCheck, ExternalLink, Link2, Ticket } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router'
import { Notice, Problem } from '../components/notice'
import { PersonPicker } from '../components/person-picker'
import { useSession } from '../components/session'
import { Badge, Button, Field, Input, Select, Spinner, Toggle } from '../components/ui'
import { Wiki } from '../components/wiki'
import {
  type Project,
  reasonOf,
  type TicketChoices,
  useFileTicket,
  useJiraMeta,
  useLinkJira,
  useTicketPreview,
} from '../lib/api'
import { RequiredField } from '../settings/integrations'

/** The ticket as Jira will show it, what else it can say, and whether it is there already. */
export function FileTicket({ capsule, project }: { capsule: CapsuleDetail; project: Project }) {
  const { user } = useSession()
  const [choices, setChoices] = useState<TicketChoices>({})
  const [key, setKey] = useState('')
  const meta = useJiraMeta(project.id)
  const preview = useTicketPreview(capsule.id, choices)
  const create = useFileTicket(capsule.id)
  const link = useLinkJira(capsule.id)
  const change = (patch: Partial<TicketChoices>) => setChoices(current => ({ ...current, ...patch }))
  const fields = choices.fields ?? {}
  const missing = (meta.data?.required ?? []).filter(field => fields[field.id] === undefined)
  const draft = preview.data

  return (
    <div className="grid min-h-0 flex-1 auto-rows-max grid-shrink content-start gap-5 overflow-y-auto p-4">
      {draft?.similar.length ? (
        <section className="grid grid-shrink gap-2 rounded-[var(--radius-card)] border border-warning/40 bg-warning-wash p-3.5">
          <h3 className="flex items-center gap-2 text-sm font-medium">
            <CopyCheck className="size-4 text-warning" />
            This may be in Jira already
          </h3>
          <ul className="grid grid-shrink gap-1.5">
            {draft.similar.map(issue => (
              <li key={issue.key} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs">
                <a
                  href={issue.url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex shrink-0 items-center gap-1 font-mono text-accent underline-offset-2 hover:underline"
                >
                  {issue.key}
                  <ExternalLink className="size-3" />
                </a>
                <span className="min-w-32 flex-1 truncate" dir="auto" data-cut={issue.summary}>
                  {issue.summary}
                </span>
                <Badge>{issue.status}</Badge>
                <Button
                  size="sm"
                  disabled={link.isPending}
                  loading={link.isPending && link.variables === issue.key}
                  onClick={() => link.mutate(issue.key)}
                >
                  Link to this one
                </Button>
              </li>
            ))}
          </ul>
          <Problem error={link.error} />
        </section>
      ) : null}

      <section className="grid grid-shrink gap-3">
        <div className="grid gap-3 @lg:grid-cols-3">
          <Field label="Assignee">
            <PersonPicker
              project={project.id}
              label="Assignee"
              value={choices.assignee ?? ''}
              onChange={assignee => change({ assignee: assignee || undefined })}
              pinned={[{ value: '', label: capsule.assigneeId ? 'Whoever has it here' : 'Nobody yet' }]}
              className="w-full"
            />
          </Field>
          {/* A list Jira would not give is not asked for: the ticket is fine without it. */}
          {meta.data?.epics.length ? (
            <Field label="Epic">
              <Select
                value={choices.epicKey ?? 'none'}
                onChange={value => change({ epicKey: value === 'none' ? undefined : value })}
                className="w-full"
                options={[
                  { value: 'none', label: 'No epic' },
                  ...meta.data.epics.map(epic => ({ value: epic.key, label: epic.summary, hint: epic.key })),
                ]}
              />
            </Field>
          ) : null}
          {meta.data?.sprints.length ? (
            <Field label="Sprint">
              <Select
                value={choices.sprintId ? String(choices.sprintId) : 'none'}
                onChange={value => change({ sprintId: value === 'none' ? undefined : Number(value) })}
                className="w-full"
                options={[
                  { value: 'none', label: 'No sprint' },
                  ...meta.data.sprints.map(sprint => ({
                    value: String(sprint.id),
                    label: sprint.state === 'active' ? `${sprint.name} (active)` : sprint.name,
                    hint: sprint.board || undefined,
                  })),
                ]}
              />
            </Field>
          ) : null}
        </div>
        {meta.data?.required.map(field => (
          <RequiredField
            key={field.id}
            field={field}
            value={fields[field.id]}
            onChange={value => change({ fields: { ...fields, [field.id]: value } })}
          />
        ))}
        {meta.data?.teams ? (
          <Toggle
            checked={choices.announce ?? true}
            onChange={announce => change({ announce })}
            label="Tell the Teams channel"
          />
        ) : null}
        <Problem error={create.error} />
        {reasonOf(create.error ?? preview.error) === 'no-token' ? (
          <p className="text-xs muted">
            {user.owner ? (
              <>
                Add the token in{' '}
                <Link to="/settings/integrations" className="text-accent underline underline-offset-2">
                  Settings
                </Link>
                .
              </>
            ) : (
              'Whoever runs this Playbug has to connect Jira first.'
            )}
          </p>
        ) : null}
        <div className="flex flex-wrap items-center gap-3">
          <Button
            variant="primary"
            loading={create.isPending}
            disabled={Boolean(missing.length)}
            onClick={() => create.mutate(choices)}
          >
            {create.isPending ? null : <Ticket className="size-3.5" />}
            {draft ? `File it in ${draft.project}` : 'File it'}
          </Button>
          <span className="text-xs muted">
            {missing.length
              ? `Jira also wants ${missing.map(field => field.name).join(' and ')}.`
              : draft
                ? draft.asPerson
                  ? 'With your Jira token, so it is from you.'
                  : 'With the owner’s Jira token, and your name in it.'
                : null}
          </span>
        </div>
      </section>

      <section aria-label="The ticket" className="grid grid-shrink gap-2">
        <h3 className="text-xs font-medium muted">The ticket</h3>
        {draft ? (
          <div className="grid grid-shrink gap-3 rounded-[var(--radius-card)] border border-line bg-surface p-4">
            <h4 className="text-base font-semibold break-words" dir="auto">
              {draft.summary}
            </h4>
            <p className="flex flex-wrap gap-1.5">
              <Badge>{draft.issueType}</Badge>
              {draft.priority ? <Badge>{draft.priority}</Badge> : null}
              {draft.labels.map(label => (
                <Badge key={label}>{label}</Badge>
              ))}
            </p>
            <Wiki text={draft.description} />
            {capsule.shots.length ? (
              <p className="text-xs muted">
                {capsule.shots.length === 1 ? 'The screenshot is' : `${capsule.shots.length} screenshots are`} attached.
              </p>
            ) : null}
          </div>
        ) : preview.error ? (
          <Notice tone="warning">
            <Problem error={preview.error} />
          </Notice>
        ) : (
          <Spinner />
        )}
      </section>

      <section className="grid gap-1.5 border-t border-line pt-4">
        <Field
          label="Already filed?"
          hint={
            <>
              Links this session to a ticket that exists. The ones with no recording yet are under{' '}
              <Link to="/issues" className="text-accent underline underline-offset-2">
                Issues
              </Link>
              .
            </>
          }
        >
          <form
            className="flex gap-2"
            onSubmit={event => {
              event.preventDefault()
              if (key.trim()) link.mutate(key.trim())
            }}
          >
            <Input
              value={key}
              onChange={event => setKey(event.target.value.toUpperCase())}
              placeholder={`${project.config.jira.projectKey}-1234`}
              aria-label="Issue key"
              className="font-mono"
            />
            <Button type="submit" loading={link.isPending && link.variables === key.trim()} disabled={!key.trim()}>
              <Link2 className="size-3.5" />
              Link
            </Button>
          </form>
        </Field>
        {draft?.similar.length ? null : <Problem error={link.error} />}
      </section>
    </div>
  )
}
