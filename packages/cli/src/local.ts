import { execFileSync, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, hostname, networkInterfaces, uptime } from 'node:os'
import path from 'node:path'

/** Playbug on one person's own machine: its folder, its key, and the browser it opens in. */

export const HOME = path.join(homedir(), '.playbug-cache')

type Interfaces = ReturnType<typeof networkInterfaces>

/**
 * This machine's address on the network it is on, for `--share`. Home and office addresses
 * first, and the made-up networks of Docker, a VM or a VPN last: nobody else is on those.
 */
export function networkAddress(interfaces: Interfaces = networkInterfaces()): string | null {
  const virtual = /^(docker|br-|veth|vmnet|vboxnet|virbr|bridge|utun|tun|tap|wg|zt|tailscale|vEthernet)/i
  const rank = (name: string, address: string): number =>
    (virtual.test(name) ? 2 : 0) + (/^(192\.168|10|172\.(1[6-9]|2\d|3[01]))\./.test(address) ? 0 : 1)
  const found = Object.entries(interfaces).flatMap(([name, entries = []]) =>
    entries
      // 169.254 is what a machine calls itself when no network gave it an address.
      .filter(({ family, internal, address }) => family === 'IPv4' && !internal && !address.startsWith('169.254.'))
      .map(({ address }) => ({ address, rank: rank(name, address) })),
  )
  return found.sort((a, b) => a.rank - b.rank)[0]?.address ?? null
}

/** The `.local` name in what a machine calls itself, or null when that is no name a browser could open. */
export function localName(called: string): string | null {
  const name = called.trim().toLowerCase().replace(/\..*$/s, '')
  return /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(name) && name !== 'localhost' ? `${name}.local` : null
}

/**
 * The name this machine answers to on its network, for `--share`. Easier to say than an address,
 * and it stays when the address changes. Never the only one given out: some networks do not carry
 * these names, and whether this one does cannot be seen from here.
 */
export function networkName(): string | null {
  if (process.platform === 'darwin') {
    try {
      // Not `hostname()`: on an office network that is whatever its DNS last called this address.
      return localName(
        execFileSync('/usr/sbin/scutil', ['--get', 'LocalHostName'], { encoding: 'utf8', timeout: 2000 }),
      )
    } catch (failure) {
      console.warn(`  this Mac did not say its name on the network: ${(failure as Error).message}`)
      return null
    }
  }
  // Linux answers to its name only while Avahi runs.
  if (process.platform === 'linux' && !existsSync('/run/avahi-daemon/pid')) return null
  return localName(hostname())
}

const codeOf = (failure: unknown): string | undefined => (failure as NodeJS.ErrnoException).code

const readIfThere = (file: string): string | null => {
  try {
    return readFileSync(file, 'utf8')
  } catch (failure) {
    if (codeOf(failure) === 'ENOENT') return null
    throw failure
  }
}

/**
 * The key that seals saved tokens and signs replay links. Made once and kept beside the data,
 * readable by its owner alone, so nobody has to run openssl first.
 */
export function secretKeyIn(dir: string): string {
  const file = path.join(dir, 'secret.key')
  const kept = readIfThere(file)?.trim()
  if (kept) {
    // Cut short by hand or by a full disk. A new one would lose every token saved with the old.
    if (kept.length < 32) throw new Error(`${file} is too short to be a key. Put the old one back, or delete it.`)
    return kept
  }
  const key = randomBytes(32).toString('base64url')
  writeFileSync(file, `${key}\n`, { mode: 0o600 })
  return key
}

export interface Running {
  pid: number
  /** Where a browser on this machine reaches it. */
  url: string
  /** The address other people use, when it is shared with them. */
  shared: string | null
  /** When the machine started. A pid from before that belongs to something else by now. */
  boot: number
}

const bootTime = (): number => Math.round(Date.now() / 1000 - uptime())

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch (failure) {
    // Somebody else's process is a process.
    return codeOf(failure) === 'EPERM'
  }
}

const readRunning = (file: string): Running | null => {
  try {
    const found = JSON.parse(readIfThere(file) ?? 'null') as Running | null
    return found && Number.isInteger(found.pid) && typeof found.url === 'string' ? found : null
  } catch {
    // Half written, by a process that died writing it. The same as nobody being there.
    return null
  }
}

export const lockFile = (dir: string): string => path.join(dir, 'running.json')

/**
 * Takes the folder for this process, or answers with who has it. The embedded database is
 * files, and two processes writing them is how every session in there is lost.
 */
export function claim(dir: string, { url, shared }: Pick<Running, 'url' | 'shared'>): Running | null {
  const file = lockFile(dir)
  const mine: Running = { pid: process.pid, url, shared, boot: bootTime() }
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      writeFileSync(file, JSON.stringify(mine), { flag: 'wx', mode: 0o600 })
      process.once('exit', () => rmSync(file, { force: true }))
      return null
    } catch (failure) {
      if (codeOf(failure) !== 'EEXIST') throw failure
    }
    const other = readRunning(file)
    // Our own pid is one that came round again. A minute's grace is for a corrected clock.
    const gone = !other || other.pid === process.pid || !alive(other.pid) || Math.abs(other.boot - mine.boot) > 60
    if (!gone) return other
    rmSync(file, { force: true })
  }
  throw new Error(`Could not write ${file}: something else keeps making it.`)
}

/** Waits for a server that may be a moment from listening. */
export async function answers(url: string, ms: number): Promise<boolean> {
  for (const end = Date.now() + ms; ; await new Promise(resolve => setTimeout(resolve, 200))) {
    const up = await fetch(`${url}/health`, { signal: AbortSignal.timeout(2000) }).then(
      response => response.ok,
      () => false,
    )
    if (up || Date.now() > end) return up
  }
}

/** Opens the default browser. False when there is none to open: the address is on the screen anyway. */
export async function openBrowser(url: string): Promise<boolean> {
  const [command, args]: [string, string[]] =
    process.platform === 'darwin'
      ? ['open', [url]]
      : process.platform === 'win32'
        ? // Not `cmd /c start`, which reads the address as a command line.
          ['rundll32', ['url.dll,FileProtocolHandler', url]]
        : ['xdg-open', [url]]
  if (command === 'xdg-open' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) return false
  return new Promise(resolve => {
    const child = spawn(command, args, { stdio: 'ignore', detached: true })
    child.once('error', () => resolve(false))
    child.once('spawn', () => {
      child.unref()
      resolve(true)
    })
  })
}

const versionIn = (dir: string): string | null => {
  const manifest = readIfThere(path.join(dir, 'manifest.json'))
  return manifest ? (JSON.parse(manifest) as { version: string }).version : null
}

/**
 * Puts the extension where Chrome can keep loading it from. The package's own copy moves
 * with every update, and with npx it is in a cache that gets cleared.
 *
 * Written over, never emptied first: Chrome reads these files while the panel is open.
 */
export function placeExtension(from: string, to: string): { updated: string | null } | null {
  if (!existsSync(path.join(from, 'manifest.json'))) return null
  const before = versionIn(to)
  cpSync(from, to, { recursive: true, force: true })
  const now = versionIn(to)
  return { updated: before && before !== now ? now : null }
}
