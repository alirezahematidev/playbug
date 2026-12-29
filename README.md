# Playbug

**QA sends the developer the exact session, not a description of it.**

QA records a bug once. The developer opens a link against their own dev server and lands
in the same broken state — same API responses, same route, same viewport — with their own
breakpoints and source maps. No staging access, no database seeding, no steps-to-reproduce
prose, no "works on my machine".

```bash
npm install -g playbug
playbug
```

Playbug starts on your own machine and opens in your browser. There is no server to deploy, no
account to make and no database to install. Everything is kept in `~/.playbug-cache`.
Or without installing: `npx playbug`. It needs Node 24 or newer.

📖 **[QA guide](docs/qa-guide.md)** · **[Frontend guide](docs/frontend-guide.md)** ·
**[Install the extension](docs/install-extension.md)** · **[Releasing](docs/releasing.md)** · **[Roadmap and known gaps](TODOS.md)**

---

## How it works

A session is a portable, replayable **network log plus a DOM recording**. Everything else
falls out of that.

| | QA does this | The developer gets this |
|---|---|---|
| **Reproduce** | Presses Record, hits the bug, presses Stop | A link that replays it locally with the backend switched off |
| **Explain** | Writes one sentence | Every request and body, every console error, every click, the build id |
| **Show** | Nothing extra | A DOM replay of what QA actually saw |
| **Reach a state** | Flips an endpoint to slow / fail / empty / offline | A session that says which endpoint was forced |
| **Get there** | Nothing extra | Their own app doing the recorded steps by itself, and saying whether it still happens |
| **Find the cause** | Nothing extra | The answer that carried the null, opened on the field |
| **Ask the screen** | Nothing extra | Click a number in the video, get the endpoint and the field it came from |
| **Know the API** | Nothing extra | What every endpoint really answers, and which field was not like that before |
| **Break it further** | Nothing extra | The same walk with every answer broken in turn, and what the page does not survive |
| **Prove the fix** | Checks it when told | A Playwright test that fails until the bug is gone |
| **Know its history** | Nothing extra | The build it last worked in, the build it broke in, and who fixed it before |
| **File it** | One click | A Jira issue with the link, steps and failures |

A coding agent can do the developer's half: `claude mcp add` connects Claude Code to Playbug,
and a session link is then enough to go from the report to a failing test.

QA installs a Chrome extension and needs nothing from a developer. It records on the sites
your team lists in a project, and follows them between tabs and origins: the session
belongs to the browser, not to a page. Any other site gets no agent at all.

## Getting a colleague's bugs in your dashboard

Each Playbug keeps its own sessions, and two of them do not talk to each other. For a bug that
A reports to show up in B's dashboard, A's extension sends to B's Playbug:

1. **B** runs `playbug --share`. It prints the computer's name on the network, such as
   `http://sara-macbook.local:4477`, and its address, such as `http://192.168.1.20:4477`. Some
   networks do not know the name. The address works there.
2. **A** opens that address, says their name, and gets the extension from **Settings → Install**.
3. **A** opens the panel, and gives it the same address and the same name.

What A reports is then in B's inbox, under A's name. If B's Playbug is off when A presses Send,
the extension keeps the report and sends it later. Any number of people can report to one Playbug.

**Nobody signs in.** While Playbug is shared, everybody who can open the address can read every
session, comment, and file tickets with the Jira token you saved. A name is only what somebody
typed. The address is plain `http`, so nothing on the way is encrypted. Share on a network you
trust, and never through a public tunnel. Settings, projects, test accounts and saved tokens stay
with the person at the computer Playbug runs on.

## Coming from version 1

Version 1 was called Koala, and kept everything in one SQLite file. The import changes nothing in it, and running it
twice adds nothing twice. Add your projects and their sites first, so each session lands in the
right one.

```bash
playbug import --sqlite <path to koala.db>
playbug import --jira <PROJECT>     # sessions that survive only as attachments in Jira
```

Update the extension as well. An app that carries the script tag needs the new one, with an upload
key, and replay links made by version 1 do not open: make new ones from the session.

## Safety

Credentials never leave the browser. Passwords, tokens, cookies, card numbers, CVVs,
IBANs and similar are replaced with `«redacted»` **at capture time, before upload**.
Password, email and telephone inputs are never recorded, and typed text is masked in the
DOM recording. Both sides are shown exactly what was stripped, so a replay that needs
re-authentication is obvious rather than mysterious.

The pattern is deliberately over-broad. Redacting a harmless field costs nothing.

## Jira

Works with Jira Cloud and with Server / Data Center on your own network. Verified against
**Jira Server 10.3.8** — including the endpoint differences that break most integrations
(`/project/search` and `/issue/createmeta` are Cloud-only and 404 there).

Connect it under **Settings → Integrations**, and choose a Jira project for each Playbug
project. Playbug checks the project and issue type against the live Jira and says which
required fields would stop a ticket. If Jira is away, tickets wait and are filed when it
is back.

## Architecture

```
packages/core        schemas, redaction, HAR + curl export, page↔panel protocol
packages/agent       browser recorder — @mswjs/interceptors + rrweb, built as one IIFE
packages/server      Hono API on an embedded Postgres and a folder, projects, Jira client
packages/dashboard   React 19 + Tailwind v4 + shiki + rrweb-player
packages/cli         the `playbug` command, published as `playbug`; bundles the rest
extension            MV3: React side panel, background worker, MAIN-world bridge
apps/demo            a small app to try it against
```

**Reused rather than rebuilt:** `@mswjs/interceptors` for fetch/XHR interception, `rrweb`
for DOM capture and replay, `jira.js` for the REST client, `shiki` for highlighting, `zod`
at every trust boundary, HAR 1.2 as the export format.

**Deliberately absent:** no ORM (plain SQL), no accounts, no
chart library, no bundler for the agent beyond tsup.

See [CLAUDE.md](CLAUDE.md) for the decisions that look wrong until you know the constraint.

## Development

```bash
pnpm install
pnpm build        # every package plus the extension
pnpm check        # lint, typecheck, test
node packages/cli/dist/cli.js   # what `playbug` runs. Add --dir .playbug to keep it out of your home folder
pnpm test:package # packs it, installs it somewhere empty, and uses it
pnpm test:browser # replay, walk, extension, mount and dashboard, in a real Chrome
pnpm demo         # sample app on :5173
```

Verify the core loop by hand: record a session on the demo app, set
`apps/demo/api/mode.txt` to `dead`, then open the replay link. The API returns 500s and
the app still renders.

Load the extension from `extension/dist` at `chrome://extensions` with developer mode on.

## Security model

- **Only your machine can reach it**, until you share it.
- **There are no accounts.** Whoever is at the computer Playbug runs on is its owner. Everybody else
  who can reach it can read and report, and cannot change how it is set up.
- **Other websites are turned away.** A page you happen to have open cannot read your Playbug, even
  though both are in the same browser.
- **Credentials are stripped in the browser**, before a session is ever sent.
- **Saved tokens are encrypted and never sent back out.** The Jira token is used only for the
  address it was saved for.
- **No page ever holds a Playbug credential** except its project's upload key, which can add
  sessions to that project and read nothing.
- **A replay link opens one session**, expires, and can be revoked.

MIT
