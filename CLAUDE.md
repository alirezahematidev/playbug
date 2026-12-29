# CLAUDE.md

Guidance for working in this repository.

## What this is

Playbug records a browser session in one environment and replays it in another. QA
records a bug; a frontend engineer opens a link and lands in the same state on their own
dev server, with the recorded API responses served back to their app.

The whole product rests on one mechanism: **a session is a portable, replayable network
log plus a DOM recording.** Every feature is downstream of that: the cause finder, the
comparison, the edited replay, the Playwright test and the MCP tools are all readings of
one capsule. Before adding anything, check whether it falls out of the mechanism already
there.

**It is an open source npm package, and it runs on the machine of whoever installs it.**
`npm install -g playbug`, then `playbug`: no server, no account, no database to set up.
Everything is in `~/.playbug-cache`. `playbug --share` lets people on the network report to it. There
is no deployed version: no image, no Postgres or S3, no sign-in. A feature that needs one of those
is the wrong feature.

## Layout

```
packages/core        schemas (zod), redaction, signature, cause, compare, walk, storm, shape,
                     HAR + curl + Playwright export, page↔panel protocol, theme.css
packages/agent       browser recorder; built as two self-contained IIFEs
packages/server      Hono API on an embedded Postgres and a folder, people, vault, Jira, Teams, MCP
packages/dashboard   React 19 + Tailwind v4 SPA
packages/cli         `playbug`, published as `playbug`; bundles agent, dashboard and extension
                     into public/
extension            MV3: React side panel, background worker, MAIN-world bridge
apps/demo            sample app used to exercise record and replay
assets               the playbug logo, at the sizes Chrome asks for
```

`core` is the only package everything else depends on. Nothing depends on `dashboard`
or `extension`.

`assets/` is the only copy of the logo. `playbug.svg` is the master and the only thing drawn
by hand; every PNG beside it is output from `node scripts/make-icons.mjs`. The 16px one
has no legs, because they do not survive that size.

## Who each half is for

**The panel is for people who test, and the dashboard is for people who write the code.** Say
what broke in the panel the way a tester would ("Loading products, server error", from
`plain.ts`), with the request small beneath it. A status code, a header or JSON is never the
first thing there. The dashboard is the other way round: types, field paths, curl, a key for
everything. A screen that is right for one is wrong for the other.

## Rules that are load-bearing

### In the browser

**The agent must stay a classic script with no module syntax.** It is loaded with a
plain `<script>` tag so it installs before the app's first request. If it were an ES
module it would be deferred, and the initial page load — the requests that usually
matter — would be missed. CI asserts this with `node --check` and a grep.

**Redaction runs in the browser, never on the server.** Credentials must not travel at
all. `packages/core/src/redact.ts` is deliberately over-broad; widening it is cheap and
narrowing it needs a real reason. It has the only tests that must never be deleted. The
review step before Send can add redaction and never take it away.

**Replay is armed before the interceptor is installed.** `client.ts` captures the native
`XMLHttpRequest` at module load and fetches the capsule synchronously. Reordering this
silently breaks replay — it fails by recording nothing, not by throwing.

**A walk writes nothing real.** `walker.ts` does the recorded steps inside a developer's own
app, and the API behind that app may be a shared one. While it runs the recorder is `sealed`: a
write with no recorded answer is refused, a form is not submitted, and a storm puts
`localStorage` back at the end. Reads still go through. A step it cannot find is said, and the
verdict is then "not sure", because a page that was never reached is not a page that is fixed.

**The allowlist fails closed, and the panel always offers a next step.** Playbug runs only
on sites a project lists. `packages/core/src/sites.ts` is the one opinion about whether a
page is listed: the extension registers its content scripts from it, the server checks
every upload with it, and `*` alone is refused. A site nobody listed gets no agent at all,
rather than one that decides to keep quiet. The panel says so and offers "Ask to record
this site", or "Turn Playbug on here" for the owner; a dead end there is a bug report that never happens.

