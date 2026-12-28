# TODOS

Where this goes next, short on purpose. Everything here is something a person would
notice; if it needs a paragraph to explain why it matters, it probably does not.

Ordering rule, for whoever adds the next one: **does it save QA a day, or settle an
argument in a release meeting.** Finished work is not listed — `git log` is the record of
what was done, and a file that keeps both stops being read.

---

## Next

- **Slow down the whole session, not one request.** Most steps QA is handed say "on a bad
  connection". The capsule can already carry the profile (`environment.network`), and
  nothing sets it yet.
- **Accessibility and right-to-left checks from the stored page.** rrweb has the full DOM at
  the moment of the bug. axe over that snapshot costs nothing at capture time, and clipped
  text, untranslated keys and Latin stranded in a right-to-left layout are all visible in it.
- **Walk every fixed bug before a release.** One session walks itself and says whether it still
  happens. All of them in a row, against a build, would answer the release meeting.
- **Replay twice and compare.** The network is the same both times, so a difference is the
  app's own. "It only happens sometimes" is the hardest thing QA has to argue.
- **Check answers against the API's own spec.** The API screen knows what every endpoint does
  answer. OpenAPI says what it should, and the difference is a list worth sending to somebody.

## Running on your own machine

- **The extension in the Chrome Web Store.** Loading a folder in developer mode is the longest
  step left, and the store would also update it.
- **Sharing without letting the whole network read.** There are no accounts, so `playbug --share` is
  all or nothing. One word everybody types with their name would keep strangers out.
- **Hand over one session as a file.** `playbug --share` needs both people on one network at some
  point. An exported session that another Playbug can open would not.

## The extension

- **Save a sign-in to Playbug from the panel.** The owner can apply one there and has to add it in
  the dashboard.
- **The queue refreshes only while the panel is open.** A count on the badge would need the
  worker to ask, every few minutes, from every browser.
- **Report from a page that was open before Playbug was added.** It can keep a screenshot and
  cannot send until it is reloaded.
- **Address bar search**, a clip of what rrweb cannot see (canvas, video), a button on Jira
  issues, the panel in Persian, and Edge.

---

## Decisions already made, worth revisiting only with a reason

Answers, not tasks.

- **Dependencies are on latest stable, with two deliberate holds.**
  - **jira.js 4.x.** 5.x drops `personalAccessToken`, which is how Jira Server/DC
    authenticates and the mode this was verified against.
  - **TypeScript 5.9.** 7.0 typechecks clean, but the native port does not expose the
    internals `rollup-plugin-dts` uses, so `tsup --dts` dies.
- **Synchronous XHR arms replay.** Correct, given a blocking script has no async escape
  hatch. A service worker would be the principled fix if it ever causes a visible stall.
- **`@mswjs/interceptors`' XHR proxy can break a third-party tracker mid-recording.** Its
  `set` trap can hit `TypeError: Illegal invocation` on a native accessor — Snowplow's
  `xhr.withCredentials` did. The agent leaves `fetch` and `XHR` alone until a recording
  starts, so pages nobody is recording are unaffected; inside one the risk remains and
  surfaces in that session's own console tab.
- **Jira's assignable-users list is unusable, and nothing here relies on it.** Jira Server
  caps `/user/assignable/search` at one page and *ignores* `startAt` on the deployments
  this runs against — every page is the same first hundred names, so it is everyone in the
  directory up to "Ab" and rarely the person you want. Both surfaces search it instead, because the
  endpoint does honour `username=<term>` (`searchPeople`).
- **A recording can miss a call the interceptor never saw, and only the observed list
  says so.** The patch is deferred until Record is pressed (see the Snowplow entry above),
  so any script holding its own reference to `fetch` or `XMLHttpRequest` — taken at module
  load, before the patch — keeps calling the native one for the life of the page, and a
  worker never meets the patch at all. Those calls land in `observed` with no body and no
  replay. The network tab now shows them under "seen but not recorded" rather than
  filtering them out by the sign of `t`, which is the backstop, not the fix. The fix is
  eager patching, and that is the thing that broke Snowplow.
- **A session that spans tabs can lose up to `FLUSH_INTERVAL_MS` at a navigation.**
  A document parks its slice on a timer, whenever it is hidden and on `pagehide`; only the
  last of those races the teardown, and `sessionStorage` catches the tail for a same-origin
  reload. Leaving one origin for another in the same tab is the case with nothing behind
  it — at most the last second and a half. Closing it means a synchronous channel out of a
  dying document, which does not exist; `sendBeacon` to the Playbug server would, at the cost
  of a second upload path and a server route that takes half a session. Not worth it until
  somebody can show a real gap.
- **`observed` is bounded per page, not per session.** `OBSERVED_LIMIT` caps the ring each
  document keeps, and every document's parked entries are merged at `settle()`, so a long
  multi-tab session can carry several thousand of them into a capsule. They are small and
  `serialise()` never trims them — it drops bodies, then DOM, then screenshots. The fix is
  a cap in `absorb`, keeping the newest; worth doing the first time a capsule is refused
  for size with nothing but observed requests left in it.
- **The panel's stream count is per page.** `streamCount` is not in `SessionTotals`, so a
  WebSocket opened in a tab QA has since left stops being counted in the panel's meters.
  The capsule is right — the frames are parked with everything else — and only the number
  on screen is short. One more field, when somebody notices.
- **The Jira ticket lists steps as `{{click}} div "…"` when QA wrote none.** The panel writes
  them as sentences and QA sends those, so this is what an embedded app's report gets.
