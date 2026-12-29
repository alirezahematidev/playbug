# Playbug

**QA sends the developer the exact session, not a description of it.**

Record a bug once in Chrome. Open it in the dashboard with every request, every console error
and a video of the page, then replay it against your own dev server with the backend switched
off.

```bash
npm install -g playbug
playbug
```

Or without installing: `npx playbug`. It needs Node 24 or newer.

Playbug starts on your machine and opens in your browser. There is no server
to set up, no account to make and no database to install. The first screen adds your app and
connects the Chrome extension, which comes with this package.

## Where things are

| | |
|---|---|
| Dashboard | `http://localhost:4477` |
| Your data | `~/.playbug-cache`. Sessions, settings and the key that encrypts saved tokens |
| Chrome extension | `~/.playbug-cache/extension`. Load it at `chrome://extensions` with **Load unpacked** |

`~/.playbug-cache` is the only copy of your sessions, whatever its name suggests. Do not clear it
as you would a cache. Back it up by copying the folder while Playbug is stopped.

## Getting bugs from other people

Each Playbug keeps its own sessions. For a colleague's bugs to arrive in yours, share it on your
network:

```bash
playbug --share
```

It prints two addresses: one with your computer's name, such as `http://sara-macbook.local:4477`,
and one with numbers, for a network that does not know the name. They open either, say their name,
and get the extension from **Settings → Install**. In the extension they give the same address and
name. What they report is in your dashboard. Your Playbug has to be running when they send. If it
is not, the extension keeps the report and tries again.

**Nobody signs in.** While Playbug is shared, everybody who can open the address can read every
session and file tickets with the Jira token you saved, and nothing on the way is encrypted. Share
on a network you trust, and never through a public tunnel.

## Commands

```
playbug                             start, and open the dashboard
playbug --share                     and let people on your network report to it
playbug --port 4500 --dir ./bugs    somewhere else
playbug --no-open                   leave the browser alone
playbug export --all <folder>       write every session to plain files
playbug --help
```

Running `playbug` a second time opens the one that is already running.

## In your app, without the extension

```ts
// vite.config.ts
import playbug from 'playbug/vite'

export default { plugins: [playbug({ key: 'playbug_ingest_…' })] }
```

The key is under **Settings → Projects**.

## Privacy

Nothing leaves your machine unless you share it, connect Jira or Teams, or send somebody a
link. Passwords, tokens, cookies and card numbers are removed in the browser, before a session
is saved.

[Guides and source](https://github.com/alirezahematidev/playbug) · MIT