**What the always-on buffer may hold is bounded.** On a listed site the agent keeps the
last seconds of the DOM and the requests since load, so "Report what just happened" works.
rrweb runs only in the tab in front. Nothing may widen this to an unlisted site.

**A recording belongs to the browser, not to a page.** QA follows a bug out of a list
into a detail page, into a second tab for the payment provider, and back. Every one of
those is a different document with its own `Recorder`, and two of them are on different
origins, so there is nowhere in page-land the whole session can live: `sessionStorage`
and IndexedDB both stop at the origin. The session is held in the service worker — the
record in `chrome.storage.local`, deliberately small because Chrome hands it to every
listener on every write, and the slices in the worker's IndexedDB, because that same
broadcast would otherwise ship megabytes of rrweb events to every tab. Four parts of
that are load-bearing:

- **Flushes are small and frequent (`FLUSH_INTERVAL_MS`), never one big handoff.**
  Handing the whole recording over at `pagehide` loses all of it whenever that last
  asynchronous write does not get out of a document being torn down. Losing 1.5s is a
  gap; losing the session is the bug report QA cannot re-file.
- **`sessionStorage` still carries the tail**, under the key the dying document would
  have flushed it as, so if that flush *did* land the next document's re-park overwrites
  it. The worker counts a key once (`putSlice` returns `fresh`) or the panel's meters
  read double.
- **Only one document records the DOM.** rrweb numbers nodes per recorder, so two pages
  recording at once put two id spaces in one stream and the replay mutates nodes
  belonging to the other document. The worker names the active tab as `owner`; everyone
  else keeps recording network and console and stops rrweb.
- **A page joins only when it is named owner.** Joining on the broadcast alone would
  patch every tab somebody has had open since Tuesday the moment they press Record.

**Every meter the panel shows is local plus the session's.** `state()` adds
`counted(field)` — the larger of what this document has parked and what the worker says
the session holds — to what this document is still holding. A count that ticks backwards
when a flush lands, or resets when QA changes tab, is indistinguishable from the session
being thrown away, which is the most alarming thing this panel could show somebody four
minutes into reproducing a bug. `Following` exists for the same reason: the session is
live but this page has not been handed it yet, and "Start recording" would be a lie.

**A finished report is in the outbox before the upload starts.** It is written to the
worker's IndexedDB, and removed only when the server confirms it. Uploads are idempotent
by capsule id, so a retry after a lost answer cannot make two sessions.

### On somebody's own machine

**`playbug` reads nothing from the folder it is run in.** That is usually a project with a `.env`
of its own, and what is in there belongs to their app.

**Nobody signs in, so where a request came from is the only proof there is.** The owner is whoever
is at the machine: both ends of the connection are on it, the address says so, and no header says
somebody passed it on. Anything unsure is not the owner. Everybody else is a name they typed,
which is a label and never a proof, so nothing may be guarded by it.

**Another website is not somebody.** With no sign-in, a page open in the same browser could read
everything here. `identify` refuses a `Host` that could be a website's own name pointed at
127.0.0.1, and an `Origin` that is not ours. CORS is open only on the routes a recorder in a page
needs.

**One process to a folder.** The embedded database is files, and two processes writing them
lose everything in there. `claim()` takes `running.json` before the database is opened, and a
second `playbug` opens the first one in the browser instead.

**It listens on this machine alone until `--share`.** Two Playbugs do not talk to each other: a
colleague's bug arrives because their extension is pointed at this one, with a name they gave.
Everybody who can reach a shared one can read all of it, and the terminal, the People page and
the guides say so. `--share` shows the machine's `.local` name before its address, and builds
links from the address: some networks do not carry the name, and by name nobody is the owner.
The network address is plain http, where a browser has no `navigator.clipboard`; copy with
`copyText`.

**The extension is loaded from `~/.playbug-cache/extension`,** never from the package, whose path
changes with every update and with npx is a cache. It is written over and never emptied first,
because Chrome reads those files while the panel is open.

### On the server

**Every route says who it is for.** `allow()` in `access.ts` is the only guard, and
`access.test.ts` walks the route table and fails on a route without one.

