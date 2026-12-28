import { Code2, Download, FileCode2, Puzzle, Trash2 } from 'lucide-react'
import { Code } from '../components/code'
import { Notice, Problem } from '../components/notice'
import { ProjectSelect } from '../components/project-select'
import { useSession } from '../components/session'
import { Button, buttonClass, Card, CardHeader, CopyButton, Spinner } from '../components/ui'
import { useDeleteSourceMaps, usePackagedExtension, useSourceMaps, useUploadKey } from '../lib/api'
import { here, mounted, publicUrl } from '../lib/mount'
import { useChosenProject } from '../lib/projects'

export function InstallSettings() {
  const { user } = useSession()
  return (
    <div className="grid grid-shrink gap-5">
      <Card>
        <CardHeader title="Chrome extension" icon={<Puzzle className="size-3.5" />} />
        <div className="p-5">
          <ExtensionInstall />
        </div>
      </Card>
      {user.owner ? <ScriptTag /> : null}
      <SourceMaps />
    </div>
  )
}

/** The extension that came with this Playbug, and what to do with it. */
export function ExtensionInstall() {
  const { data, error, isLoading } = usePackagedExtension()
  return (
    <div className="grid gap-4 text-xs leading-relaxed">
      <p className="muted">How QA records. It works on every site a project lists, with nothing added to the app.</p>
      {isLoading ? (
        <Spinner className="py-4" />
      ) : data?.folder ? (
        <div className="grid gap-2">
          <p>It is already on this computer, in this folder:</p>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <span className="min-w-0 rounded-[var(--radius-control)] border border-line bg-sunken px-2.5 py-1.5 font-mono break-all">
              {data.folder}
            </span>
            <CopyButton value={data.folder} label="Copy the folder" size="sm" variant="default" />
          </div>
          {data.zip ? (
            <p className="muted">
              For somebody on another computer,{' '}
              <a
                href={mounted(`/${data.zip}`)}
                download
                className="text-accent underline underline-offset-2 hover:no-underline"
              >
                download it as a zip
              </a>
              .
            </p>
          ) : null}
        </div>
      ) : data?.zip ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          {/* A real link, because that is what makes a browser save a file. */}
          <a href={mounted(`/${data.zip}`)} download className={buttonClass({ variant: 'primary' })}>
            <Download className="size-3.5" />
            Download {data.version ?? 'the extension'}
          </a>
          <span className="muted">It came with this Playbug, so the two match.</span>
        </div>
      ) : error ? (
        <Problem error={error} />
      ) : (
        <Notice tone="warning">
          This Playbug was built without a packaged extension. Run{' '}
          <span className="font-mono">pnpm package:extension</span> after the build.
        </Notice>
      )}
      <ol className="grid list-decimal gap-1.5 pl-4">
        {data?.folder ? null : <li>Unzip the download into a folder you will keep.</li>}
        <li>
          Open <span className="font-mono">chrome://extensions</span> and turn on Developer mode.
        </li>
        <li>
          Choose “Load unpacked” and pick the folder.
          {data?.folder ? ' It is inside a hidden folder, so paste the path: on a Mac, press ⌘⇧G first.' : null}
        </li>
        <li>
          Open Playbug from the toolbar. If it asks for an address, give it{' '}
          <span className="font-mono break-all">{here('')}</span>.
        </li>
      </ol>
    </div>
  )
}

function ScriptTag() {
  const { projects, project, choose } = useChosenProject()
  const chosen = project ?? projects[0]
  const key = useUploadKey(chosen?.id ?? '')
  // The address other people's browsers can load it from, with whatever path is in front of it.
  const origin = publicUrl('')
  return (
    <Card>
      <CardHeader
        title="Script tag"
        icon={<Code2 className="size-3.5" />}
        description="For an app that should always carry the recorder, such as staging. It must be the first script in <head>, before the app’s first request."
        action={<ProjectSelect projects={projects} value={chosen?.id} onChange={choose} all={false} className="w-40" />}
      />
      <div className="grid grid-shrink gap-3 p-5">
        {!chosen ? (
          <Notice>Add a project first. The script sends its sessions with that project’s upload key.</Notice>
        ) : key.data ? (
          <Code
            lang="html"
            copy
            code={`<script src="${origin}/b.js" data-key="${key.data}" data-build="COMMIT_SHA"></script>`}
          />
        ) : key.isLoading ? (
          <Spinner className="py-4" />
        ) : key.error ? (
          <Problem error={key.error} />
        ) : (
          <Notice>{chosen.name} has no upload key yet. Make one under Projects.</Notice>
        )}
      </div>
    </Card>
  )
}

const megabytes = (bytes: number): string => `${(bytes / 1_048_576).toFixed(1)} MB`

/** Uploading maps is a build step, so that is what this shows. The list says whether a build's maps landed. */
function SourceMaps() {
  const { user } = useSession()
  const { data: builds, isLoading, error } = useSourceMaps()
  const remove = useDeleteSourceMaps()
  return (
    <Card>
      <CardHeader
        title="Source maps"
        icon={<FileCode2 className="size-3.5" />}
        description="With them, a console error names your own file and line. Send one build’s maps after building it, under the build id the recorder is given. They are never served to a browser."
      />
      <div className="grid grid-shrink gap-3 p-5">
        <Code
          lang="bash"
          copy
          code={`for map in dist/assets/*.map; do
  curl --fail -X PUT --data-binary "@$map" \\
    "${here('')}/api/sourcemaps/$COMMIT_SHA/$(basename "$map")"
done`}
        />
        <Problem error={error ?? remove.error} />
        {isLoading ? (
          <Spinner className="py-4" />
        ) : builds?.length ? (
          <ul className="grid gap-1.5">
            {builds.map(entry => (
              <li
                key={entry.build}
                className="flex items-center gap-3 rounded-lg border border-[var(--border)] px-3 py-2 text-xs"
              >
                <span className="min-w-0 truncate font-mono font-medium">{entry.build}</span>
                <span className="shrink-0 muted tabular-nums">
                  {entry.files} file{entry.files === 1 ? '' : 's'} · {megabytes(entry.bytes)}
                </span>
                <span className="flex-1" />
                {user.owner ? (
                  <Button
                    size="icon"
                    variant="ghost"
                    aria-label={`Delete the source maps for ${entry.build}`}
                    disabled={remove.isPending}
                    onClick={() => remove.mutate(entry.build)}
                  >
                    <Trash2 className="size-3.5" />
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        ) : error ? null : (
          <p className="text-xs muted">None yet. Sessions work without them, and their stack traces stay bundled.</p>
        )}
      </div>
    </Card>
  )
}
