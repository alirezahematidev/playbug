import { Radio, Users } from 'lucide-react'
import { Link } from 'react-router'
import { Notice, Problem } from '../components/notice'
import { useSession } from '../components/session'
import { Card, CardHeader, CopyButton, Spinner } from '../components/ui'
import { useUsers } from '../lib/api'
import { publicUrl } from '../lib/mount'

export function PeopleSettings() {
  return (
    <div className="grid grid-shrink gap-5">
      <Card>
        <CardHeader title="Let other people report here" icon={<Radio className="size-3.5" />} />
        <Sharing />
      </Card>
      <People />
    </div>
  )
}

function Sharing() {
  const { alone, namedUrl } = useSession()
  if (alone) {
    return (
      <div className="grid gap-3 p-5 text-xs leading-relaxed">
        <p>
          Only this computer can open this Playbug. To let people on your network in, stop it and start it again with:
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <code className="rounded-[var(--radius-control)] border border-line bg-sunken px-2.5 py-1.5 font-mono">
            playbug --share
          </code>
          <CopyButton value="playbug --share" label="Copy" size="sm" variant="default" />
        </div>
        <Notice tone="warning">
          Nobody signs in to Playbug. While it is shared, everybody on the network can read every session and file
          tickets.
        </Notice>
      </div>
    )
  }
  const address = publicUrl('')
  return (
    <div className="grid gap-3 p-5 text-xs leading-relaxed">
      <p>Send people this address:</p>
      <Address url={namedUrl ?? address} />
      {namedUrl ? (
        <>
          <p>Some networks do not know that name. If it does not open for them, send this one:</p>
          <Address url={address} />
        </>
      ) : null}
      <ol className="grid list-decimal gap-1.5 pl-4">
        <li>They open it and say their name. They can then read, comment and file tickets.</li>
        <li>
          To report bugs, they install the extension from <span className="font-medium">Settings</span> there, and give
          it the same address.
        </li>
      </ol>
      <Notice tone="warning">
        Nobody signs in. Everybody who can open this address can read every session here, and a name is only what
        somebody typed. Settings, projects and test accounts stay on this computer.
      </Notice>
    </div>
  )
}

function Address({ url }: { url: string }) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      <code className="min-w-0 rounded-[var(--radius-control)] border border-line bg-sunken px-2.5 py-1.5 font-mono break-all">
        {url}
      </code>
      <CopyButton value={url} label="Copy" size="sm" variant="default" />
    </div>
  )
}

function People() {
  const { data, error } = useUsers()
  const { user } = useSession()
  return (
    <Card>
      <CardHeader
        title="People"
        icon={<Users className="size-3.5" />}
        description="Everybody who has said their name here. Any of them can be given a session."
      />
      {data ? (
        <ul className="grid divide-y divide-[var(--border)]">
          {data.map(person => (
            <li key={person.id} className="flex flex-wrap items-baseline gap-x-2 px-5 py-3">
              <span dir="auto" className="min-w-0 truncate text-sm font-medium">
                {person.name}
              </span>
              <span className="truncate font-mono text-2xs muted">@{person.username}</span>
              {person.id === user.id ? (
                <Link to="/profile" className="ml-auto text-xs text-accent underline-offset-2 hover:underline">
                  That is you
                </Link>
              ) : null}
            </li>
          ))}
        </ul>
      ) : error ? (
        <Problem error={error} className="p-5" />
      ) : (
        <Spinner />
      )}
    </Card>
  )
}
