import { Code } from '../components/code'
import { useSession } from '../components/session'
import { mcpCommand } from '../lib/agent'

/** Lets a coding agent read sessions, and comment on them as whoever it works for. */
export function ConnectAgent() {
  const { user } = useSession()
  return (
    <div className="grid grid-shrink gap-2">
      <p className="text-xs font-medium">Once, connect it</p>
      <Code code={mcpCommand(user.owner)} lang="bash" copy />
    </div>
  )
}
