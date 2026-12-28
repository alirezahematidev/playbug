/**
 * The half of core that ships inside someone else's page.
 *
 * The agent is a blocking `<script>` in a customer's app, so what it carries is
 * a cost paid on their first paint. Importing the package root would drag zod
 * along for the schemas — 423 kB of a validation library the agent never calls,
 * because nothing in the browser validates a capsule; the server does that.
 * Everything here is dependency-free by construction. Keep it that way: one
 * `export *` of a module that imports zod undoes the whole thing silently, and
 * the only symptom is a bundle that got bigger.
 */
// Pure regex, no zod. `isAsset` is here because the recorder narrows the
// "Force a state" list with it, and the panel and the widget both read that list.
export * from './assets.js'
export * from './bridge.js'
export * from './find.js'
export * from './match.js'
export * from './plain.js'
export * from './redact.js'
export * from './streams.js'
export * from './walk.js'