| Credential | Held by | Can |
|---|---|---|
| Being at the machine | the owner: dashboard, extension, scripts, a coding agent | everything |
| A name, in `x-playbug-name` | anybody else on the network | read, report, comment, triage and file. Not settings, projects, secrets or test accounts |
| Upload key | a page's `<script>` tag | add sessions to one project, from that project's sites |
| Replay token | a link | read one session's requests until it expires or is revoked, and say how its own walk went |

**No page ever holds a credential but its upload key,** and no page is told who is recording it.

**A person is made by the first thing they do, not the first thing they read.** `find` for a GET,
`named` for a write. A tab still asking under a name somebody has just changed would otherwise bring
the old one back.

**Secrets are write-only and encrypted, and there is no fallback.** Jira tokens, Teams
webhooks and test accounts go through `Vault`, sealed with the key `playbug` made for itself in
`~/.playbug-cache/secret.key`. The API says whether a secret is set and never
hands it back. Each is stored with the host it was given for and refused for any other,
or anybody could point the Jira address at their own server and press Test.

**A test account is the owner's alone, and refused on production.** It hands over real cookies.
Checked by the server, not by the panel.

**The recording is written before the row.** A row always points at something. An upload
that died in between leaves a blob nobody points at, and the sweep takes those once they
are older than any upload.

**Migrations are numbered SQL.** `packages/server/migrations/`,
applied in one transaction at startup. Never edit one that has shipped; add the next.

**What Playbug learns about an API is names and types.** `shapes` holds the path of a field, its
type and how many sessions had it. A value never goes in, so nobody has to ask what is in there.

**What a page says about its walk is evidence, not a verdict.** `POST /replay/:token/result` is
public, because the page has only its link. It stores what was seen, bounded, and the server
draws the conclusion itself in `judgeWalk` each time it is read.

**Tests use the real SQL.** PGlite in memory, the database people run. No query is mocked.

### Jira and Teams

