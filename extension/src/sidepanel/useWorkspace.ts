import { useCallback, useEffect, useState } from 'react'
import {
  type Connection,
  type ExtensionConfig,
  readConfig,
  readConnection,
  readWorkspace,
  type Workspace,
} from '../config'

export interface WorkspaceState {
  /** Null until storage has answered, which is the only time the panel shows nothing. */
  config: ExtensionConfig | null
  workspace: Workspace | null
  connection: Connection
  /** Asks the server again. Settles once Playbug is in every open tab that is now listed. */
  refresh: () => Promise<void>
}

/** Who this is and where Playbug may record, kept in step with the worker that asks. */
export function useWorkspace(): WorkspaceState {
  const [state, setState] = useState<Omit<WorkspaceState, 'refresh'>>({
    config: null,
    workspace: null,
    connection: { state: 'ok' },
  })

  const refresh = useCallback(async () => {
    await chrome.runtime.sendMessage({ type: 'playbug:refresh' })
  }, [])

  useEffect(() => {
    let live = true
    const read = async () => {
      const [config, workspace, connection] = await Promise.all([readConfig(), readWorkspace(), readConnection()])
      if (live) setState({ config, workspace, connection })
    }
    const failed = (error: unknown) => console.warn('[playbug] could not read the extension settings:', error)
    const onChanged = (changes: Record<string, unknown>, area: string) => {
      if (area === 'local' && (changes.config || changes.workspace || changes.connection)) read().catch(failed)
    }
    chrome.storage.onChanged.addListener(onChanged)
    // Version 1 kept a copy of the Jira token in here.
    localStorage.removeItem('playbug:config')
    read().catch(failed)
    // Opening the panel is when somebody is about to need the answer to be current.
    refresh().catch(failed)
    return () => {
      live = false
      chrome.storage.onChanged.removeListener(onChanged)
    }
  }, [refresh])

  return { ...state, refresh }
}
