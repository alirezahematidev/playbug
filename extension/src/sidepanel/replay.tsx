import { TriangleAlert } from 'lucide-react'
import { Body, Foot, Notice, plural } from './bits'
import { button, cx } from './look'
import type { Agent } from './useAgent'

type ReplayState = NonNullable<Agent['state']['replay']>

/** Why a replay is suspect. */
function staleReason({ recordedBuild, currentBuild, recordedAt }: ReplayState): string {
  if (recordedBuild && currentBuild && recordedBuild !== currentBuild) {
    return `It was recorded on an older version of the app (${recordedBuild}, and this is ${currentBuild}). The bug may already be fixed.`
  }
  const days = Math.floor((Date.now() - recordedAt) / 86_400_000)
  return `It was recorded ${plural(days, 'day')} ago. The app may have moved on since.`
}

export function Replaying({ agent }: { agent: Agent }) {
  const { replay } = agent.state
  return (
    <>
      <Body>
        <div className="flex flex-col gap-1.5 pt-2">
          <p className="text-xs font-medium text-info">Replaying a recorded session</p>
          <h1 dir="auto">{replay?.title}</h1>
          <p className="muted">
            This page shows what the server said back then, not what it says now.{' '}
            {plural(replay?.served ?? 0, 'answer')} so far
            {replay?.unmatched ? `, and ${plural(replay.unmatched, 'thing')} the recording never saw` : ''}.
          </p>
        </div>
        {replay?.stale ? (
          <Notice tone="warning" icon={TriangleAlert} title="This recording is old">
            <p>{staleReason(replay)}</p>
          </Notice>
        ) : null}
      </Body>
      <Foot>
        <button
          type="button"
          onClick={() => agent.send({ type: 'exitReplay' })}
          className={cx(button('plain', 'big'), 'flex-1')}
        >
          Leave the replay
        </button>
      </Foot>
    </>
  )
}
