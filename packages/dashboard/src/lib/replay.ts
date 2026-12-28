import type { AnswerChange, CapsuleDetail } from '@playbug/core'
import { useRef } from 'react'
import { useCreateReplayLink } from './api'
import { replayUrl } from './format'

/**
 * The link that reproduces a session on somebody's dev server.
 *
 * Its token opens this one session and nothing else, because it is read from another
 * origin where no cookie follows. So it is made when somebody asks and not when the page
 * is drawn, and asking again in the same visit hands back the same one. Answers edited
 * for the replay are part of what the link opens, so editing one more makes another link.
 */
export function useReplayLink(capsule: CapsuleDetail) {
  const create = useCreateReplayLink(capsule.id)
  const made = useRef<{ token: string; asked: string; expiresAt: number } | null>(null)
  return {
    make: async (devServer: string, hours: number, changes: AnswerChange[] = []): Promise<string> => {
      const asked = JSON.stringify({ hours, changes })
      const kept = made.current
      if (!kept || kept.asked !== asked || kept.expiresAt < Date.now() + 60_000) {
        const { token, expiresAt } = await create.mutateAsync({ hours, changes })
        made.current = { token, asked, expiresAt }
      }
      return replayUrl(devServer, capsule.environment.route, made.current?.token ?? '')
    },
    /** After revoking, the one kept here may be the one that stopped working. */
    forget: () => {
      made.current = null
    },
    pending: create.isPending,
    error: create.error,
  }
}
