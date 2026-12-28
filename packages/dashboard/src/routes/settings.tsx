import {
  Activity,
  FolderKanban,
  MessageSquare,
  Plug,
  Puzzle,
  ShieldCheck,
  Sliders,
  Ticket,
  Users,
  Video,
} from 'lucide-react'
import type { ReactNode } from 'react'
import { Navigate, useNavigate, useParams } from 'react-router'
import { useSession } from '../components/session'
import { Card, CardHeader, cn, Tabs } from '../components/ui'
import { ActivityLog } from '../settings/activity'
import { CaptureForm, RedactionForm } from '../settings/capture'
import { useLeaving } from '../settings/form'
import { InstallSettings } from '../settings/install'
import { JiraConnectionForm, TeamsEvents, TeamsForm } from '../settings/integrations'
import { PeopleSettings } from '../settings/people'
import { ProjectsSettings } from '../settings/projects'
import { WorkspaceSettings } from '../settings/workspace'

const icon = 'size-4'
const sections = [
  { id: 'workspace', label: 'Workspace', icon: <Sliders className={icon} /> },
  { id: 'projects', label: 'Projects', icon: <FolderKanban className={icon} /> },
  { id: 'people', label: 'People', icon: <Users className={icon} /> },
  { id: 'integrations', label: 'Integrations', icon: <Plug className={icon} /> },
  { id: 'capture', label: 'Recording', icon: <Video className={icon} /> },
  { id: 'install', label: 'Install', icon: <Puzzle className={icon} /> },
  { id: 'activity', label: 'Activity', icon: <Activity className={icon} /> },
] as const
type SectionId = (typeof sections)[number]['id']

export function SettingsView() {
  const { user } = useSession()
  const { section } = useParams()
  const { leave, asking } = useLeaving()
  const navigate = useNavigate()
  // Everything but installing is the owner's to change, and a form that only refuses is a trap.
  const offered = user.owner ? sections : sections.filter(entry => entry.id === 'install')
  const current = offered.find(entry => entry.id === section)?.id
  if (!current) return <Navigate to={`/settings/${offered[0]?.id}`} replace />

  const go = (id: SectionId) => leave(() => void navigate(`/settings/${id}`))
  return (
    <div className={cn('min-h-dvh', offered.length > 1 && 'lg:grid lg:grid-cols-[12.5rem_minmax(0,1fr)]')}>
      {offered.length > 1 ? (
        <>
          <aside className="hidden border-r border-line lg:block">
            <nav aria-label="Settings" className="sticky top-0 grid gap-0.5 p-3 pt-5">
              <h1 className="px-2.5 pb-3 text-xl font-semibold">Settings</h1>
              {offered.map(entry => (
                <button
                  key={entry.id}
                  type="button"
                  onClick={() => go(entry.id)}
                  aria-current={entry.id === current ? 'page' : undefined}
                  className={cn(
                    'flex h-9 items-center gap-3 rounded-[var(--radius-control)] px-2.5 text-sm transition-colors',
                    entry.id === current
                      ? 'bg-accent-wash font-medium text-accent'
                      : 'muted hover:bg-hover hover:text-fg',
                  )}
                >
                  {entry.icon}
                  {entry.label}
                </button>
              ))}
            </nav>
          </aside>
          <div className="sticky top-0 z-20 bg-canvas pt-4 lg:hidden">
            <p className="px-4 pb-1 text-xl font-semibold">Settings</p>
            <Tabs tabs={offered.map(({ id, label }) => ({ id, label }))} value={current} onChange={go} />
          </div>
        </>
      ) : null}
      <div className="mx-auto grid w-full max-w-3xl grid-shrink content-start gap-5 p-4 sm:p-6">
        <h2 className="text-lg font-semibold">{offered.find(entry => entry.id === current)?.label}</h2>
        {content[current]}
      </div>
      {asking}
    </div>
  )
}

const content: Record<SectionId, ReactNode> = {
  workspace: (
    <Card>
      <WorkspaceSettings />
    </Card>
  ),
  projects: <ProjectsSettings />,
  people: <PeopleSettings />,
  integrations: (
    <>
      <Card>
        <CardHeader
          title="Jira"
          icon={<Ticket className={icon} />}
          description="Which project a ticket goes to is set on each Playbug project."
        />
        <JiraConnectionForm />
      </Card>
      <Card>
        <CardHeader title="Microsoft Teams" icon={<MessageSquare className={icon} />} />
        <div className="p-5">
          <TeamsForm />
        </div>
        <div className="border-t border-[var(--border)]">
          <TeamsEvents />
        </div>
      </Card>
    </>
  ),
  capture: (
    <>
      <Card>
        <CardHeader title="What is recorded" icon={<Video className={icon} />} />
        <CaptureForm />
      </Card>
      <Card>
        <CardHeader title="What is removed" icon={<ShieldCheck className={icon} />} />
        <RedactionForm />
      </Card>
    </>
  ),
  install: <InstallSettings />,
  activity: (
    <Card>
      <ActivityLog />
    </Card>
  ),
}
