import { ServerOff } from 'lucide-react'
import { createContext, type ReactNode, useContext, useState } from 'react'
import { type Me, messageOf, reasonOf, useJoin, useMe } from '../lib/api'
import { myName } from '../lib/name'
import { Door } from './door'
import { Notice, Problem } from './notice'
import { Button, Empty, Field, Input, Spinner } from './ui'

type Session = Me & { user: NonNullable<Me['user']> }
const Session = createContext<Session | null>(null)

/** Who is here. Only reachable inside `Gate`, so there always is somebody. */
export function useSession(): Session {
  const session = useContext(Session)
  if (!session) throw new Error('useSession outside of Gate')
  return session
}

/** Lets anybody in who can open the address, once they have said who they are. */
export function Gate({ children }: { children: ReactNode }) {
  const me = useMe()
  // Their name is the owner's, or was never given.
  if (reasonOf(me.error) === 'name' || me.data?.user === null) return <WhoAreYou refused={me.error} />
  if (me.data?.user) return <Session value={{ ...me.data, user: me.data.user }}>{children}</Session>
  if (me.error) {
    return (
      <div className="grid min-h-full place-items-center">
        <Empty
          icon={<ServerOff className="size-5" />}
          title="Playbug is not answering"
          body={messageOf(me.error)}
          action={
            <Button loading={me.isFetching} onClick={() => void me.refetch()}>
              Try again
            </Button>
          }
        />
      </div>
    )
  }
  return <Spinner className="min-h-full" />
}

/** Asked once, of somebody on another machine. The person whose Playbug it is never sees this. */
function WhoAreYou({ refused }: { refused: unknown }) {
  const [name, setName] = useState(myName)
  const join = useJoin()
  return (
    <Door title="Playbug" body="Bugs, as they were recorded.">
      <form
        className="grid gap-4"
        onSubmit={event => {
          event.preventDefault()
          join.mutate(name)
        }}
      >
        <Field label="Your name" hint="Shown on what you report and what you say. There is no password.">
          <Input
            name="name"
            value={name}
            onChange={event => setName(event.target.value)}
            autoComplete="name"
            maxLength={80}
            dir="auto"
            required
          />
        </Field>
        <Problem error={join.error ?? refused} />
        <Button type="submit" variant="primary" loading={join.isPending} disabled={!name.trim()}>
          Continue
        </Button>
        <Notice>
          Is this Playbug on your own computer? Open it there, at <span className="font-mono">localhost</span>, and it
          knows you.
        </Notice>
      </form>
    </Door>
  )
}
