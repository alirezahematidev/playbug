# Releasing

One npm package, `playbug`, with the dashboard, the recorder and the extension inside it.
`pnpm release` runs every check, bumps the version and pushes the tag. The tag starts
`.github/workflows/release.yml`, which builds the package, installs it somewhere empty and uses
it, publishes that same file to npm, and attaches the extension to the GitHub release.

```bash
pnpm release:dry    # everything, printed and not done
pnpm release        # from a clean `main`
```

## Approving it on npm

npm may hold the new version until a maintainer approves it, and the workflow is green either way.
Until then `npm view playbug version` answers with the version before. Sign in on npmjs.com, open
**Staged Packages**, and press **Approve**. It asks for two-factor authentication.

## Once, before the first one

1. **An npm token.** Make a granular access token that can publish, and save it in the
   repository as the secret `NPM_TOKEN`.
2. **A public repository.** npm signs where a package was built from, and refuses to for a
   private one. If the repository moves, change `repository` in `packages/cli/package.json`:
   the two have to match.

After the first release, a trusted publisher can be set on npmjs.com for `release.yml`, and the
token deleted.

## Versions

The version comes from the commits: `feat:` and `fix:` land in `CHANGELOG.md`, anything else
does not. A prerelease such as `2.0.0-rc.1` goes out under the `next` tag, so `npm install`
does not hand it to anybody who did not ask. It keeps `2.0.0` in the extension's manifest,
because Chrome refuses to load any other shape.
