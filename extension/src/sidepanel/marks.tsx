import { X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { dropNote, labelNote, type Note } from '../gathered'
import { clock } from './bits'
import { button } from './look'

/** What somebody marked and pointed at, newest first, with room to say what it is about. */
export function Marks({ notes, since }: { notes: Note[]; since: number | null }) {
  const [here] = useState(Date.now)
  if (!notes.length) return null
  return (
    <section className="flex flex-col">
      <h2 className="mb-1">Marked</h2>
      <ul>
        {[...notes].reverse().map(note => (
          <Mark key={note.id} note={note} since={since} fresh={note.at > here} />
        ))}
      </ul>
    </section>
  )
}

function Mark({ note, since, fresh }: { note: Note; since: number | null; fresh: boolean }) {
  const [label, setLabel] = useState(note.label)
  const input = useRef<HTMLInputElement>(null)
  const failed = (error: unknown) => console.warn('[playbug] the mark could not be changed:', error)

  // Made just now, and the words for it are in somebody's head just now.
  useEffect(() => {
    if (fresh) input.current?.focus()
  }, [fresh])

  // Kept while they type: the next thing they press may be Stop, or another tab.
  useEffect(() => {
    if (label === note.label) return
    const timer = setTimeout(() => labelNote(note.id, label).catch(failed), 150)
    return () => clearTimeout(timer)
  }, [label, note.id, note.label])

  const at =
    since === null
      ? new Date(note.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      : clock(note.at - since)
  const what = note.pointed?.text || note.near
  return (
    <li className="flex items-start gap-2 border-t border-line px-0.5 py-2">
      <span className="pt-0.5 font-mono text-xs text-mark-ink">{at}</span>
      <div className="min-w-0 flex-1">
        <input
          ref={input}
          value={label}
          dir="auto"
          maxLength={500}
          onChange={event => setLabel(event.target.value)}
          onBlur={() => label !== note.label && void labelNote(note.id, label).catch(failed)}
          onKeyDown={event => event.key === 'Enter' && event.currentTarget.blur()}
          placeholder={note.pointed ? 'What should it be?' : 'What happened?'}
          aria-label={`${note.pointed ? 'What should it be' : 'What happened'} at ${at}`}
          className="block w-full rounded-sm bg-transparent placeholder:text-subtle hover:bg-hover focus:bg-(--field)"
        />
        {what ? (
          <p className="truncate text-xs muted" dir="auto">
            {what}
          </p>
        ) : null}
      </div>
      <button
        type="button"
        onClick={() => void dropNote(note.id).catch(failed)}
        className={button('ghost', 'iconSm')}
        aria-label="Remove this mark"
      >
        <X className="size-3.5" />
      </button>
    </li>
  )
}
