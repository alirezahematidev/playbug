import {
  type Deployment,
  environmentLabels,
  environments,
  findPlace,
  type FlagSource,
  projectConfigSchema,
  type ProjectInput,
} from '@playbug/core'
import { Check, FolderPlus, Globe, Plus, Trash2, X } from 'lucide-react'
import { type ReactNode, useId, useState } from 'react'
import { ListField } from '../components/list-field'
import { Problem } from '../components/notice'
import { Button, Card, CardHeader, CopyButton, Empty, Field, Input, Select, Spinner } from '../components/ui'
import { Confirm } from '../components/ui/confirm'
import {
  type Project,
  useAccessRequests,
  useAddSite,
  useDeleteProject,
  useDismissRequest,
  useProjects,
  useRotateUploadKey,
  useSaveProject,
  useUploadKey,
} from '../lib/api'
import { relativeTime } from '../lib/format'
import { RedactionFields } from './capture'
import { SaveButton, useUnsaved } from './form'
import { JiraMappingFields, TeamsForm } from './integrations'

const environmentOptions = environments.map(value => ({ value, label: environmentLabels[value] }))

export function ProjectsSettings() {
  const { data: projects, error } = useProjects()
  const [open, setOpen] = useState<string | null>(null)
  if (!projects) return error ? <Problem error={error} className="p-5" /> : <Spinner />

  // The only one there is needs no list to choose it from.
  const chosen = open ?? (projects.length === 1 ? (projects[0]?.id ?? null) : null)
  const project = projects.find(entry => entry.id === chosen)
  return (
    <div className="grid grid-shrink gap-5">
      <Requests projects={projects} />
      <div className="flex flex-wrap items-center gap-2">
        {projects.map(entry => (
          <Button
            key={entry.id}
            variant={entry.id === chosen ? 'primary' : 'default'}
            aria-pressed={entry.id === chosen}
            onClick={() => setOpen(entry.id)}
          >
            {entry.name}
          </Button>
        ))}
        <Button
          variant={open === 'new' ? 'primary' : 'default'}
          aria-pressed={open === 'new'}
          onClick={() => setOpen('new')}
        >
          <Plus className="size-3.5" />
          New project
        </Button>
      </div>
      {chosen === 'new' ? (
        <Card>
          <CardHeader title="New project" icon={<FolderPlus className="size-3.5" />} />
          <div className="p-5">
            <ProjectForm key="new" onSaved={saved => setOpen(saved.id)} />
          </div>
        </Card>
      ) : project ? (
        <ProjectCards key={project.id} project={project} onDeleted={() => setOpen(null)} />
      ) : (
        <Card>
          <Empty
            icon={<Globe className="size-5" />}
            title={projects.length ? 'Choose a project' : 'No project yet'}
            body="Playbug records only on the sites a project lists. Everywhere else it is not on the page at all."
          />
        </Card>
      )}
    </div>
  )
}

/** Somebody hit a bug on a site no project lists, and asked. */
function Requests({ projects }: { projects: Project[] }) {
  const { data } = useAccessRequests(true)
  if (!data?.length) return null
  return (
    <Card>
      <CardHeader title="Waiting for an answer" icon={<Globe className="size-3.5" />} />
      <ul className="grid divide-y divide-[var(--border)]">
        {data.map(request => (
          <Request key={request.id} request={request} projects={projects} />
        ))}
      </ul>
    </Card>
  )
}

function Request({
  request,
  projects,
}: {
  request: { id: string; host: string; userName: string; note: string; createdAt: number }
  projects: Project[]
}) {
  const add = useAddSite()
  const dismiss = useDismissRequest()
  const [project, setProject] = useState(projects[0]?.id ?? '')
  const [environment, setEnvironment] = useState<Deployment>('staging')
  return (
    <li className="grid gap-3 p-5">
      <p className="text-xs leading-relaxed">
        <span className="font-medium">{request.userName}</span> asks for{' '}
        <span className="font-mono font-medium break-all">{request.host}</span>{' '}
        <span className="muted">{relativeTime(request.createdAt)}</span>
        {request.note ? (
          <span dir="auto" className="block muted">
            {request.note}
          </span>
        ) : null}
      </p>
      <div className="flex flex-wrap gap-2">
        {projects.length ? (
          <>
            <Select
              value={project}
              onChange={setProject}
              aria-label="Project"
              className="w-40"
              options={projects.map(entry => ({ value: entry.id, label: entry.name }))}
            />
            <Select
              value={environment}
              onChange={setEnvironment}
              aria-label="Environment"
              className="w-36"
              options={environmentOptions}
            />
            <Button
              variant="primary"
              loading={add.isPending}
              onClick={() => add.mutate({ id: project, site: { pattern: request.host, environment } })}
            >
              Enable it
            </Button>
          </>
        ) : null}
        <Button loading={dismiss.isPending} onClick={() => dismiss.mutate(request.id)}>
          Dismiss
        </Button>
      </div>
      <Problem error={add.error ?? dismiss.error} />
    </li>
  )
}

