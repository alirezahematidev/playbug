import { environmentLabels, severities, type Severity, severityLabels } from '@playbug/core'
import { BarChart3, Bug, Gauge, ServerOff, ShieldAlert, Wifi } from 'lucide-react'
import { type ReactNode, useState } from 'react'
import { type Bar, Bars, type Column, Columns, Portion, Stat } from '../components/chart'
import { ProjectSelect } from '../components/project-select'
import { Button, Card, CardHeader, cn, Empty, Select, Spinner } from '../components/ui'
import { type Metrics, messageOf, useMetrics } from '../lib/api'
import { span } from '../lib/format'
import { useChosenProject } from '../lib/projects'

const WINDOWS = [
  { value: '7', label: 'Last 7 days' },
  { value: '30', label: 'Last 30 days' },
  { value: '90', label: 'Last 90 days' },
]

const s = (count: number): string => (count === 1 ? '' : 's')
const sessions = (count: number): string => `${count} session${s(count)}`

/** How the team is doing, from what was reported here. Whatever has nothing under it says so. */
export function MetricsView() {
  const { projects, project, choose } = useChosenProject()
  const [days, setDays] = useState('30')
  const { data, isFetching, error, refetch } = useMetrics(project?.id, Number(days))

  return (
    <div className="mx-auto grid max-w-6xl grid-shrink gap-5 p-4 sm:p-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="grid gap-1">
          <h1 className="text-xl font-semibold">Metrics</h1>
          <p className="text-sm muted">What was reported, how long it took to fix, and what breaks most.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <ProjectSelect projects={projects} value={project?.id} onChange={choose} className="w-40" />
          <Select value={days} onChange={setDays} options={WINDOWS} aria-label="Period" className="w-36" />
        </div>
      </header>

      {data ? (
        <div className={cn('grid grid-shrink gap-5 transition-opacity', isFetching && 'opacity-60')}>
          <Summary metrics={data} />
          <Reported metrics={data} />
          <div className="grid grid-shrink gap-5 lg:grid-cols-2">
            <Card>
              <CardHeader title="Requests that fail most" icon={<Wifi className="size-3.5" />} />
              <Ranking
                empty="No recorded request failed in this period."
                bars={data.topRequests.map(entry => ({
                  label: `${entry.method} ${entry.path}`,
                  value: entry.sessions,
                  hint: `${entry.method} ${entry.path} answered ${entry.status || 'nothing'} in ${sessions(entry.sessions)}`,
                  text: `${entry.status || 'no answer'} · ${entry.sessions}`,
                }))}
              />
            </Card>
            <Card>
              <CardHeader title="Errors seen most" icon={<Bug className="size-3.5" />} />
              <Ranking
                empty="No recorded session had a console error in this period."
                bars={data.topErrors.map(entry => ({
                  label: entry.text,
                  value: entry.sessions,
                  hint: `${entry.text} (${sessions(entry.sessions)})`,
                  text: String(entry.sessions),
                }))}
              />
            </Card>
          </div>
          <FoundWhere metrics={data} />
        </div>
      ) : error ? (
        <Card>
          <Empty
            icon={<ServerOff className="size-5" />}
            title="The numbers did not load"
            body={messageOf(error)}
            action={
              <Button loading={isFetching} onClick={() => void refetch()}>
                Try again
              </Button>
            }
          />
        </Card>
      ) : (
        <Spinner />
      )}
    </div>
  )
}

function Summary({ metrics }: { metrics: Metrics }) {
  const { total, open, openToFixed, fixedToVerified } = metrics
  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      <Stat label="Reported" value={String(total)} hint={`in ${metrics.days} days`} />
      <Stat label="Open now" value={String(open)} hint="whenever it was reported" />
      <Stat
        label="Report to fix"
        value={openToFixed.medianMs === null ? '—' : span(openToFixed.medianMs)}
        hint={openToFixed.count ? `median of ${openToFixed.count}` : 'nothing was fixed yet'}
      />
      <Stat
        label="Fix to verified"
        value={fixedToVerified.medianMs === null ? '—' : span(fixedToVerified.medianMs)}
        hint={fixedToVerified.count ? `median of ${fixedToVerified.count}` : 'nothing was verified yet'}
      />
    </div>
  )
}

