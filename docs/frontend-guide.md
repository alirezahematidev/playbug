# Playbug for frontend engineers

A QA session arrives as a link. Opening it puts your app into the exact state QA saw —
on your machine, with your breakpoints, your source maps, and the backend switched off.

---

## Before your first session

Run `playbug` to open your own, or open the address of the one a colleague shared with you. On your profile,
under **Your dev servers**, say where each app runs on your machine. Replay links you
open go there.

To get a Playbug of your own: `npm install -g playbug`, then `playbug`. For QA's bugs to arrive
in it, run `playbug --share` and send them the address it prints. Nobody signs in, so everybody on
that network can read your sessions while it runs.

---

## The Issues panel

`/issues` mirrors the Jira backlog for your configured project, annotated with **which
bugs have a recorded session and which do not**. The ones with no reproduction are the
ones you would otherwise be chasing QA about, so they are counted at the top.

It is not read-only. From here you can **create** an issue, **edit** its summary,
priority, labels and assignee, **move it through your workflow**, **comment**, and
**delete** it — every one written straight to Jira. Deleting also detaches any session
that pointed at it.

Filter by type, status, priority, assignee and whether a reproduction exists; sort by
updated, created, priority, status, key or assignee. Search runs as JQL `text ~ "…"`
against Jira, not against local sessions — the generated JQL is printed under the list
so you can see exactly what was asked.

## Working a session

Open it from the Inbox. The row of cards at the top is the short answer: what QA expected,
what they say is the bug, and what Playbug thinks caused it. Click a card and the video, the
list and the open request all move to that moment.

**Why it broke** is worked out from the recording. When the page threw `Cannot read
properties of null (reading 'amount')`, Playbug looks for the answer that carried the null
and opens it on that field. **Perhaps why it broke** is the same thing with less to go on,
so check it before you believe it.

### Reproduce locally

The button at the top right. **In your app** asks for the address of your dev server, and has
three things to do with it:

- **Walk me there.** Your app opens and the recorded steps happen by themselves: the clicks,
  the typing, the pages. At the end it says **It still happens** or **The bug is gone**, from what
  your page threw, logged and showed. When it could not do a step, it says **Not sure**, and
  never "fixed". The answer is on the session too, where **Mark as fixed** is one press.
- **Open the replay.** Your page with the recorded answers. You take it from there.
- **Stress it.** The same walk again and again, with one thing broken each time: an answer that
  is a 500, one with nothing in it, one field that is `null`, no answer at all. You get a grid
  of what your page survives. Open a red square and press **Use this answer in my replay** to
  land in exactly that state with your debugger open.

A walk and a stress run send nothing real. A write the recording has no answer for is refused,
and what your app keeps in `localStorage` is put back afterwards.

All three open the recorded page with `?playbug=<token>` on the end. The recorder takes over
`fetch` and `XMLHttpRequest` and gives your app the answers QA's browser got, so:

- you need no staging access and no seeded database
- your API server can be off
- the same broken state comes back every time

The bar on the page counts what was served and what was **unmatched**. Unmatched means your
local app asked for something the recording does not have, usually because the code has
changed since. Those requests go to the real network.

**Get a link** makes the same thing for somebody else. It opens this session and nothing
more, works for as long as you choose, and can be revoked from the same place.

**As a test.** A Playwright test with the recorded answers inside it. It fails while the
bug is there. Commit it with the fix and it stops the bug from coming back.

**With a coding agent.** Claude Code, Cursor and anything else that speaks MCP can read a
session by itself. **Make the command** gives you one line to run, once. After that, paste
a session link and ask for the fix: the agent reads the failing request, the stack with
real file names, the steps, what is unusual in the answers, and the failing test.

### Inspect: where does this come from?

Press `I`, or **Inspect** above the video, and click anything on the recorded page. Playbug
finds the answer that carried it and the field it was in: click `122.00` and get
`total.amount` in `GET /api/carts/:id`. Click that, and the request opens on the field.

It works the other way too. Beside a value in an answer, **On the page** shows where that
value was on the screen.

It compares what is written with what was answered, allowing for how apps print money, dates
and numbers. Something the page worked out by itself has no answer to find, and it says so.

### Network

The tab a session opens on when it has requests.

- **Search reaches into the bodies**, not only the addresses. Narrow it with `is:failed`,
  `is:slow`, `status:5xx`, `method:post`, and the rest behind the **?** in the box.
- **Worth a look**, at the top, says what is odd without being asked: a call made twice, an
  empty list, a field that turned null between two answers.
- **By endpoint** groups forty calls into eight rows.
- Open a request for its answer as a tree you can search. **Copy** gives it to you as curl,
  as `fetch`, or as a mock.
- **Compare** puts the session beside one where the same thing worked, and lists only what
  differs: the status, a missing field, a header.
- **Edit answer** changes what a replay gives your app. Put the missing field back and
  replay: if the page works, the bug is in the API. The replay always says it was edited.

WebSocket and server-sent messages are on the **Streams** tab, one block per connection.

Requests answered by a service worker are the one thing not covered. The recorder never
sees them, so they are neither recorded nor replayed. **Reproduce locally** says so when a
session used one.

### The API, as it really answers

**API** in the menu lists every endpoint your sessions have seen, with what each field was: its
type, how often it is there, how often it is `null`. **Copy the type** gives you TypeScript.
Playbug learns names and types only, never a value.

A session is compared with that on its own. When an answer has a field that is `null`, missing
or another type than in the other sessions, the card at the top says so, with the numbers:
*Not so in 14 of 14 other sessions*. A field that changed for everybody since a build is
marked in the list.

