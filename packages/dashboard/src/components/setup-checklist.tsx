import type { SetupStep } from '@playbug/core'
import { X } from 'lucide-react'
import { Link } from 'react-router'
import { type Setup, useSaveSetup, useSetup } from '../lib/api'
import { Problem } from './notice'
import { useSession } from './session'
import { Button } from './ui'

/** What is really there, whoever did it and wherever, rather than which steps were clicked through. */
const items: { step: SetupStep; label: string; optional?: boolean; there: (facts: Setup['facts']) => boolean }[] = [
  { step: 'project', label: 'Add a project and its sites', there: facts => facts.projects > 0 && facts.sites > 0 },
  { step: 'integrations', label: 'Connect Jira or Teams', optional: true, there: facts => facts.jira || facts.teams },
  { step: 'extension', label: 'Record your first session', there: facts => facts.sessions > 0 },
]

/** Pinned to the inbox until Playbug works, or its owner has seen enough of it. */
export function SetupChecklist() {
  const { user } = useSession()
  const { data } = useSetup(user.owner)
  const save = useSaveSetup()
  if (!data || data.dismissed) return null
  const left = items.filter(item => !item.there(data.facts) && !(item.optional && data.done.includes(item.step)))
  if (!left.length) return null

  return (
    <section
      aria-label="Finish setting up"
      className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-[var(--radius-card)] border border-line bg-surface py-2 pr-2 pl-4 text-sm"
    >
      <span className="font-medium">
        Finish setting up{' '}
        <span className="font-normal muted tabular-nums">
          {items.length - left.length} of {items.length}
        </span>
      </span>
      <ul className="flex min-w-0 flex-1 flex-wrap gap-x-4 gap-y-1">
        {left.map(item => (
          <li key={item.step}>
            <Link to={`/setup?step=${item.step}`} className="text-accent underline-offset-2 hover:underline">
              {item.label}
            </Link>
          </li>
        ))}
      </ul>
      <Button
        size="icon"
        variant="ghost"
        aria-label="Hide the setup checklist"
        disabled={save.isPending}
        onClick={() => save.mutate({ done: data.done, dismissed: true })}
      >
        <X className="size-3.5" />
      </Button>
      <Problem error={save.error} className="w-full pb-1" />
    </section>
  )
}
