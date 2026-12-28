import { type JiraMapping, type JiraSettings, jiraMappingSchema } from '@playbug/core'
import type { Store } from './db.js'
import type { Project } from './projects.js'
import { hostOf, type Vault } from './vault.js'

const NO_MAPPING: JiraMapping = jiraMappingSchema.parse({})

/** Everything one Jira call needs: the connection, the project's mapping, and the token. */
export class JiraAccess {
  constructor(
    private store: Store,
    private vault: Vault,
  ) {}

  async for(project: Project | null): Promise<JiraSettings> {
    const { jira } = await this.store.settings()
    const host = hostOf(jira.baseUrl)
    return {
      ...jira,
      ...(project?.config.jira ?? NO_MAPPING),
      // Asked for by host: a token saved for one Jira is never sent to another.
      apiToken: (host && (await this.vault.read('workspace', 'jira', host))) || '',
    }
  }
}
