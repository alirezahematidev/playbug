import { type CapsuleDetail, describeJourney, isReplayable } from '@playbug/core'
import { publicUrl } from './mount'
import { stepsToText } from './timeline'

/** A session as text, for a pull request or a chat where nothing else survives. */
export function summaryToPaste(capsule: CapsuleDetail): string {
  const failed = capsule.exchanges.filter(exchange => exchange.failed || exchange.status >= 400)
  const errors = capsule.logs.filter(log => log.level === 'error')
  const journey = describeJourney(capsule.actions)
  const steps = stepsToText(capsule)
  return [
    `**${capsule.title}**`,
    capsule.note && `\n${capsule.note}`,
    capsule.expected && `\nExpected: ${capsule.expected}`,
    capsule.actual && `What happened: ${capsule.actual}`,
    `\nSession: ${publicUrl(`/c/${capsule.id}`)}`,
    // The page and not a replay link: that opens the recording for anybody who can read the channel.
    isReplayable(capsule) && `Reproduce it locally: ${publicUrl(`/c/${capsule.id}?reproduce=1`)}`,
    `\nPage: ${capsule.environment.route}`,
    // One page is what the line above already says.
    journey.length > 1 && `Pages: ${journey.join(' -> ')}`,
    capsule.environment.build && `Build: ${capsule.environment.build}`,
    `Window: ${capsule.environment.viewport.w}x${capsule.environment.viewport.h}`,
    steps && `\nSteps:\n${steps}`,
    failed.length > 0 &&
      `\nFailed requests:\n${failed
        .slice(0, 5)
        .map(call => `- ${call.method} ${call.url} -> ${call.failed ? 'no answer' : call.status}`)
        .join('\n')}`,
    errors.length > 0 &&
      `\nConsole errors:\n${errors
        .slice(0, 5)
        .map(log => `- ${log.text}`)
        .join('\n')}`,
  ]
    .filter(Boolean)
    .join('\n')
}