function ProjectCards({ project, onDeleted }: { project: Project; onDeleted: () => void }) {
  const remove = useDeleteProject()
  const [deleting, setDeleting] = useState(false)
  return (
    <>
      <Card>
        <CardHeader title={project.name} icon={<Globe className="size-3.5" />} />
        <div className="p-5">
          <ProjectForm project={project} full />
        </div>
      </Card>
      <Card>
        <CardHeader title="Teams channel for this project" />
        <div className="p-5">
          <TeamsForm project={project.id} />
        </div>
      </Card>
      <UploadKey project={project} />
      <Card className="flex flex-wrap items-center justify-between gap-3 p-5">
        <p className="min-w-48 flex-1 text-xs leading-relaxed muted">
          Deleting the project stops recording on its sites. Its sessions stay, without a project.
        </p>
        <Button variant="danger" onClick={() => setDeleting(true)}>
          <Trash2 className="size-3.5" />
          Delete project
        </Button>
      </Card>
      <Confirm
        open={deleting}
        onOpenChange={setDeleting}
        title={`Delete ${project.name}?`}
        body={
          <>
            Playbug stops recording on{' '}
            {project.sites.length ? project.sites.map(site => site.pattern).join(', ') : 'its sites'}, and its upload
            key stops working. Its sessions stay in the inbox.
            <Problem error={remove.error} className="mt-2" />
          </>
        }
        action={`Delete ${project.name}`}
        pending={remove.isPending}
        onConfirm={() => remove.mutate(project.id, { onSuccess: onDeleted })}
      />
    </>
  )
}

/** What an app with the recorder built in sends its sessions with. */
function UploadKey({ project }: { project: Project }) {
  const key = useUploadKey(project.id)
  const rotate = useRotateUploadKey()
  const [asking, setAsking] = useState(false)
  return (
    <Card>
      <CardHeader
        title="Upload key"
        description="For an app that carries the recorder itself. It can only send sessions, and only from this project’s sites, so it is safe in a page."
      />
      <div className="grid gap-3 p-5">
        <code className="min-h-9 rounded-[var(--radius-control)] bg-[var(--surface-sunken)] px-3 py-2 font-mono text-xs break-all">
          {key.isLoading ? '…' : (key.data ?? 'None yet')}
        </code>
        <Problem error={key.error ?? rotate.error} />
        <div className="flex flex-wrap gap-2">
          {key.data ? <CopyButton value={key.data} label="Copy key" size="md" variant="default" /> : null}
          <Button loading={rotate.isPending} onClick={() => (key.data ? setAsking(true) : rotate.mutate(project.id))}>
            {key.data ? 'Replace it' : 'Make one'}
          </Button>
        </div>
      </div>
      <Confirm
        open={asking}
        onOpenChange={setAsking}
        title="Replace the upload key?"
        body="Every app that uses the old key stops sending sessions until it is deployed with the new one."
        action="Replace the key"
        pending={rotate.isPending}
        onConfirm={() => rotate.mutate(project.id, { onSettled: () => setAsking(false) })}
      />
    </Card>
  )
}

interface SiteRow {
  id: number
  pattern: string
  environment: Deployment
}

/** The next free row id. Rows are edited in place, so an index would move focus on a delete. */
const nextId = (rows: { id: number }[]): number => Math.max(0, ...rows.map(row => row.id)) + 1

/** A key somebody would have typed: "Demo shop" is DEMOSHOP. */
const keyFrom = (name: string): string =>
  name
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .replace(/^[0-9]+/, '')
    .slice(0, 10)