### Seen before

At the top of the **Details** tab, when the same failure is in more than one session. It
says which build the request last worked in, which build it first failed in, and who fixed
it if somebody did. That is usually the range of commits to look at.

If a bug that was marked fixed is recorded again, the session says so first, and whoever
fixed it is told. When the session comes from the build the bug was reported in, Playbug says
that instead: the fix may only need deploying.

This depends on builds having names. See [`data-build`](#installing-the-agent-in-your-app).

### Console

Everything logged during the session, with stack traces.

`index-B4f2.js:1:48213` is not something anyone can act on, so upload your source maps once
per build and the frames become real files and lines. The command is under
**Settings → Install → Source maps**. Maps stay in Playbug and are never sent to a
browser. Without them the traces stay bundled, and nothing breaks.

### Steps

What QA did, with times. The same list runs beside the video and follows it. Elements are
named by `data-testid`, then `id`, then their visible label, so test ids make these read
much better.

### Jira

File a ticket from the session, or link it to one that already exists. Playbug shows similar
tickets before you file, so the second report of a bug joins the first. Marking either side
fixed marks the other.

### Discussion

Ask QA a question next to the evidence. `@name` tells somebody. A comment can be copied to
the Jira ticket as well.

### When it is fixed

Mark it **Fixed**. The reporter is told and checks it, and marks it **Verified** or reopens
it. If you cannot reproduce it, say so with what you tried, and they know what to add.

To check many at once, choose **Include in regression runs** in the menu of each session.
`pnpm verify:sessions` replays those against your dev server with no window, and reports
whether the errors they recorded still happen:

```bash
pnpm verify:sessions --dev-server http://localhost:3000
# somebody else's Playbug: which one, and who you are there
pnpm verify:sessions --server http://192.168.1.20:4477 --name "Sara" --dev-server http://localhost:3000
```

It exits with an error when anything still fails, so it can stop a merge. A replay that
matched nothing is reported as inconclusive, never as fixed.

---

## Getting around

| | |
|---|---|
| `⌘K` or `Ctrl K` | Find a session, go anywhere, or do what the open page can do |
| `j` `k` or the arrows | Move through the inbox. The preview follows |
| `Enter` | Open the session |
| `x` | Select it. `a` assigns it to you |
| `/` | Search |
| `i` | In a session: click something on the page to find where it came from |
| `Space`, `←` `→` | In a session: play, and five seconds back or forward |

Filters and tabs are in the address, so any list or session can be sent as a link. Save a
list you use often as a view, for yourself or for everybody.

---

## Installing the agent in your app

**You may not need to.** QA using the Chrome extension needs nothing from you. Install
the agent only if you want the recorder present for everyone on staging, or if you want
`?playbug=` replay links to work without the extension.

Copy the tag from **Settings → Install**. It carries your project's upload key:

```html
<script src="http://localhost:4477/b.js" data-key="playbug_ingest_..." data-build="COMMIT_SHA"></script>
```

The key can send sessions to that one project and nothing else, so it is safe in a page.
The owner of the Playbug can replace it under **Settings → Projects**. For an app that is not on
the same computer, start Playbug with `--share` and use the address it prints.

**It must be the first script in `<head>`.** Not deferred, not a module, not at the end
of `<body>`. The recorder patches `fetch` and `XMLHttpRequest`, and anything your app
requests before it loads is invisible to the recording — which usually means the exact
requests that matter.

Setting `data-build` is worth the two minutes. It is the difference between "this is broken"
and "this broke in the build from Tuesday".

---

## How replay decides what to serve

Requests are keyed on `METHOD /path?query` — host deliberately excluded, so a session
recorded on `staging.acme.com` matches the same calls on `localhost:5173`.

Responses are served in original call order. If the same endpoint was called three
times, you get the first, second and third recording in that order. Past the end, the
last matching response repeats, so polling and refetches do not fall off a cliff.

A request with no recording at all falls through to the real network and increments
`unmatched`. That is a signal, not a failure: your local code is doing something the
recording never did.

WebSocket and EventSource connections replay the same way: the app opens one, and it is
answered from the capsule — frames arrive with the gaps they were recorded with, so an
app that batches or debounces behaves as it did. Its own `send()` goes nowhere; those are
in the capsule as sent frames. A connection with nothing recorded for it falls through to
the real network like an unmatched request.

**Not covered:** service worker traffic passes straight through. Binary responses and
binary stream frames are recorded as metadata only, and one session records at most
512 kB of frames — past that the console log says so and the rest are dropped.

---

## Making sessions more useful

**Add `data-testid` to interactive elements.** The step list falls back to visible text,
which breaks under translation and is noisy for icon buttons.

**Set `data-build`.** Sessions become searchable by release.

**Configure redaction for your domain.** Settings → Recording. Credentials are already
covered; add anything else that should not travel between machines.

**Watch the retention setting.** Sessions carry DOM recordings and response bodies.
Default is 30 days. Set it to 0 only if you know where the disk is going.

---

## Development

```bash
pnpm install
pnpm build            # every package plus the extension
pnpm check            # lint, typecheck, test
pnpm serve            # run the built CLI

pnpm --filter=@playbug/dashboard dev   # dashboard on :4478, proxies the API to :4477
pnpm --filter=demo dev                    # sample app on :5173 with its own API
```

The demo app is the fastest way to see it work: run `pnpm serve` and `pnpm demo`, record
a session, then edit `apps/demo/api/mode.txt` to `dead` and open your replay link. The
API returns 500s and the app still renders.
