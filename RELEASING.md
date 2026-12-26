# Releasing

Only `packages/m-charts` is published, as
[`@matthiaslettl/m-charts`](https://www.npmjs.com/package/@matthiaslettl/m-charts).
The demo app is never published. Versions follow semver: new API is a minor
version, fixes are a patch. The public API is only extended within 1.x, never
removed or renamed.

Commits to `main` do not release anything. A release is a version bump merged
through a pull request, followed by a `v*` tag that starts
[`.github/workflows/release.yml`](.github/workflows/release.yml).

## First release (0.1.0, once, manual)

Trusted Publishing can only be configured for a package that already exists on
npm, so the first version is published by hand.

1. Use an npm account named `matthiaslettl` with two-factor authentication
   enabled.
2. On an up-to-date `main`, run the checks:

   ```sh
   pnpm run setup
   pnpm typecheck && pnpm lint && pnpm test:unit && pnpm build && pnpm check:package
   ```

3. Review the file list, then publish. `prepack` cleans and rebuilds `dist`.
   npm asks for the two-factor code.

   ```sh
   cd packages/m-charts
   npm publish --dry-run --access public
   npm login
   npm publish --access public
   ```

4. Tag the published commit. The release workflow sees that 0.1.0 already
   exists on npm and skips publishing.

   ```sh
   git tag v0.1.0
   git push origin v0.1.0
   ```

5. Register the repository as Trusted Publisher on npmjs.com:
   **Packages → @matthiaslettl/m-charts → Settings → Trusted Publisher →
   GitHub Actions**, with
   - Organization or user: `MatthiasLettl`
   - Repository: `m-charts`
   - Workflow filename: `release.yml`
   - Environment name: `npm`
   - Allowed actions: leave **Allow `npm publish`** and **Allow `npm dist-tag`**
     unchecked. The workflow only runs `npm stage publish`, so every release
     waits for a maintainer's two-factor approval on npm.

   npm marks the connection as pending until the workflow has staged a version
   through it. Tag and approve a release within two days of creating the
   connection; npm shows the deadline on the Trusted Publisher card.
6. Recommended: on the same settings page, set **Publishing access** to
   **Require two-factor authentication and disallow tokens**. Trusted
   Publishing keeps working, and no long-lived token can publish.
7. Optional: in GitHub **Settings → Environments → npm**, limit deployments to
   `v*` tags or add yourself as required reviewer.

## Later releases

1. Open a pull request that bumps the version and renames the `Unreleased`
   section in `CHANGELOG.md` to the version. That section becomes the release
   notes, so name changed behavior and breaking changes in it:

   ```sh
   cd packages/m-charts
   npm version 1.1.0 --no-git-tag-version
   pnpm -w docs:generate
   ```

   The last command writes the version into `llms.md`, the documentation in one file.

2. Merge it after CI passes.
3. Tag the merge commit on `main` and push the tag:

   ```sh
   git switch main && git pull
   git tag v1.1.0
   git push origin v1.1.0
   ```

4. The release workflow runs the CI checks, verifies that the tag points to a
   commit on `main` and matches the package version, and runs
   `npm stage publish --provenance` through Trusted Publishing, without a
   token. Versions with a prerelease suffix, such as `1.1.0-beta.1`, are staged
   under the `next` dist-tag instead of `latest`.
5. Approve the staged version with two-factor authentication from a
   logged-in terminal (`npm login --auth-type=web` works with a passkey):

   ```sh
   npm stage list @matthiaslettl/m-charts
   npm stage approve <stage-id> --auth-type=web
   ```

   Nothing is installable before the approval. The stage ID is also in the
   workflow log ("staged with id …").

   - Right after staging, npm runs an automated review and `npm stage list`
     shows `status: validating`. This takes a few minutes; approving earlier
     fails with `409 … automated review hasn't finished`. Wait for
     `status: staged`.
   - `--auth-type=web` prints a link for the passkey confirmation. It expires
     after about five minutes, and the command then fails with
     `404 … /-/v1/done`. Run the command again for a fresh link.
   - Run `npm logout` afterwards.
6. Check the result on npmjs.com (provenance badge) or with
   `npm view @matthiaslettl/m-charts dist-tags`.
7. Publish the changelog section as a
   [GitHub release](https://github.com/MatthiasLettl/m-charts/releases). npm has
   no release notes of its own; the package README links there. `perl` joins
   wrapped lines, which GitHub would otherwise show as line breaks, and leaves tables alone. Add
   `--prerelease` for versions with a prerelease suffix.

   ```sh
   cd "$(git rev-parse --show-toplevel)"
   awk '$0 == "## 1.1.0" { p = 1; next } /^## / { p = 0 } p' CHANGELOG.md |
     perl -0pe 's/(?<=\S)\n *(?=[^\s|-])/ /g' |
     gh release create v1.1.0 --verify-tag --title v1.1.0 --notes-file -
   ```

## When something goes wrong

- **A staged version is wrong:** reject it with
  `npm stage reject <stage-id>`, fix the cause through a pull request, and tag
  again as below.
- **The workflow fails before publishing:** fix the cause through a pull
  request, delete the tag (`git push origin :refs/tags/v1.1.0`,
  `git tag -d v1.1.0`), and tag again.
- **A broken version was published:** do not unpublish. Deprecate it with
  `npm deprecate @matthiaslettl/m-charts@1.1.0 "<reason>"` and release a patch
  version.
