import { setupSteps, type SetupStep } from '@playbug/core'
import { ArrowLeft, ArrowRight, Check, Loader2, PartyPopper } from 'lucide-react'
import { type ReactNode, useEffect } from 'react'
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router'
import { Notice, Problem } from '../components/notice'
import { Gate, useSession } from '../components/session'
import { Logo } from '../components/shell'
import { Button, buttonClass, Card, CardHeader, cn, Empty, Spinner } from '../components/ui'
import { type Setup as SetupState, useCapsules, useProjects, useSaveSetup, useSetup } from '../lib/api'
import { useLeaving } from '../settings/form'
import { ExtensionInstall } from '../settings/install'
import { JiraConnectionForm, TeamsForm } from '../settings/integrations'
import { ProjectForm } from '../settings/projects'
import { Inbox } from './inbox'

/** From nothing to a first recorded bug, in one go. For whoever runs this Playbug. */
export const Setup = () => (
  <Gate>
    <Guided />
  </Gate>
)

/** Whether this page has shown the setup yet. It offers itself once, and then waits to be asked. */
let offered = false

/** Nothing is recorded until there is a project, so the first time starts with making one. */
export function Home() {
  const { user } = useSession()
  const asking = user.owner && !offered
  const setup = useSetup(asking)
  if (!asking || setup.error) return <Inbox />
  if (!setup.data) return <Spinner className="min-h-dvh" />
  if (!setup.data.facts.projects && !setup.data.dismissed) return <Navigate to="/setup" replace />
  return <Inbox />
}

const words: Record<SetupStep, { short: string; about: string; title: string; body: string }> = {
  project: {
    short: 'Project',
    about: 'What Playbug records',
    title: 'Add your first project',
    body: 'A project is one app and the sites it runs on. Playbug records there and nowhere else.',
  },
  integrations: {
    short: 'Integrations',
    about: 'Teams and Jira',
    title: 'Connect Teams and Jira',
    body: 'Both are optional, and can be added later in Settings.',
  },
  extension: {
    short: 'Extension',
    about: 'Record a first bug',
    title: 'Record your first bug',
    body: 'Two things to do in your own browser. This page notices each one as it happens.',
  },
}

const steps = setupSteps

/** The page around every step: where you are on the left, one thing to do on the right. */
function Frame({
  step,
  done,
  about = {},
  onGo,
  corner,
  children,
}: {
  step: SetupStep
  done: SetupStep[]
  /** What a finished step came to, in place of what it is for. */
  about?: Partial<Record<SetupStep, string>>
  onGo: (step: SetupStep) => void
  corner: ReactNode
  children: ReactNode
}) {
  const at = steps.indexOf(step)
  return (
    <div className="min-h-dvh">
      <header className="flex h-16 items-center justify-between gap-3 border-b border-line bg-surface px-4 sm:px-6">
        <span className="flex items-center gap-2.5 font-semibold">
          <Logo />
          Set up Playbug
        </span>
        {corner}
      </header>
      <div className="mx-auto grid max-w-[62rem] grid-shrink gap-6 px-4 py-6 md:grid-cols-[13.5rem_minmax(0,1fr)] md:gap-12 md:py-10">
        <nav aria-label="Steps">
          {/* On a phone it is one line, and how far along it is. */}
          <div className="grid gap-2 md:hidden">
            <p className="text-xs muted">
              Step {at + 1} of {steps.length}
            </p>
            <div className="flex gap-1.5">
              {steps.map((entry, index) => (
                <span
                  key={entry}
                  className={cn(
                    'h-1 flex-1 rounded-full',
                    index === at ? 'bg-accent' : done.includes(entry) ? 'bg-leaf' : 'bg-line-strong',
                  )}
                />
              ))}
            </div>
          </div>
          <ol className="hidden gap-1 md:grid">
            {steps.map((entry, index) => {
              const current = entry === step
              const finished = done.includes(entry)
              const inside = (
                <>
                  <span
                    className={cn(
                      'grid size-6 shrink-0 place-items-center rounded-full border text-xs font-medium tabular-nums',
                      current
                        ? 'border-transparent bg-fill text-on-accent'
                        : finished
                          ? 'border-transparent bg-leaf-wash text-leaf'
                          : 'border-line-strong muted',
                    )}
                  >
                    {finished && !current ? <Check className="size-3.5" aria-label="Done" /> : index + 1}
                  </span>
                  <span className="grid min-w-0">
                    <span className="text-sm font-medium">{words[entry].short}</span>
                    <span className="truncate text-xs muted" dir="auto">
                      {about[entry] ?? words[entry].about}
                    </span>
                  </span>
                </>
              )
              const look = cn(
                'flex w-full items-start gap-3 rounded-[var(--radius-control)] p-2.5 text-left',
                current && 'bg-accent-wash',
              )
              return (
                <li key={entry} aria-current={current ? 'step' : undefined}>
                  {!current ? (
                    <button
                      type="button"
                      className={cn(look, 'transition-colors hover:bg-hover')}
                      onClick={() => onGo(entry)}
                    >
                      {inside}
                    </button>
                  ) : (
                    <div className={look}>{inside}</div>
                  )}
                </li>
              )
            })}
          </ol>
        </nav>
        <main className="grid min-w-0 content-start gap-6">
          <header className="grid gap-1">
            <h1 className="text-xl font-semibold sm:text-2xl">{words[step].title}</h1>
            <p className="text-sm muted">{words[step].body}</p>
          </header>
          {children}
        </main>
      </div>
    </div>
  )
}

