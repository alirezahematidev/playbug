import * as Radix from '@radix-ui/react-dialog'
import { AtSign, Bell, CheckCheck, CircleDot, MessageSquare, OctagonAlert, RotateCcw, UserRound, X } from 'lucide-react'
import type { ReactNode } from 'react'
import { Link } from 'react-router'
import { type Notification, useMarkRead, useNotifications } from '../lib/api'
import { relativeTime } from '../lib/format'
import { Problem } from './notice'
import { Button, cn, Empty, Spinner } from './ui'

const icons: Record<Notification['kind'], ReactNode> = {
  assigned: <UserRound className="size-4 text-accent" />,
  status: <CircleDot className="size-4 text-info" />,
  comment: <MessageSquare className="size-4 muted" />,
  mention: <AtSign className="size-4 text-accent" />,
  access: <UserRound className="size-4 text-warning" />,
  blocker: <OctagonAlert className="size-4 text-danger" />,
  returned: <RotateCcw className="size-4 text-warning" />,
}

/** What somebody did that this person has to know about. It opens over the page, and leads into it. */
export function Notifications({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Radix.Root open={open} onOpenChange={onOpenChange}>
      <Radix.Portal>
        <Radix.Overlay className="fixed inset-0 z-50 bg-[var(--overlay)]" />
        <Radix.Content
          aria-describedby={undefined}
          className="fixed inset-y-0 left-0 z-50 flex w-full max-w-sm flex-col border-r border-line bg-raised shadow-[var(--shadow-pop)] focus:outline-none"
        >
          <List onDone={() => onOpenChange(false)} />
        </Radix.Content>
      </Radix.Portal>
    </Radix.Root>
  )
}

function List({ onDone }: { onDone: () => void }) {
  const { data, isLoading, error } = useNotifications()
  const read = useMarkRead()
  return (
    <>
      <header className="flex h-14 shrink-0 items-center gap-2 border-b border-line pr-3 pl-4">
        <Radix.Title className="flex-1 text-base font-semibold">Notifications</Radix.Title>
        {data?.unread ? (
          <Button size="sm" variant="ghost" loading={read.isPending} onClick={() => read.mutate(undefined)}>
            <CheckCheck className="size-3.5" />
            Mark all as read
          </Button>
        ) : null}
        <Radix.Close asChild>
          <Button size="icon" variant="ghost" aria-label="Close">
            <X className="size-4" />
          </Button>
        </Radix.Close>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <Problem error={error} className="p-4" />
        {isLoading ? <Spinner /> : null}
        {data?.items.map(item => {
          const inside = (
            <>
              <span className="mt-0.5 shrink-0">{icons[item.kind]}</span>
              <span className="grid min-w-0 flex-1 gap-0.5">
                <span className={cn('line-clamp-3 text-sm break-words', item.readAt && 'muted')} dir="auto">
                  {item.text}
                </span>
                <span className="text-2xs subtle">{relativeTime(item.createdAt)}</span>
              </span>
              {item.readAt ? null : <span className="mt-1.5 size-2 shrink-0 rounded-full bg-accent" aria-label="New" />}
            </>
          )
          const look = 'flex gap-3 border-b border-line px-4 py-3 text-left transition-colors hover:bg-hover'
          // A session that was deleted since leads nowhere, and neither does a request for access.
          return item.capsuleId || item.kind === 'access' ? (
            <Link
              key={item.id}
              to={item.capsuleId ? `/c/${item.capsuleId}` : '/settings/projects'}
              className={look}
              onClick={() => {
                if (!item.readAt) read.mutate(item.id)
                onDone()
              }}
            >
              {inside}
            </Link>
          ) : (
            <div key={item.id} className={look}>
              {inside}
            </div>
          )
        })}
        {data && !data.items.length ? (
          <Empty
            icon={<Bell className="size-5" />}
            title="Nothing for you yet"
            body="You are told here when somebody gives you a session, mentions you, or answers something you reported."
          />
        ) : null}
      </div>
    </>
  )
}
