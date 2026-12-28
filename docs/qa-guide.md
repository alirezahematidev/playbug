# Playbug for QA

You record a bug once. The developer replays that exact session on their own machine.
No steps to write, no "can you send a screenshot", no "works on my machine".

---

## Setup, once

**1. Install the extension**

Playbug runs on your own computer, or a colleague shares theirs and gives you its address. Open it,
go to **Settings → Install** and follow the steps there. It takes two minutes. No Playbug yet? Run
`npx playbug`, and it is on your own computer.

**2. Tell it where to report**

Open the panel from the Playbug icon in the toolbar.

- **Playbug is on this computer:** it finds it by itself.
- **It is a colleague's:** type the address they gave you, press **Connect**, and say your name.
  Everything you report is under that name. There is no password.

You can change both later, in the panel's settings.

> Playbug only runs on the sites your team has listed in a project. On any other site the
> panel says so, and you can ask for the site from there. The person who runs Playbug gets the request,
> and can add it on the spot.

---

## Reporting a bug

### You saw it happen

Press **Report what just happened**, or `Alt+Shift+K`. You do not have to do it again: on
your team's sites Playbug keeps the last few seconds of the page and every request since it
loaded.

### You want to show it from the start

1. Get to the page and press **Start recording**. You can change page or tab. The recording
   follows you.
2. Do what breaks it. Press **Mark this moment** (`Alt+Shift+M`) when it goes wrong and type
   a few words. They show up on the developer's timeline at that second.
3. Press **Stop and report**.

While it records, the panel lists what went wrong, in words: *Loading products, server
error*. The small line under it is for the developer. If one of them **is** the bug, pick it. That
is the first thing the developer sees, and it saves them guessing.

### Point at it

**Point at what's wrong** lets you click the broken thing on the page. You can say what it
should have been. The developer's video marks it at that moment. It is in the page's
right-click menu too.

### Fill in the report

- **Title.** One sentence. It is the first thing anybody reads. When something failed, Playbug
  offers one from what you pressed: **Use this** takes it, and you can change it.
- **How to make it happen.** Already written, from what you did. Change anything.
- **What should happen** and **What happens instead.** Two short lines, and the most useful
  ones on the page.
- **How bad is it?** One is suggested from what failed. Yours is what counts.
- **Screenshots.** An area, the full page, or a window. A window is how you get DevTools
  into the picture. You can also paste or drop one. Press **Mark up** to box something, put
  an arrow on it, or blur it.
- **File a Jira ticket**, if your project uses Jira. Labels, epic, sprint and tester are
  under **More details**.

If somebody has reported the same failure, the panel says so: **Add to SHOP-1** puts your
session on that ticket, so there is no second one.

**Save for later** keeps it as a draft. Closing the panel or changing tab loses nothing.

### Check it, and send

The next screen says what goes with the report, what is missing, and what was hidden. If
something private is still in there, hide it here: part of the page, or something
that was sent to the server. Then press **Send report**.

If the server cannot be reached, the report waits in your browser and sends itself, even if
you close Chrome in between.

### What the developer gets

| | |
|---|---|
| **A replay** | Your session on *their* machine, with the answers your browser got |
| **A video** | What the page looked like, second by second |
| **Every request** | With what was sent and what came back |
| **Every console error** | With where in the code it came from |
| **Your steps, marks and screenshots** | In time with the video |
| **The environment** | Build, browser, screen size, language, time zone |

### Writing a good title

The title is the one thing a human reads first. Everything else is captured for you,
so spend your effort here.

- Good: *"Checkout button does nothing on the third attempt with an expired card"*
- Less useful: *"Checkout broken"*

Put the conditions in the notes: what you had in the cart, which account, which
attempt. The recording proves *what* happened; your note explains *when* it happens.

### Severity

| | |
|---|---|
| **Blocker** | Nobody can complete the task. Ship-stopping. |
| **Major** | Important flow is broken, but there is a way around it. |
| **Minor** | Wrong, but nobody is blocked. |
| **Trivial** | Cosmetic. |

---

## Checking a fix

**Queue**, beside Report, is what is waiting for you:

- **Fixed, waiting for you to check.** **How to check it** shows the steps you sent. Open it
  where it was found, try it, and press **It works** or **Still broken**.
- **Somebody asked you.** Answer in the panel. The developer is told.
- **Yours to look at.** What people assigned to you.

---

## Reaching a state that is hard to reach

**Sign in as a test account.** Some bugs live behind an account you do not have: an admin,
an expired trial, a customer with three hundred orders. Keep one in the panel, and one press
reloads the page signed in as them.

Sign in to it once the usual way, open **Sign in as a test
account** and press **Keep the account I'm in now**. From then on it is one press to go back
to it. It stays in your browser and is never sent.

When Playbug runs on your own computer, the ones saved in its **Settings** are in the list too. Playbug
refuses to use those on production.

**Make something slow, empty or broken.** The panel lists what this page asks its server for.
For each one, choose what happens the next time:

| | | |
|---|---|---|
| **Slow** | The answer comes late | Is there a spinner? Can you press the button twice? |
| **Broken** | The server returns an error | Is there a message, or does the page go blank? |
| **Empty** | A real answer with nothing in it | Does it say "no results"? |
| **Offline** | The connection drops | Can you tell it from "no results"? |

The server is not touched. A session recorded this way says what you changed.

**Open this page on another environment.** The same page on staging, production or your
team's other sites, one click each. It answers "does it happen there too?".

---

## Your data is protected

Everything below happens **in your browser, before anything is uploaded**:

- Passwords, tokens, session cookies, card numbers, CVVs, IBANs, account numbers and
  similar are replaced with `«redacted»`.
- Anything you type into a password, email or telephone field is never recorded.
- Typed text is masked in the DOM recording.

The panel shows what was removed before you send, and lets you hide more. The developer sees
the same list, so if a replay asks them to sign in, they know why.

If your team needs more fields protected, ask them to add the field names under
**Settings → Recording** in the dashboard. It applies to everyone immediately.

---

## Seeing what still needs a recording

**Issues** in Playbug lists the bugs already in Jira and marks the ones nobody has recorded.
Those are the tickets a developer cannot act on yet. Recording one of them is often worth
more than finding something new.

---

## When something does not work

**The panel says Playbug is off on this site.**
No project lists the site. Ask for it from the panel, and the person who runs Playbug gets the request.

**The panel asks for an address.**
It cannot find Playbug. On your own computer, open a terminal and type `playbug`. For a colleague's, ask
them whether it is running and what the address is: it can change when they change network.

**The panel says Playbug is not running on this page yet.**
The page was open before the site was added. Reload it.

**Reports are waiting.**
Playbug is not answering, perhaps because the computer it runs on is off. They are safe in your browser and are sent when it is
back. **Send now** tries at once.

**It says answers are missing.**
The page asked its server before Playbug was recording. Press **Start recording**, reload the
page, and do it again.

**I recorded the wrong thing.**
Press **Discard**. Nothing leaves your browser until you press **Send report**.