const Footer = ({ back, children }: { back?: () => void; children: ReactNode }) => (
  <footer className="flex items-center justify-between gap-3 border-t border-line pt-5">
    {back ? (
      <Button onClick={back}>
        <ArrowLeft className="size-3.5" />
        Back
      </Button>
    ) : (
      <span />
    )}
    {children}
  </footer>
)

/** The one form in a step, submitted by the button at the foot of the page. */
const FORM = 'setup-step'

/** Can be left at any point: each step saves on its own, and this opens at the first one not done. */
function Guided() {
  const { user } = useSession()
  const [params, setParams] = useSearchParams()
  const navigate = useNavigate()
  const waiting = params.get('step') === 'extension'
  const setup = useSetup(user.owner, waiting ? 4000 : false)
  const save = useSaveSetup()
  const { data: projects } = useProjects()
  const { leave, asking } = useLeaving()

  useEffect(() => {
    offered = true
  }, [])

  if (!user.owner) return <Navigate to="/" replace />
  if (!setup.data)
    return setup.error ? <Problem error={setup.error} className="p-6" /> : <Spinner className="min-h-dvh" />

  const { done, dismissed, facts } = setup.data
  const step =
    steps.find(entry => entry === params.get('step')) ?? steps.find(entry => !done.includes(entry)) ?? 'extension'
  const index = steps.indexOf(step)
  const last = index === steps.length - 1
  const go = (to: SetupStep) => {
    setParams({ step: to })
    window.scrollTo({ top: 0 })
  }
  const finish = () =>
    save.mutate(
      { done: setupSteps.filter(entry => entry === step || done.includes(entry)), dismissed },
      { onSuccess: () => (last ? void navigate('/') : go(steps[index + 1] as SetupStep)) },
    )
  const inForm = step === 'project'

  return (
    <Frame
      step={step}
      done={done}
      about={{
        project: projects?.length ? projects.map(project => project.name).join(', ') : undefined,
        integrations:
          [facts.teams && 'Teams', facts.jira && 'Jira'].filter(Boolean).join(' and ') ||
          (done.includes('integrations') ? 'Later' : undefined),
        extension: facts.sessions ? 'Recording' : undefined,
      }}
      onGo={to => leave(() => go(to))}
      corner={
        <button type="button" className={buttonClass({ variant: 'ghost' })} onClick={() => leave(() => navigate('/'))}>
          Finish later
        </button>
      }
    >
      <Step step={step} facts={facts} onSaved={finish} />
      <Problem error={save.error} />
      <Footer back={index ? () => leave(() => go(steps[index - 1] as SetupStep)) : undefined}>
        <Button
          variant="primary"
          loading={save.isPending}
          {...(inForm ? { type: 'submit', form: FORM } : { onClick: () => leave(finish) })}
        >
          {inForm ? 'Save and continue' : last ? (facts.sessions ? 'Open the inbox' : 'Finish') : 'Continue'}
          {last || save.isPending ? null : <ArrowRight className="size-3.5" />}
        </Button>
      </Footer>
      {asking}
    </Frame>
  )
}

