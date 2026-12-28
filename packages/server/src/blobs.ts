import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'

export interface BlobInfo {
  key: string
  bytes: number
  modified: number
}

/** Where the heavy half of a session lives. Keys are `/`-separated and minted here, never taken from a request. */
export interface BlobStore {
  put(key: string, body: Uint8Array): Promise<void>
  /** Null when there is no such blob, which is not the same as the store being unreachable: that throws. */
  get(key: string): Promise<Uint8Array | null>
  /** Deleting what is not there is not an error. */
  remove(key: string): Promise<void>
  list(prefix: string): Promise<BlobInfo[]>
}

const missing = (error: unknown): boolean => (error as NodeJS.ErrnoException).code === 'ENOENT'

export class FsBlobs implements BlobStore {
  constructor(private dir: string) {}

  private at(key: string): string {
    const full = path.resolve(this.dir, key)
    if (!full.startsWith(path.resolve(this.dir) + path.sep)) throw new Error(`Not a usable blob key: ${key}`)
    return full
  }

  async put(key: string, body: Uint8Array): Promise<void> {
    const file = this.at(key)
    await mkdir(path.dirname(file), { recursive: true })
    // Renamed into place, so a crash mid-write leaves no half a session under a real name.
    const partial = `${file}.${process.pid}-${Math.random().toString(36).slice(2)}.partial`
    await writeFile(partial, body)
    await rename(partial, file)
  }

  async get(key: string): Promise<Uint8Array | null> {
    try {
      return await readFile(this.at(key))
    } catch (error) {
      if (missing(error)) return null
      throw error
    }
  }

  async remove(key: string): Promise<void> {
    await rm(this.at(key), { force: true })
  }

  async list(prefix: string): Promise<BlobInfo[]> {
    const entries = await readdir(this.dir, { recursive: true, withFileTypes: true }).catch((error: unknown) => {
      if (missing(error)) return []
      throw error
    })
    const found: BlobInfo[] = []
    for (const entry of entries) {
      if (!entry.isFile()) continue
      const file = path.join(entry.parentPath, entry.name)
      const key = path.relative(this.dir, file).split(path.sep).join('/')
      if (!key.startsWith(prefix)) continue
      const { size, mtimeMs } = await stat(file)
      found.push({ key, bytes: size, modified: mtimeMs })
    }
    return found
  }
}
