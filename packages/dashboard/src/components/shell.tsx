import {
  BarChart3,
  Bell,
  BookOpen,
  Braces,
  Check,
  ChevronsUpDown,
  CircleUser,
  FolderKanban,
  Inbox,
  Monitor,
  Moon,
  Search,
  SlidersHorizontal,
  Sun,
  Ticket,
  Wrench,
} from 'lucide-react'
import { type ReactNode, useEffect, useMemo, useState } from 'react'
import { NavLink, useLocation, useNavigate } from 'react-router'
import { useCapsuleCount, useNotifications } from '../lib/api'
import type { Command } from '../lib/commands'
import { mounted } from '../lib/mount'
import { useChosenProject } from '../lib/projects'
import { setTheme, type Theme, useTheme } from '../lib/theme'
import { Notifications } from './notifications'
import { Palette } from './palette'
import { useSession } from './session'
import { cn, DropdownMenu } from './ui'

const places = [
  { to: '/', label: 'Inbox', icon: Inbox },
  { to: '/issues', label: 'Issues', icon: Ticket },
  { to: '/endpoints', label: 'API', icon: Braces },
  { to: '/metrics', label: 'Metrics', icon: BarChart3 },
  { to: '/settings', label: 'Settings', icon: SlidersHorizontal },
]
const guides = [
  { to: '/docs/qa', label: 'QA guide', icon: BookOpen },
  { to: '/docs/frontend', label: 'Frontend guide', icon: Wrench },
]
const themes: { id: Theme; label: string; icon: typeof Sun }[] = [
  { id: 'system', label: 'Same as the system', icon: Monitor },
  { id: 'light', label: 'Light', icon: Sun },
  { id: 'dark', label: 'Dark', icon: Moon },
]

const isMac = /mac|iphone|ipad/i.test(navigator.platform)
const shortcut = isMac ? '⌘K' : 'Ctrl K'

/** Through `mounted`: served under a path, a bare `/playbug.png` belongs to somebody else's app. */
export const Logo = ({ className }: { className?: string }) => (
  <img
    src={mounted('/playbug.png')}
    alt=""
    width={24}
    height={24}
    className={cn('size-6 shrink-0 rounded-md', className)}
  />
)

function ProjectSwitcher({ className, bare }: { className?: string; bare?: boolean }) {
  const { projects, project, choose } = useChosenProject()
  const { workspaceName } = useSession()
  const name = project?.name ?? (projects.length === 1 ? projects[0]?.name : undefined) ?? workspaceName
  // One project is not a choice.
  if (projects.length < 2) {
    return (
      <span className={cn('flex min-w-0 items-center gap-2.5', !bare && 'h-10 px-2.5', className)}>
        <Logo />
        <span className="min-w-0 truncate text-sm font-semibold" dir="auto">
          {name}
        </span>
      </span>
    )
  }
  return (
    <DropdownMenu
      align="start"
      trigger={
        <button
          type="button"
          aria-label={`Project: ${project?.name ?? 'every project'}`}
          className={cn(
            'flex min-w-0 items-center gap-2.5 rounded-[var(--radius-control)] text-left transition-colors hover:bg-hover',
            bare ? 'px-1.5 py-1' : 'h-10 w-full border border-line px-2.5',
            className,
          )}
        >
          <Logo />
          <span className="min-w-0 flex-1 truncate text-sm font-semibold" dir="auto">
            {project?.name ?? 'Every project'}
          </span>
          <ChevronsUpDown className="size-3.5 shrink-0 subtle" />
        </button>
      }
      items={[
        {
          label: 'Every project',
          icon: <Check className={cn('size-3.5', project && 'invisible')} />,
          onSelect: () => choose(undefined),
        },
        ...projects.map(entry => ({
          label: entry.name,
          icon: <Check className={cn('size-3.5', entry.id !== project?.id && 'invisible')} />,
          onSelect: () => choose(entry.id),
        })),
      ]}
    />
  )
}

const row = 'flex h-9 w-full items-center gap-3 rounded-[var(--radius-control)] px-2.5 text-sm transition-colors'

