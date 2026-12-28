import type { CapsuleDetail } from '@playbug/core'
import { Clock, ExternalLink, Link2Off, RefreshCw, Ticket, Workflow } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router'
import { Notice, Problem } from '../components/notice'
import { useSession } from '../components/session'
import { Badge, Button, Card, CardHeader, DropdownMenu, Empty, Spinner } from '../components/ui'
import {
  fetchTransitions,
  useCancelTicket,
  useFileTicket,
  useJira,
  useLinkJira,
  useProjects,
  useSyncJira,
  useTransitionIssue,
  useUnlinkJira,
} from '../lib/api'
import { relativeTime } from '../lib/format'
import { FileTicket } from './file-ticket'

/** Shown whichever half of the panel is up: a link can land and the comment about it still be refused. */
function JiraNotice({ text }: { text: string | null | undefined }) {
  return text ? <Notice tone="warning">{text}</Notice> : null
}

export function JiraPanel({ capsule }: { capsule: CapsuleDetail }) {
  const { user } = useSession()
  const jira = useJira()
  const { data: projects } = useProjects()
  const project = projects?.find(entry => entry.id === capsule.projectId)
  const mapping = project?.config.jira
  const create = useFileTicket(capsule.id)
  const cancel = useCancelTicket(capsule.id)
  const sync = useSyncJira(capsule.id)
  const link = useLinkJira(capsule.id)
  const unlink = useUnlinkJira(capsule.id)
  const transition = useTransitionIssue(capsule.projectId ?? '')
  // Loaded when the menu is opened, not with the panel: it is a round trip to
  // Jira per session opened, and most of them are read rather than moved.
  const [transitions, setTransitions] = useState<{ id: string; name: string; to: string }[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)

  const loadTransitions = async () => {
    setLoadError(null)
    await fetchTransitions(capsule.projectId ?? '', capsule.jira?.key ?? '').then(setTransitions, (error: Error) =>
      setLoadError(error.message),
    )
  }

  /**
   * Move it, then sync. `useTransitionIssue` invalidates the issue list, which
   * this panel is not — the status shown here is the copy stored on the capsule,
   * and the sync is also what closes the session when the new status is one of
   * the done states. Without it the badge keeps the old status until somebody
   * presses Sync by hand.
   */
  const moveTo = (id: string) =>
    transition.mutate(
      { key: capsule.jira?.key ?? '', id },
      {
        onSuccess: () => {
          // Where it can go next depends on where it is now.
          setTransitions(null)
          sync.mutate(undefined)
        },
      },
    )

  if (!capsule.jira && !capsule.pendingTicket) {
    if (jira.error) return <Problem error={jira.error} className="p-5" />
    if (!jira.data || !projects) return <Spinner />
    const missing = !jira.data.connection.enabled
      ? { title: 'Jira is not connected', to: '/settings/integrations' }
      : !project
        ? { title: 'This session has no project', to: '/settings/projects' }
        : !mapping?.projectKey
          ? { title: `${project.name} has no Jira project`, to: '/settings/projects' }
          : null
    if (missing) {
      return (
        <Empty
          icon={<Ticket className="size-5" />}
          title={missing.title}
          body={
            user.owner ? (
              <>
                Set it up in{' '}
                <Link to={missing.to} className="text-[var(--accent)] underline underline-offset-2">
                  Settings
                </Link>
                , and a session becomes a ticket in one click.
              </>
            ) : (
              'Whoever runs this Playbug can set it up. A session then becomes a ticket in one click.'
            )
          }
        />
      )
    }
  }

  if (capsule.pendingTicket) {
    return (
      <div className="grid gap-4 p-4">
        <Card>
          <CardHeader title="Waiting for Jira" icon={<Clock className="size-3.5" />} />
          <div className="grid gap-3 p-4">
            <p className="text-xs leading-relaxed">
              The ticket is not filed yet. Playbug keeps trying, and nothing here is lost in the meantime.
              {capsule.pendingTicket.attempts > 1 ? ` Tried ${capsule.pendingTicket.attempts} times.` : ''}
            </p>
            {capsule.pendingTicket.error ? <Notice tone="warning">{capsule.pendingTicket.error}</Notice> : null}
            <Problem error={create.error ?? cancel.error} />
            <div className="flex flex-wrap gap-2">
              <Button variant="primary" loading={create.isPending} onClick={() => create.mutate({})}>
                Try now
              </Button>
              <Button loading={cancel.isPending} onClick={() => cancel.mutate(undefined)}>
                Stop trying
              </Button>
            </div>
          </div>
        </Card>
      </div>
    )
  }

  if (capsule.jira) {
    return (
      <div className="grid gap-4 p-4">
        <Card>
          <CardHeader
            title="Linked issue"
            icon={<Ticket className="size-3.5" />}
            action={
              <div className="flex items-center gap-1">
                {/* Triage without leaving the session: the whole reason someone is
                    on this page is that they have just read the recording, and
                    moving the ticket was a trip to the Issues tab and back. */}
                <DropdownMenu
                  onOpen={() => void loadTransitions()}
                  trigger={
                    <Button size="sm" variant="ghost" loading={transition.isPending}>
                      <Workflow className="size-3.5" />
                      Move
                    </Button>
                  }
                  items={
                    transitions?.length
                      ? transitions.map(t => ({
                          label: `Move to ${t.to}`,
                          icon: <Workflow className="size-3.5" />,
                          disabled: t.to === capsule.jira?.status,
                          onSelect: () => moveTo(t.id),
                        }))
                      : [
                          {
                            // Two different answers, and an empty popup gives
                            // neither: Jira refusing the list and a workflow with
                            // nowhere to go from here are not the same problem.
                            label: loadError ?? (transitions ? 'No transitions from here' : 'Asking Jira…'),
                            disabled: true,
                            onSelect: () => {},
                          },
                        ]
                  }
                />
                <Button size="sm" variant="ghost" onClick={() => sync.mutate(undefined)} loading={sync.isPending}>
                  <RefreshCw className="size-3.5" />
                  Sync
                </Button>
                <Button size="sm" variant="ghost" onClick={() => unlink.mutate(undefined)} loading={unlink.isPending}>
                  <Link2Off className="size-3.5" />
                  Unlink
                </Button>
              </div>
            }
          />
          <div className="grid gap-3 p-4">
            <div className="flex flex-wrap items-center gap-2">
              <a
                href={capsule.jira.url}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 font-mono text-sm text-[var(--accent)] underline underline-offset-2"
              >
                {capsule.jira.key}
                <ExternalLink className="size-3.5" />
              </a>
              {capsule.jira.status ? <Badge>{capsule.jira.status}</Badge> : null}
            </div>
            <p className="text-[11px] muted">
              Last synced {relativeTime(capsule.jira.syncedAt)}. The two follow each other: marking either one fixed
              marks the other.
            </p>
            <JiraNotice text={link.data?.jiraNotice} />
            <Problem error={transition.error ?? unlink.error} />
            {sync.error ? (
              <div className="grid gap-2 rounded-[var(--radius-control)] border border-warning/30 bg-warning-wash p-3">
                <p className="text-xs text-warning">{(sync.error as Error).message}</p>
                <div>
                  <Button size="sm" onClick={() => unlink.mutate(undefined)} loading={unlink.isPending}>
                    <Link2Off className="size-3.5" />
                    Detach it from this session
                  </Button>
                </div>
              </div>
            ) : null}
          </div>
        </Card>
      </div>
    )
  }

  return project ? <FileTicket capsule={capsule} project={project} /> : null
}
