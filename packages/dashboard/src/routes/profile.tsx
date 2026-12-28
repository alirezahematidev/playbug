import { Bot, Laptop, User } from 'lucide-react'
import { useState } from 'react'
import { Problem } from '../components/notice'
import { useSession } from '../components/session'
import { Button, Card, CardHeader, Field, Input } from '../components/ui'
import { type Project, useJira, useProjects, useUpdateMe } from '../lib/api'
import { useDevServer } from '../lib/projects'
import { ConnectAgent } from '../settings/agent'

export function Profile() {
  const { user } = useSession()
  const jira = useJira()
  return (
    <div className="mx-auto grid max-w-3xl grid-shrink gap-5 p-4 sm:p-6">
      <header className="grid gap-1">
        <h1 className="text-xl font-semibold">Your profile</h1>
        <p className="text-sm muted">
          {user.owner ? 'Playbug runs on this computer, so this is you.' : 'This browser remembers your name.'}
        </p>
      </header>

      <Card>
        <CardHeader title="You" icon={<User className="size-3.5" />} />
        <div className="grid gap-5 p-5">
          <OneLine
            label="Name"
            hint={
              <>
                Shown on everything you report. People reach you in a comment with{' '}
                <span className="font-mono">@{user.username}</span>.
              </>
            }
            value={user.name}
            patch={name => ({ name })}
            required
          />
          {jira.data?.connection.enabled ? (
            <OneLine
              label="Your username in Jira"
              hint="Sessions given to you are then yours in Jira too, and the other way round."
              value={user.jiraUsername ?? ''}
              patch={jiraUsername => ({ jiraUsername: jiraUsername || null })}
            />
          ) : null}
        </div>
      </Card>

      <DevServers />

      <Card>
        <CardHeader
          title="Connect a coding agent"
          icon={<Bot className="size-3.5" />}
          description="Claude Code, Cursor and others can then find sessions, read what broke and write a failing test."
        />
        <div className="p-5">
          <ConnectAgent />
        </div>
      </Card>
    </div>
  )
}

function OneLine({
  label,
  hint,
  value,
  patch,
  required,
}: {
  label: string
  hint: React.ReactNode
  value: string
  patch: (value: string) => Parameters<ReturnType<typeof useUpdateMe>['mutate']>[0]
  required?: boolean
}) {
  const update = useUpdateMe()
  const [draft, setDraft] = useState(value)
  const next = draft.trim()
  return (
    <form
      className="grid gap-2"
      onSubmit={event => {
        event.preventDefault()
        update.mutate(patch(next))
      }}
    >
      <Field label={label} hint={hint}>
        <div className="flex gap-2">
          <Input value={draft} onChange={event => setDraft(event.target.value)} dir="auto" autoComplete="off" />
          <Button type="submit" loading={update.isPending} disabled={next === value || (required && !next)}>
            Save
          </Button>
        </div>
      </Field>
      <Problem error={update.error} />
    </form>
  )
}

function DevServers() {
  const { data: projects } = useProjects()
  if (!projects?.length) return null
  return (
    <Card>
      <CardHeader
        title="Your dev servers"
        icon={<Laptop className="size-3.5" />}
        description="Where each app runs on your machine. Replay links you open go there."
      />
      <div className="grid gap-4 p-5">
        {projects.map(project => (
          <DevServer key={project.id} project={project} />
        ))}
      </div>
    </Card>
  )
}

function DevServer({ project }: { project: Project }) {
  const { devServer, chosen, save, error } = useDevServer(project.id)
  const [value, setValue] = useState(chosen ? devServer : '')
  return (
    <Field label={project.name} hint={error ? <Problem error={error} /> : undefined}>
      <Input
        value={value}
        placeholder={devServer}
        onChange={event => setValue(event.target.value)}
        onBlur={() => save(value.trim())}
        inputMode="url"
        spellCheck={false}
        className="font-mono"
      />
    </Field>
  )
}
