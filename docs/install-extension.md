# Installing the Playbug extension

**Settings → Install** in your Playbug has the extension and the steps. It comes inside the same
package, so the two always match.

---

Two minutes. It needs no rights on the computer beyond your own.

1. Find the folder.
   - **Playbug runs on this computer:** it is already there, in `~/.playbug-cache/extension`.
   - **Somebody shared theirs with you:** download the zip from **Settings → Install** and unzip
     it. Keep the folder somewhere permanent. Chrome loads it from that path every time it
     starts, so the Downloads folder is a bad choice.
2. Open `chrome://extensions`.
3. Turn on **Developer mode**, top right.
4. Click **Load unpacked** and select the folder. `.playbug-cache` is hidden: on a Mac, press
   ⌘⇧G in the file dialog and paste the path.
5. Click the Playbug icon to open the side panel. With Playbug on this computer, that is all.
6. For somebody else's Playbug, the panel asks for its address, and then for your name.

Chrome will show a "Disable developer mode extensions" bubble on every launch. That
is Chrome being cautious about unpacked extensions, not a problem with this one.

**Updating:** `npm install -g playbug@latest` and start `playbug`, which replaces the folder
and says when there is something new. With a zip, unzip it over the same folder. Then press the
reload arrow on the Playbug card in `chrome://extensions`.

---

## From the Chrome Web Store

Not there yet. Anybody who runs Playbug for more people can put it there: a one-off $5 developer
account, then upload the zip and publish it **unlisted**. Only people with the link can find it,
and it installs and updates like any other extension. Review takes a day or two.

---

## What it can see

Playbug only runs on the sites your team lists in a project. It reads network traffic,
request and response bodies included, so it is deliberately not allowed to run anywhere
else, and there is no "all sites" option.

Passwords, tokens, card numbers and the like are stripped in the browser, before
anything is uploaded. See the [QA guide](qa-guide.md) for what a session contains.

It also asks for cookie access. That is for **Sign in as a test account**, which puts a
saved sign-in on the page. The ones kept in Playbug are encrypted, can be used only on the computer
Playbug runs on, and are refused on production. One you keep in the panel stays in your browser.

The extension knows the name you gave and the address of your Playbug. A page being recorded can see
the address, and never the name.