function Place({ to, label, icon: Icon, count }: (typeof places)[number] & { count?: number }) {
  return (
    <NavLink
      to={to}
      end={to === '/'}
      className={({ isActive }) =>
        cn(
          row,
          isActive
            ? 'relative bg-accent-wash font-medium text-accent before:absolute before:inset-y-2 before:left-0 before:w-0.5 before:rounded-full before:bg-gradient-to-b before:from-accent before:to-glow'
            : 'muted hover:bg-hover hover:text-fg',
        )
      }
    >
      <Icon className="size-4 shrink-0" />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {count ? <span className="text-xs tabular-nums">{count}</span> : null}
    </NavLink>
  )
}

export function Shell({ children }: { children: ReactNode }) {
  const { user } = useSession()
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const { project, projects, choose } = useChosenProject()
  const { data: notifications } = useNotifications()
  const theme = useTheme()
  const [finding, setFinding] = useState(false)
  const [told, setTold] = useState(false)
  const unread = notifications?.unread ?? 0
  const waiting = useCapsuleCount({ project: project?.id, status: ['open', 'reopened'], merged: false }).data

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== 'k' || !(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey) return
      event.preventDefault()
      setFinding(current => !current)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const always = useMemo<Command[]>(
    () => [
      ...[...places, { to: '/profile', label: 'Your profile', icon: CircleUser }, ...guides].map(place => ({
        id: `go-${place.to}`,
        label: place.label,
        words: 'go open',
        icon: <place.icon className="size-4" />,
        run: () => void navigate(place.to),
      })),
      { id: 'told', label: 'Notifications', icon: <Bell className="size-4" />, run: () => setTold(true) },
      ...(projects.length > 1
        ? [{ id: '', name: 'every project' }, ...projects].map(entry => ({
            id: `project-${entry.id}`,
            label: `Show ${entry.name}`,
            words: 'project switch',
            icon: <FolderKanban className="size-4" />,
            run: () => choose(entry.id || undefined),
          }))
        : []),
      ...themes.map(entry => ({
        id: `theme-${entry.id}`,
        label: `Theme: ${entry.label.toLowerCase()}`,
        words: 'colour color mode appearance',
        icon: <entry.icon className="size-4" />,
        run: () => setTheme(entry.id),
      })),
    ],
    // oxlint-disable-next-line react/exhaustive-deps -- `choose` is made again on every render and does the same thing.
    [navigate, projects],
  )
  const ThemeIcon = themes.find(entry => entry.id === theme)?.icon ?? Monitor
  // A session has a bar of its own at the bottom of nothing: on a phone it wants the height.
  const inSession = pathname.startsWith('/c/')

  return (
    <div className="flex min-h-full">
      <aside className="sticky top-0 hidden h-dvh w-52 shrink-0 flex-col gap-1 border-r border-line bg-surface p-2.5 lg:flex">
        <ProjectSwitcher />
        <button
          type="button"
          onClick={() => setFinding(true)}
          className="mt-1.5 mb-2 flex h-9 items-center gap-3 rounded-[var(--radius-control)] border border-line-strong bg-[var(--field)] px-2.5 text-sm muted transition-colors hover:border-subtle hover:text-fg"
        >
          <Search className="size-4 shrink-0" />
          <span className="flex-1 text-left">Search</span>
          <kbd className="font-sans text-2xs">{shortcut}</kbd>
        </button>
        <nav aria-label="Main" className="grid gap-0.5">
          {places.map(place => (
            <Place key={place.to} {...place} count={place.to === '/' ? waiting : undefined} />
          ))}
        </nav>
        <div className="flex-1" />
        {/* Read once, while somebody is new. Up with the others they would look like one of six equals. */}
        <nav aria-label="Guides" className="grid gap-0.5">
          {guides.map(place => (
            <Place key={place.to} {...place} />
          ))}
        </nav>
        <button type="button" onClick={() => setTold(true)} className={cn(row, 'muted hover:bg-hover hover:text-fg')}>
          <Bell className="size-4 shrink-0" />
          <span className="flex-1 text-left">Notifications</span>
          {unread ? (
            <span className="rounded-md bg-accent-wash px-1.5 text-xs font-medium text-accent tabular-nums">
              {unread}
            </span>
          ) : null}
        </button>
        <div className="mt-1.5 flex items-center gap-1 border-t border-line pt-2.5">
          <NavLink
            to="/profile"
            className={({ isActive }) =>
              cn(row, 'min-w-0 flex-1 gap-2.5 hover:bg-hover', isActive && 'bg-accent-wash text-accent')
            }
          >
            <Initial name={user.name} />
            <span className="min-w-0 truncate" dir="auto">
              {user.name}
            </span>
          </NavLink>
          <DropdownMenu
            trigger={
              <button
                type="button"
                aria-label={`Theme: ${theme}`}
                className="grid size-9 shrink-0 place-items-center rounded-[var(--radius-control)] muted transition-colors hover:bg-hover hover:text-fg"
              >
                <ThemeIcon className="size-4" />
              </button>
            }
            items={themes.map(entry => ({
              label: entry.label,
              icon: <Check className={cn('size-3.5', entry.id !== theme && 'invisible')} />,
              onSelect: () => setTheme(entry.id),
            }))}
          />
        </div>
      </aside>

      <main className={cn('min-w-0 flex-1 bg-[image:var(--sky)] bg-no-repeat lg:pb-0', !inSession && 'pb-14')}>
        {children}
      </main>

      {/* Within reach of a thumb. In a session the header already leads back. */}
      <nav
        aria-label="Main"
        className={cn(
          'fixed inset-x-0 bottom-0 z-30 grid h-14 grid-cols-5 border-t border-line bg-surface lg:hidden',
          inSession && 'hidden',
        )}
      >
        <Thumb to="/" label="Inbox" icon={Inbox} />
        <Thumb to="/issues" label="Issues" icon={Ticket} />
        <button type="button" onClick={() => setFinding(true)} className={thumb}>
          <Search className="size-5" />
          Search
        </button>
        <button type="button" onClick={() => setTold(true)} className={cn(thumb, 'relative')}>
          <Bell className="size-5" />
          Alerts
          {unread ? <span className="absolute top-2 left-[calc(50%+0.4rem)] size-2 rounded-full bg-accent" /> : null}
        </button>
        <DropdownMenu
          trigger={
            <button
              type="button"
              className={cn(thumb, /^\/(profile|settings|metrics|endpoints|docs)/.test(pathname) && 'text-accent')}
            >
              <CircleUser className="size-5" />
              More
            </button>
          }
          items={[
            ...[...places.slice(2), { to: '/profile', label: 'Your profile', icon: CircleUser }, ...guides].map(
              place => ({
                label: place.label,
                icon: <place.icon className="size-3.5" />,
                onSelect: () => void navigate(place.to),
              }),
            ),
            'separator',
            ...(projects.length > 1
              ? [{ id: undefined, name: 'Every project' }, ...projects].map(entry => ({
                  label: entry.name,
                  icon: <Check className={cn('size-3.5', entry.id !== project?.id && 'invisible')} />,
                  onSelect: () => choose(entry.id),
                }))
              : []),
            ...(projects.length > 1 ? ['separator' as const] : []),
            ...themes.map(entry => ({
              label: `${entry.label === 'Light' || entry.label === 'Dark' ? `${entry.label} theme` : entry.label}`,
              icon: <Check className={cn('size-3.5', entry.id !== theme && 'invisible')} />,
              onSelect: () => setTheme(entry.id),
            })),
          ]}
        />
      </nav>

      <Palette open={finding} onOpenChange={setFinding} always={always} />
      <Notifications open={told} onOpenChange={setTold} />
    </div>
  )
}

const thumb = 'grid content-center justify-items-center gap-0.5 text-2xs muted transition-colors active:bg-hover'

function Thumb({ to, label, icon: Icon }: { to: string; label: string; icon: typeof Inbox }) {
  return (
    <NavLink to={to} end={to === '/'} className={({ isActive }) => cn(thumb, isActive && 'font-medium text-accent')}>
      <Icon className="size-5" />
      {label}
    </NavLink>
  )
}

export const Initial = ({ name }: { name: string }) => (
  <span className="grid size-6 shrink-0 place-items-center rounded-full bg-leaf-wash text-xs font-medium text-leaf">
    {(name.trim()[0] ?? '?').toUpperCase()}
  </span>
)