const dayLabel = (day: string): string =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' })

/** Days while they fit, weeks once they do not: ninety columns are ninety slivers. */
function columnsOf({ perDay }: Metrics): Column[] {
  const size = perDay.length > 31 ? 7 : 1
  const columns: Column[] = []
  // Counted back from today, so the group that comes out short is the oldest.
  for (let end = perDay.length; end > 0; end -= size) {
    const group = perDay.slice(Math.max(0, end - size), end)
    const [first] = group
    if (!first) continue
    const total = group.reduce((sum, day) => sum + day.total, 0)
    const split = severities
      .map((severity: Severity) => ({
        severity,
        count: group.reduce((sum, day) => sum + day.bySeverity[severity], 0),
      }))
      .filter(entry => entry.count)
      .map(entry => `${entry.count} ${severityLabels[entry.severity].toLowerCase()}`)
    const when = size === 1 ? dayLabel(first.day) : `Week from ${dayLabel(first.day)}`
    columns.unshift({
      label: dayLabel(first.day),
      value: total,
      hint: `${when}: ${sessions(total)}${split.length ? ` (${split.join(', ')})` : ''}`,
    })
  }
  return columns
}

function Reported({ metrics }: { metrics: Metrics }) {
  return (
    <Card>
      <CardHeader title="Reported over time" icon={<BarChart3 className="size-3.5" />} />
      {metrics.total ? (
        <div className="p-5">
          <Columns data={columnsOf(metrics)} format={String} />
        </div>
      ) : (
        <Nothing icon={<BarChart3 className="size-4" />}>Nothing was reported in this period.</Nothing>
      )}
    </Card>
  )
}

function Ranking({ bars, empty }: { bars: Bar[]; empty: string }) {
  return bars.length ? (
    <div className="p-5">
      <Bars data={bars} />
    </div>
  ) : (
    <Nothing icon={<Gauge className="size-4" />}>{empty}</Nothing>
  )
}

function FoundWhere({ metrics }: { metrics: Metrics }) {
  const { byDeployment, escapeRate } = metrics
  const placed = byDeployment.filter(entry => entry.deployment !== null)
  const total = placed.reduce((sum, entry) => sum + entry.sessions, 0)
  const production = placed.find(entry => entry.deployment === 'production')?.sessions ?? 0
  return (
    <Card>
      <CardHeader
        title="Where bugs were found"
        icon={<ShieldAlert className="size-3.5" />}
        description="A bug found in production is one that got past everything before it."
      />
      {escapeRate === null ? (
        <Nothing icon={<ShieldAlert className="size-4" />}>No session in this period belongs to a project.</Nothing>
      ) : (
        <div className="grid grid-shrink gap-5 p-5 md:grid-cols-[14rem_minmax(0,1fr)]">
          <div className="grid content-start gap-2">
            <p className="text-2xl font-semibold tabular-nums">{Math.round(escapeRate * 100)}%</p>
            <Portion value={production} total={total} hint={`${production} of ${sessions(total)} in production`} />
            <p className="text-2xs muted">reached production</p>
          </div>
          <Bars
            data={placed.map(entry => ({
              label: entry.deployment ? environmentLabels[entry.deployment] : '',
              value: entry.sessions,
              hint: sessions(entry.sessions),
              text: String(entry.sessions),
            }))}
          />
        </div>
      )}
    </Card>
  )
}

function Nothing({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <div className="flex items-start gap-2.5 px-5 py-6 text-xs leading-relaxed muted">
      <span className="mt-px shrink-0 subtle">{icon}</span>
      <p>{children}</p>
    </div>
  )
}
