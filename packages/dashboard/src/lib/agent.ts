import { here } from './mount'
import { myName } from './name'

/** Quoted for a shell, whatever somebody is called. */
const quoted = (text: string): string => `'${text.replaceAll("'", `'\\''`)}'`

/** Connects a coding agent on this computer to this Playbug. The owner needs no name in it. */
export const mcpCommand = (owner: boolean): string =>
  `claude mcp add --transport http playbug ${here('/api/mcp')}${
    owner ? '' : ` --header ${quoted(`x-playbug-name: ${encodeURIComponent(myName())}`)}`
  }`