export function ProjectForm({
  project,
  onSaved,
  full = false,
  formId,
}: {
  project?: Project
  /** The button is somewhere else on the page, and submits the form by this id. */
  formId?: string
  onSaved?: (project: Project) => void
  /** Everything a project has. Without it, what a new one needs before the first bug. */
  full?: boolean
}) {
  const save = useSaveProject()
  const { data: projects } = useProjects()
  const [name, setName] = useState(project?.name ?? '')
  const [key, setKey] = useState(project?.key ?? '')
  const [sites, setSites] = useState<SiteRow[]>(() =>
    project?.sites.length
      ? project.sites.map((site, id) => ({ ...site, id }))
      : [{ id: 0, pattern: '', environment: 'staging' }],
  )
  const [config, setConfig] = useState(() => project?.config ?? projectConfigSchema.parse({}))

  const input: ProjectInput = {
    name: name.trim(),
    key: key.trim() || keyFrom(name),
    sites: sites.filter(site => site.pattern.trim()).map(({ pattern, environment }) => ({ pattern, environment })),
    config,
  }
  const dirty = project
    ? JSON.stringify(input) !==
      JSON.stringify({ name: project.name, key: project.key, sites: project.sites, config: project.config })
    : Boolean(input.name)
  useUnsaved(dirty)

  return (
    <form
      id={formId}
      className="grid gap-5"
      onSubmit={event => {
        event.preventDefault()
        if (project && !dirty) return onSaved?.(project)
        save.mutate(
          { id: project?.id, input },
          {
            onSuccess: saved => {
              // The server tidies what was typed: a pasted address comes back as its host.
              setSites(saved.sites.map((site, id) => ({ ...site, id })))
              setKey(saved.key)
              setConfig(saved.config)
              onSaved?.(saved)
            },
          },
        )
      }}
    >
      <div className="grid gap-4 sm:grid-cols-[1fr_9rem]">
        <Field label="Name">
          <Input value={name} onChange={event => setName(event.target.value)} maxLength={80} dir="auto" />
        </Field>
        <Field label="Key" hint="2 to 10 letters.">
          <Input
            value={key}
            onChange={event => setKey(event.target.value.toUpperCase())}
            placeholder={keyFrom(name) || 'SHOP'}
            maxLength={10}
            spellCheck={false}
            className="font-mono"
          />
        </Field>
      </div>

      <Sites
        rows={sites}
        onChange={setSites}
        project={input}
        others={(projects ?? []).filter(entry => entry.id !== project?.id)}
      />

      <div className="grid gap-4 sm:grid-cols-2">
        <ListField
          label="Areas"
          hint="Parts of the app, one per line. QA picks one when reporting."
          value={config.areas}
          onChange={areas => setConfig({ ...config, areas })}
          placeholder={'Checkout\nSearch'}
        />
        <ListField
          label="Never record these addresses"
          hint="One per line, added to the workspace’s list."
          value={config.ignoreUrls}
          onChange={ignoreUrls => setConfig({ ...config, ignoreUrls })}
          placeholder="google-analytics.com"
        />
      </div>

      {full ? (
        <>
          <Group title="Jira">
            <JiraMappingFields value={config.jira} onChange={jira => setConfig({ ...config, jira })} />
          </Group>
          <Group title="Removed before sending">
            <RedactionFields
              value={config.redaction}
              onChange={redaction => setConfig({ ...config, redaction })}
              scope="on this project"
            />
          </Group>
          <Group title="Recorded with every session">
            <Flags value={config.flags} onChange={flags => setConfig({ ...config, flags })} />
          </Group>
        </>
      ) : null}

      <Problem error={save.error} />
      {formId ? null : (
        <SaveButton
          dirty={dirty}
          pending={save.isPending}
          saved={save.isSuccess}
          label={project ? 'Save changes' : 'Create project'}
        />
      )}
    </form>
  )
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="grid gap-4 border-t border-[var(--border)] pt-5">
      <h3 className="eyebrow">{title}</h3>
      {children}
    </section>
  )
}

