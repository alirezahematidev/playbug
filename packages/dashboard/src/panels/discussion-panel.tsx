import { type CapsuleDetail, type Status, statusLabels } from '@playbug/core'
import { MessageSquare } from 'lucide-react'
import { useMemo, useRef, useState } from 'react'
import { NoteBody } from '../components/note'
import { Notice, Problem } from '../components/notice'
import { Button, Check, cn, Empty, Spinner, Textarea } from '../components/ui'
import { type HistoryEntry, useComment, useComments, useHistory, useUsers } from '../lib/api'
import { relativeTime } from '../lib/format'

/** What happened to a session, in the words of somebody telling you. */
function said({ kind, data }: HistoryEntry): string | null {
  const text = (key: string): string => (typeof data[key] === 'string' ? (data[key] as string) : '')
  switch (kind) {
    case 'uploaded':
      return 'sent this session'
    case 'status': {
      const to = statusLabels[text('to') as Status] ?? text('to')
      return `moved it to ${to}${text('reason') ? `: “${text('reason')}”` : ''}`
    }
    case 'assigned':
      return text('to') ? `gave it to ${text('to')}` : 'took it off whoever had it'
    case 'edited':
      return `changed the ${(Array.isArray(data.fields) ? data.fields : []).join(', ')}`
    case 'merged':
      return text('into') ? 'marked it as a duplicate' : 'marked another session as a duplicate of it'
    case 'ticket_filed':
      return `filed ${text('key') || 'a ticket'}`
    case 'ticket_linked':
      return `linked ${text('key')}`
    case 'ticket_unlinked':
      return `unlinked ${text('key')}`
    case 'replay_link_created':
      return 'made a replay link'
    case 'replay_link_revoked':
      return 'revoked a replay link'
    default:
      // A comment is shown as itself.
      return null
  }
}

/** Everything anybody said or did about this bug, in order, and a place to say more. */
export function DiscussionPanel({ capsule }: { capsule: CapsuleDetail }) {
  const comments = useComments(capsule.id)
  const history = useHistory(capsule.id)
  const entries = useMemo(
    () =>
      [
        ...(comments.data ?? []).map(comment => ({
          key: `c${comment.id}`,
          at: comment.createdAt,
          who: comment.author,
          comment: comment.body,
          did: null,
        })),
        ...(history.data ?? []).flatMap(entry => {
          const did = said(entry)
          return did ? [{ key: `h${entry.id}`, at: entry.at, who: entry.actor, comment: null, did }] : []
        }),
      ].sort((a, b) => a.at - b.at),
    [comments.data, history.data],
  )
  if (comments.isLoading || history.isLoading) return <Spinner />

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
        <Problem error={comments.error ?? history.error} />
        {entries.length ? (
          <ol className="grid grid-shrink gap-3">
            {entries.map(entry =>
              entry.comment === null ? (
                <li key={entry.key} className="text-xs muted" dir="auto">
                  <span className="font-medium text-fg">{entry.who}</span> {entry.did}{' '}
                  <time className="subtle" data-tip={new Date(entry.at).toLocaleString()}>
                    {relativeTime(entry.at)}
                  </time>
                </li>
              ) : (
                <li
                  key={entry.key}
                  className="rounded-[var(--radius-card)] border border-line bg-surface px-3.5 py-2.5"
                >
                  <p className="mb-1 flex items-baseline gap-2 text-xs">
                    <span className="font-medium">{entry.who}</span>
                    <time className="text-2xs subtle" data-tip={new Date(entry.at).toLocaleString()}>
                      {relativeTime(entry.at)}
                    </time>
                  </p>
                  <NoteBody note={entry.comment} />
                </li>
              ),
            )}
          </ol>
        ) : (
          <Empty
            icon={<MessageSquare className="size-5" />}
            title="Nobody has said anything yet"
            body="Ask the reporter something here, and they are told."
          />
        )}
      </div>
      <Write capsule={capsule} />
    </div>
  )
}

function Write({ capsule }: { capsule: CapsuleDetail }) {
  const { data: people } = useUsers()
  const comment = useComment(capsule.id)
  const [text, setText] = useState('')
  const [toJira, setToJira] = useState(false)
  const [picked, setPicked] = useState(0)
  /** What is being typed after an @, and where it starts. */
  const [mention, setMention] = useState<{ word: string; at: number } | null>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  const matches = mention
    ? (people ?? [])
        .filter(person => `${person.username} ${person.name}`.toLowerCase().includes(mention.word.toLowerCase()))
        .slice(0, 6)
    : []

  const typed = (value: string, caret: number) => {
    setText(value)
    const found = /(?:^|\s)@([\p{L}\p{M}\p{N}._-]*)$/u.exec(value.slice(0, caret))
    setMention(found ? { word: found[1] ?? '', at: caret - (found[1]?.length ?? 0) } : null)
    setPicked(0)
  }
  const name = (username: string) => {
    if (!mention) return
    const next = `${text.slice(0, mention.at)}${username} ${text.slice(mention.at + mention.word.length)}`
    const caret = mention.at + username.length + 1
    setText(next)
    setMention(null)
    requestAnimationFrame(() => {
      field.current?.focus()
      field.current?.setSelectionRange(caret, caret)
    })
  }
  const send = () => {
    if (!text.trim() || comment.isPending) return
    comment.mutate({ body: text.trim(), toJira }, { onSuccess: () => setText('') })
  }

  return (
    <div className="relative grid gap-2 border-t border-line bg-surface px-4 py-3">
      {matches.length ? (
        <div
          role="listbox"
          aria-label="People"
          className="absolute bottom-full left-4 mb-1 min-w-52 rounded-[var(--radius-control)] border border-line bg-raised p-1 shadow-[var(--shadow-pop)]"
        >
          {matches.map((person, index) => (
            <button
              key={person.id}
              type="button"
              role="option"
              aria-selected={index === picked}
              // Before the field loses focus, or the caret is gone by the time this runs.
              onMouseDown={event => {
                event.preventDefault()
                name(person.username)
              }}
              className={cn(
                'flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm',
                index === picked && 'bg-hover',
              )}
            >
              {person.name} <span className="text-2xs subtle">@{person.username}</span>
            </button>
          ))}
        </div>
      ) : null}
      <Textarea
        ref={field}
        dir="auto"
        value={text}
        aria-label="Comment"
        placeholder="Say something. @ tells somebody."
        className="min-h-16"
        onChange={event => typed(event.target.value, event.target.selectionStart)}
        onBlur={() => setMention(null)}
        onKeyDown={event => {
          if (matches.length && ['ArrowDown', 'ArrowUp', 'Enter', 'Tab', 'Escape'].includes(event.key)) {
            event.preventDefault()
            if (event.key === 'ArrowDown') setPicked((picked + 1) % matches.length)
            else if (event.key === 'ArrowUp') setPicked((picked + matches.length - 1) % matches.length)
            else if (event.key === 'Escape') setMention(null)
            else name(matches[picked]?.username ?? '')
          } else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) send()
        }}
      />
      <div className="flex flex-wrap items-center gap-3">
        <Button size="sm" variant="primary" disabled={!text.trim()} loading={comment.isPending} onClick={send}>
          Comment
        </Button>
        {capsule.jira ? (
          <Check checked={toJira} onChange={setToJira} className="text-xs muted">
            Also on {capsule.jira.key}
          </Check>
        ) : null}
      </div>
      <Problem error={comment.error} />
      {comment.data?.jiraNotice ? <Notice tone="warning">{comment.data.jiraNotice}</Notice> : null}
    </div>
  )
}