**Jira holds tickets, not sessions.** A ticket links to its session. Nothing is read back
out of Jira except its status. (`playbug import --jira` reads version 1's attachments, once.)

**A ticket is never the reason a report is lost.** The session is saved first. If Jira is
away the ticket waits in `jira_outbox` and is filed when it is back, once: `once()` and the
key on the session are what stop a double press making two.

**No ticket is filed with links that lead nowhere.** With no public address, filing
is refused, because every link in it would say `localhost`.

**The Jira client goes where Jira really is.** A proxy that redirects `http://` to
`https://` turns a POST into a GET with no body, so creating an issue came back 405 while
every read looked fine. `jiraBase` probes once per address, with redirects off, and every
request goes to the origin that answered.

**A Jira call with no token is refused before it is sent.** Jira does not reject a request
without credentials. It answers as an anonymous visitor, who sees no projects, and the
error says the project does not exist.

**Saying it in Teams may never fail the thing it announces.** Every call is `void`ed and
degrades to a warning that names what was not sent. The webhook's address is itself the
credential, so it is a secret like any other and never appears in an error.

### Reading a session

**A guess says that it is one.** `findCauses` answers `likely` only when the recording
shows it, and `possible` otherwise, and the page words the two differently. A confident
wrong answer costs more than none: somebody spends the afternoon on it.

**A number with nothing under it is null, never zero.** "No bug was fixed" and "bugs are
fixed instantly" must not draw the same chart. `Number(null)` is `0`, which is how this
goes wrong.

**An edited replay always says it is edited.** In the dialog, in the list of links and in
the page. What the server really sent is never overwritten.

## Before you call a change done

**Fix the class of bug, not the instance.** A change here almost never stays in one file.
Before finishing, sweep the whole project for the same mistake and for anything the change
just broke:

- **Grep every caller** of a function you touched, across all packages — not only the one
  the task mentioned. The same wrong pattern is usually in three places.
- **Check the packages that copy artefacts.** `packages/cli/public/` holds built copies of
  the agent, the dashboard and the extension; `extension/dist/` holds a copy of the agent. Editing a
  source file and not rebuilding those means the running system keeps the old behaviour
  and nothing tells you.
- **Trace the change across the boundary.** Most features here span
  agent → server → dashboard → extension. A schema field added in `core` that is not
  handled in all four is a silent data loss, not a compile error.
- **Run `pnpm check` and `pnpm build`, then `pnpm test:browser`, and then use the thing.** A
  change to the agent, the interceptor or the store is not done until record → replay has
  been run.
- **Read the errors you are shown.** A lint or type error in a file you did not touch is
  usually a real bug the change exposed, not noise to be suppressed. Suppressions need a
  written reason, and "the linter complained" is not one.

When you find a bug adjacent to the task — a stale comment, a wrong dependency array, a
missing `await`, an unhandled rejection — fix it or write it into `TODOS.md`. Leaving it
noted-but-unfixed is acceptable; leaving it unmentioned is not.

## Stability is the feature

It runs on machines we never see, and half of it inside somebody's app while they are already
debugging it — a bug here is a bug in their bug
reporting. It costs them the session they were trying to file, and they will not file
another one.

**The failure mode of this product is silence.** An empty capsule uploads. A replay that
matches nothing renders a blank page. A dropped exchange throws nothing. So: every
`catch` either records what it swallowed or surfaces it — `track()` logs, the recorder
warns into the session's own console log, the panel says what it could not do. A swallowed
error with no trace is the one thing that must never be added.

**Never break the page you are recording.** The agent patches `fetch`, `XHR`,
`history`, `console`, `WebSocket` and `EventSource` inside someone's app. Anything that
can throw there degrades to *not recording*, never to *the app is broken*. A page that
works worse with the agent installed than without it is the end of the product.

**The capsule is a wire format.** An agent embedded in a customer's app is not upgraded
when the server is. Schema changes are additive, defaults cover the missing key, and a
capsule recorded a year ago still has to render — `untracked` and `frames` are the
precedent. A field that is only handled by the version that wrote it is data loss.

**A release is a pair.** Playbug and its extension carry one version, are only tested
together, and ship in one npm package. The release workflow publishes the very file that
`test:package` installed and used. Add permissions
rarely and all at once: Chrome turns a hand-installed extension off until its owner accepts
new ones.

**Nothing may fail open on the security boundaries.** Redaction, the allowlist, who the owner is,
the vault and its hosts, test accounts on production, and replay links are load-bearing; if one
cannot be evaluated, refuse rather than continue. Every other failure should degrade rather
than stop.

## The UI bar

The dashboard and the extension panel are the product for everyone except the person who
installs it. Hold them to a standard.

- **Every interactive element gets all its states**: hover, `focus-visible`, active,
  disabled, and loading where an action is async. A control that looks identical before
  and after a click reads as broken.
- **`cursor: pointer` on anything clickable.** Set once in `styles.css`; if a new
  interactive pattern is not covered by those selectors, extend the rule rather than
  adding a class.
- **Nothing shifts layout after load.** Reserve space for async content; a spinner that
  collapses into content of a different height is a bug.
- **Empty, loading and error states are designed, not defaulted.** Every list and panel
  needs all three. `Empty` exists for this and should say what to do next, not just
  "no data".
- **Responsive down to a phone.** The dashboard is checked at 400px; the extension panel
  lives at roughly 360px and never gets more.
- **Keyboard reachable.** Radix handles the popups; anything hand-rolled needs its own
  focus management and an `aria-label` on every icon-only control.
- **Two themes, and colour goes through them.** See [Nocturne](#nocturne-the-theme).
  Look at a change in both.
- **Motion is feedback, never decoration.** Short, interruptible, and never blocking a
  user action.

Before finishing UI work, look at it: build, run it, open the affected screens, and check
them at a narrow width. Console warnings during that pass count as bugs.

## Conventions

- **Comments explain why, not what.** Most comments in this codebase mark a decision
  that looks wrong until you know the constraint. Keep that ratio.
- **No control is the browser's own.** `Select`, `DropdownMenu`, `Dialog` and `Tooltip` in
  `components/ui/` wrap Radix. `Box`, `Check`, `Disclosure`, `NumberInput`, `SearchField` and
  `Toggle` are ours, and are buttons with a role, so a screen reader hears what it always did.
  Only the text itself is typed into a real `input` or `textarea`.
- **`data-tip`, never `title`.** `tips.ts` draws it, after a wait and on focus too. `data-cut` is
  the same for text that may be cut off, and shows only when it is.
- **Widths belong to the layout, not the control.** `w-full` in a shared class beats
  `w-auto` at the call site regardless of order. `cn()` (clsx + tailwind-merge) lets a call
  site override anything a component sets by default.
- **`cursor: pointer` is set once in the stylesheet** for every interactive selector.
- **No ORM.** Plain SQL, in `db.ts` and beside the feature that owns it.
- **zod at trust boundaries only** — uploads, settings, API input, the environment. Not
  between internal functions.
- **The API client is typed from the routes.** `hc<Api>` in the dashboard and the
  extension, so a server change that breaks either fails `tsc`. Do not type an answer by
  hand; the one exception is the capsule, and it says why.
- **What is on screen is in the address.** Tabs, filters, the open request. A link to what
  somebody is looking at must be the address bar.
- **oxlint lints and oxfmt formats** (`pnpm lint`, `pnpm format`). No semicolons. A
  suppression is `oxlint-disable-next-line <rule> -- <reason>`.
- **Say it in plain words.** The screens and guides are read by people who test and people
  who fix, often not in their first language. Short sentences, and no word they would have
  to look up.

## Nocturne, the theme

`packages/core/src/theme.css` is the only place a colour is written, for the dashboard and
the panel both. Dark is the default, and each colour is one `light-dark()` declaration, so
one that exists in only one theme cannot be written.

- Use the names: `canvas`, `surface`, `raised`, `sunken`, `line`, `fg`, `muted`, `subtle`,
  `accent`, `fill`, `glow`, `mark`, `leaf`, `danger`, `warning`, `info`, and their `-wash` fills. CI fails
  on a raw hex in a component.
- Ultraviolet is what somebody can do: `accent` is its text and lines, `fill` is a button of it,
  which white has to be readable on. `glow` (cyan) is only the end of a line of progress. Yellow
  (`mark`) is only what QA marked and what a search matched.
- Text clears 4.5:1 on what is under it, in both themes. A `-wash` is a fill, never text.
- Geist and Geist Mono, with Vazirmatn behind both for Persian. Put `dir="auto"` on
  anything a person wrote.

## Commands

```bash
pnpm build        # all packages + extension
pnpm check        # lint + typecheck + test
pnpm serve        # `playbug` from this checkout, with everything in .playbug
pnpm dev          # dashboard with HMR on :4478; needs `pnpm serve` beside it for /api
pnpm demo         # sample app on :5173
pnpm test:package # pack it, install the tarball somewhere empty, use it, share it
pnpm test:browser # replay, walk and mount at once, then the dashboard, then the extension
SMOKE_ONLY=triage pnpm test:dashboard          # one part: setup, triage, filing, network, deep, screens
pnpm test:dashboard --shots <folder>           # and a picture of every screen. SMOKE_THEME=light for the other theme
node scripts/extension-smoke.mjs --shots <folder>   # the panel at 360px, in both themes

node scripts/make-icons.mjs                    # after changing assets/playbug.svg
node scripts/seed-sessions.mjs --count 14      # realistic sessions for UI work
pnpm release                                   # check, bump, build, browser tests, tag, push
```

## Verifying a change

Unit tests cover the arithmetic, the SQL and every route's refusals. The browser suites
cover what people do, and each asserts what was *stored*, not only what the screen says:
an empty capsule uploads and renders a blank page perfectly happily. They need Chrome for
Testing (`npx @puppeteer/browsers install chrome@stable`, or `CHROME_PATH`), because
branded Chrome refuses `--load-extension`.

- **`test:replay`** records through the widget, kills the API, and opens the replay link.
  Run it after touching the agent, the interceptor, the widget or the store.
- **`test:walk`** records a purchase that ends in an error, lets the page walk itself back to
  it, on code that has the bug and on code that does not, and stresses it. Run it after touching
  `walk.ts`, `storm.ts`, `find.ts`, the walker or `sealed`.
- **`test:extension`** loads `extension/dist` into Chrome and drives the panel.
- **`test:package`** is what npm hands out: no repository in reach, an empty home folder, and a
  project with a `.env` of its own. Run it after touching the CLI or what goes in the package.
- **`test:mount`** serves the dashboard under `/playbug/`, as behind somebody's nginx.
- **`test:dashboard`** goes from setup to a filed ticket, has a second person say their name,
  and opens every screen at 400px and 1280px. A console warning or a page that scrolls sideways fails it.

By hand, before a release: record at `http://localhost:5173`, set `apps/demo/api/mode.txt`
to `dead`, and press **Reproduce locally** on the session. If the app still renders its
products with the API returning 500s, record and replay both work.

A script on this machine is the owner. For somebody on another one, `playbug.guest(name)` and
`openPage(…, { elsewhere: true })` send the header a proxy would.

## Releasing

`docs/releasing.md` is how a version gets to npm.

## Traps

- **Editing the agent and not rebuilding the CLI.** `packages/cli/public/` holds copies of
  the agent, the dashboard and the extension, and `extension/dist/` one of the agent. Run
  `pnpm --filter=playbug build`.
- **"koala" is version 1's name.** It stays only where version 1's own files are read:
  `koala.db`, and the `koala-session` label and `koala-session-` and `koala-dom-` attachments in Jira. Renaming those makes
  an import find nothing.
- **Absolute URLs in the dashboard.** It is served from `/` or from a path prefix, so
  `/api/…` can reach somebody else's app. Assets are relative (vite `base: './'`), the
  server injects `<base href>` from `PLAYBUG_PUBLIC_URL`, and anything building a URL goes
  through `mounted()` or `publicUrl()`.
- **A callback given to `mutate()` is dropped when the component goes away.** So a `key`
  that changes when the save lands loses its own `onSuccess`. Put it on the mutation, or
  keep the key.
- **`placeholderData` answers with the last question's rows.** Enter in the palette opened
  whatever was listed before the words. Check `isPlaceholderData` before acting on a row.
- **A clamped or scrolling child of a scrolling grid shrinks to nothing** once the content
  is taller than the grid. `auto-rows-max` on the grid. And a grid column does not shrink
  below its content without `grid-shrink`, which is how a page ends up scrolling sideways.
- **A window opened after an `await` is a popup** and is blocked without a word. Open it on
  the click, and send it somewhere afterwards.
- **Radix `Select` rejects an empty option value.** "No filter" needs a real sentinel
  (`'any'`). An empty string silently renders the placeholder.
- **Jira Cloud-only endpoints.** `/project/search` and `/issue/createmeta` 404 on Server
  and Data Center. Check both.
- **`response.clone()` before reading a body, and before the first `await`.** Once the app
  consumes the body, `clone()` throws and the whole exchange disappears. Every capture
  promise goes through `track()`, which catches and logs.
- **The interceptor has no error event.** Requests are banked in `pending` on the way out
  and flushed as failures if nothing comes back; keep that reconciliation intact or "the
  API went down" records nothing.
- **`executeScript` drops every `null` in its `args`.** A storage key meant to be removed simply
  never arrives, and signing out does nothing. Send what goes as its own list. And wait for it
  before a reload: a message to the page loses that race.
- **rrweb-player's controller is off.** The transport drives the player through its
  imperative API, and rrweb scales the recording into whatever box it is given.
- **rrweb nodes returned from a page to a test are not plain values.** In the browser
  suites return `!!find(…)`, never the element: React hangs its tree on it, and the answer
  never arrives.