function Sites({
  rows,
  onChange,
  project,
  others,
}: {
  rows: SiteRow[]
  onChange: (rows: SiteRow[]) => void
  project: ProjectInput
  others: Project[]
}) {
  const [url, setUrl] = useState('')
  const testId = useId()
  // The rows being edited, saved or not, by the same rule the extension and server use.
  const address = /^[a-z]+:\/\//i.test(url.trim()) ? url.trim() : `https://${url.trim()}`
  const place = url.trim() ? findPlace([project, ...others], address) : null

  return (
    <fieldset className="grid gap-2">
      <legend className="mb-1.5 text-xs font-medium">Sites</legend>
      <p className="text-2xs muted">
        Playbug records only here. Use a host such as <span className="font-mono">staging.shop.com</span>, or{' '}
        <span className="font-mono">*.shop.com</span> for everything under it.
      </p>
      {rows.map((row, index) => (
        <div key={row.id} className="flex flex-wrap gap-2">
          <Input
            aria-label={`Site ${index + 1}`}
            value={row.pattern}
            onChange={event =>
              onChange(rows.map(other => (other.id === row.id ? { ...other, pattern: event.target.value } : other)))
            }
            placeholder="staging.shop.com"
            inputMode="url"
            autoCapitalize="none"
            spellCheck={false}
            className="min-w-40 flex-1 font-mono"
          />
          <Select
            aria-label={`Environment of site ${index + 1}`}
            value={row.environment}
            onChange={environment =>
              onChange(rows.map(other => (other.id === row.id ? { ...other, environment } : other)))
            }
            className="w-32"
            options={environmentOptions}
          />
          <Button
            size="icon"
            variant="ghost"
            className="size-9"
            aria-label={`Remove site ${index + 1}`}
            onClick={() => onChange(rows.filter(other => other.id !== row.id))}
          >
            <X className="size-3.5" />
          </Button>
        </div>
      ))}
      <div>
        <Button
          size="sm"
          onClick={() => onChange([...rows, { id: nextId(rows), pattern: '', environment: 'staging' }])}
        >
          <Plus className="size-3.5" />
          Add a site
        </Button>
      </div>

      <div className="mt-2 grid gap-1.5">
        <label htmlFor={testId} className="text-xs font-medium">
          Try an address
        </label>
        <Input
          id={testId}
          value={url}
          onChange={event => setUrl(event.target.value)}
          placeholder="https://staging.shop.com/cart"
          inputMode="url"
          spellCheck={false}
          className="font-mono"
        />
        <p role="status" className="min-h-[1.0625rem] text-2xs">
          {!url.trim() ? (
            <span className="muted">Paste a page to see whether Playbug would record it.</span>
          ) : place ? (
            <span className="inline-flex items-center gap-1 text-leaf">
              <Check className="size-3" />
              {place.project === project ? project.name || 'This project' : place.project.name} ·{' '}
              {environmentLabels[place.site.environment]}
            </span>
          ) : (
            <span className="text-warning">No site covers this, so Playbug would not be on the page.</span>
          )}
        </p>
      </div>
    </fieldset>
  )
}

const flagPlaces = [
  { value: 'meta' as const, label: 'A <meta> tag' },
  { value: 'global' as const, label: 'A window variable' },
  { value: 'cookie' as const, label: 'A cookie' },
  { value: 'localStorage' as const, label: 'localStorage' },
]

/** A build id, a feature flag, an experiment: whatever says which version of the app this was. */
function Flags({ value, onChange }: { value: FlagSource[]; onChange: (value: FlagSource[]) => void }) {
  const update = (index: number, patch: Partial<FlagSource>) =>
    onChange(value.map((flag, at) => (at === index ? { ...flag, ...patch } : flag)))
  return (
    <div className="grid gap-2">
      <p className="text-2xs muted">Values your app keeps in the page, such as a feature flag or an experiment.</p>
      {value.map((flag, index) => (
        // oxlint-disable-next-line react/no-array-index-key -- a flag has no id of its own, and its name is what is being typed.
        <div key={index} className="grid gap-2 sm:grid-cols-[1fr_10rem_1fr_auto]">
          <Input
            aria-label={`Name of value ${index + 1}`}
            value={flag.name}
            onChange={event => update(index, { name: event.target.value })}
            placeholder="new-checkout"
          />
          <Select
            aria-label={`Where value ${index + 1} is kept`}
            value={flag.from}
            onChange={from => update(index, { from })}
            className="w-full"
            options={flagPlaces}
          />
          <Input
            aria-label={`Key of value ${index + 1}`}
            value={flag.key}
            onChange={event => update(index, { key: event.target.value })}
            placeholder="flags.newCheckout"
            spellCheck={false}
            className="font-mono"
          />
          <Button
            size="icon"
            variant="ghost"
            className="size-9"
            aria-label={`Remove value ${index + 1}`}
            onClick={() => onChange(value.filter((_, at) => at !== index))}
          >
            <X className="size-3.5" />
          </Button>
        </div>
      ))}
      <div>
        <Button size="sm" onClick={() => onChange([...value, { name: '', from: 'global', key: '' }])}>
          <Plus className="size-3.5" />
          Add a value
        </Button>
      </div>
    </div>
  )
}
