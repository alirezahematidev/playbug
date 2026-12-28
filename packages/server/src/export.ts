import { once } from 'node:events'
import { createWriteStream } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { gzipSync } from 'node:zlib'
import type { Services } from './services.js'

/**
 * Everything a person would miss, as files anybody can open: one gzipped session per
 * file and one line of JSON per comment. A second copy beside the database's own
 * backups, in a form that needs neither Postgres nor Playbug to read.
 *
 * No password, token or saved secret is in it.
 */
export async function exportAll(services: Services, dir: string): Promise<{ sessions: number; failed: string[] }> {
  const { store, projects } = services
  await mkdir(path.join(dir, 'sessions'), { recursive: true })
  await writeFile(path.join(dir, 'projects.json'), JSON.stringify(await projects.list(), null, 2))
  await writeFile(path.join(dir, 'settings.json'), JSON.stringify(await store.settings(), null, 2))
  const comments = createWriteStream(path.join(dir, 'comments.jsonl'))

  const failed: string[] = []
  let sessions = 0
  // Ids first: a session uploaded while this runs must not shift the pages under it.
  for (const id of await store.ids()) {
    try {
      const capsule = await store.get(id)
      // Deleted since the list was made.
      if (!capsule) continue
      await writeFile(path.join(dir, 'sessions', `${id}.json.gz`), gzipSync(JSON.stringify(capsule)))
      for (const comment of await store.comments(id)) {
        if (!comments.write(`${JSON.stringify(comment)}\n`)) await once(comments, 'drain')
      }
      sessions++
    } catch (error) {
      failed.push(`${id}: ${(error as Error).message}`)
    }
  }
  comments.end()
  await once(comments, 'finish')
  return { sessions, failed }
}