function Step({
  step,
  facts,
  onSaved,
}: {
  step: SetupStep
  facts: SetupState['facts']
  onSaved: () => void
}): ReactNode {
  switch (step) {
    case 'project':
      return <FirstProject onSaved={onSaved} />
    case 'integrations':
      return (
        <div className="grid grid-shrink gap-5">
          <Card>
            <CardHeader title="Microsoft Teams" description="Tell a channel about new bugs, and about fixes." />
            <div className="p-5">
              <TeamsForm />
            </div>
          </Card>
          <Card>
            <CardHeader title="Jira" description="File a session as a ticket, and keep the two in step." />
            <JiraConnectionForm />
          </Card>
          {facts.jira ? (
            <Notice>
              Now choose which Jira project gets the tickets, under{' '}
              <Link to="/settings/projects" className="text-accent underline underline-offset-2">
                Settings → Projects
              </Link>
              .
            </Notice>
          ) : null}
        </div>
      )
    case 'extension':
      return <FirstBug facts={facts} />
  }
}

function FirstProject({ onSaved }: { onSaved: () => void }) {
  const { data: projects, error } = useProjects()
  if (!projects) return error ? <Problem error={error} /> : <Spinner />
  const [first] = projects
  // No key of its own: saving a new project makes it `first`, and a form that was replaced
  // at that moment would never hear that it was saved.
  return <ProjectForm project={first} formId={FORM} onSaved={onSaved} />
}

/** Install, record. Each is ticked off by it having happened, not by a click here. */
function FirstBug({ facts: { extension, sessions } }: { facts: SetupState['facts'] }) {
  const { data: projects } = useProjects()
  const latest = useCapsules({ limit: 1 }, sessions > 0)
  const site = projects?.flatMap(project => project.sites).find(entry => !entry.pattern.includes('*'))?.pattern
  const newest = latest.data?.capsules[0]

  return (
    <ol className="grid grid-shrink gap-3">
      <Todo n={1} title="Install the extension" done={extension || sessions > 0} waiting="Waiting for it to open">
        <ExtensionInstall />
      </Todo>
      <Todo n={2} title="Record something" done={sessions > 0} waiting="Waiting for your first session" keep>
        {newest ? (
          <Empty
            icon={<PartyPopper className="size-5 text-leaf" />}
            title="Your first session is here"
            body={<span dir="auto">{newest.title}</span>}
            action={
              <Link to={`/c/${newest.id}`} className={buttonClass({ variant: 'primary' })}>
                Watch it
              </Link>
            }
          />
        ) : (
          <p className="text-xs leading-relaxed muted">
            Open{' '}
            {site ? (
              <a
                href={/^(localhost|127\.)/.test(site) ? `http://${site}` : `https://${site}`}
                target="_blank"
                rel="noreferrer"
                className="font-mono text-accent underline underline-offset-2"
              >
                {site}
              </a>
            ) : (
              'one of your project’s sites'
            )}
            , open the Playbug panel, press Record, click around, and send it.
          </p>
        )}
      </Todo>
    </ol>
  )
}

function Todo({
  n,
  title,
  done,
  waiting,
  keep,
  children,
}: {
  n: number
  title: string
  done: boolean
  waiting?: string
  /** Its content is the result, so it stays when it is done. */
  keep?: boolean
  children: ReactNode
}) {
  return (
    <li className="rounded-[var(--radius-card)] border border-line bg-surface">
      <div className="flex items-center gap-3 px-5 py-3.5">
        <span
          className={cn(
            'grid size-6 shrink-0 place-items-center rounded-full border text-xs font-medium',
            done ? 'border-transparent bg-leaf-wash text-leaf' : 'border-line-strong muted',
          )}
        >
          {done ? <Check className="size-3.5" aria-label="Done" /> : n}
        </span>
        <h2 className="flex-1 text-sm font-medium">{title}</h2>
        {!done && waiting ? (
          <span className="flex items-center gap-1.5 text-2xs muted">
            <Loader2 className="size-3 animate-spin" />
            {waiting}
          </span>
        ) : null}
      </div>
      {done && !keep ? null : <div className="border-t border-line p-5">{children}</div>}
    </li>
  )
}
