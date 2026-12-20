# Releasing

Only `packages/m-charts` is published, as
[`@matthiaslettl/m-charts`](https://www.npmjs.com/package/@matthiaslettl/m-charts).
The demo app is never published. Versions follow semver; before 1.0, a minor
version may change public APIs.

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
   - Allow direct publishing with `npm publish` (not only staged publishing),
     if npm offers that choice
6. Recommended: on the same settings page, set **Publishing access** to
   **Require two-factor authentication and disallow tokens**. Trusted
   Publishing keeps working, and no long-lived token can publish.
7. Optional: in GitHub **Settings → Environments → npm**, limit deployments to
   `v*` tags or add yourself as required reviewer.

## Later releases

1. Open a pull request that bumps the version and moves the release notes into
   `CHANGELOG.md`:

   ```sh
   cd packages/m-charts
   npm version 0.2.0 --no-git-tag-version
   ```

2. Merge it after CI passes.
3. Tag the merge commit on `main` and push the tag:

   ```sh
   git switch main && git pull
   git tag v0.2.0
   git push origin v0.2.0
   ```

4. The release workflow runs the CI checks, verifies that the tag points to a
   commit on `main` and matches the package version, and runs
   `npm publish --provenance` through Trusted Publishing, without a token. Versions with a prerelease suffix, such as
   `0.2.0-beta.1`, are published under the `next` dist-tag instead of `latest`.
5. Check the result on npmjs.com (provenance badge) or with
   `npm view @matthiaslettl/m-charts version`.

## When something goes wrong

- **The workflow fails before publishing:** fix the cause through a pull
  request, delete the tag (`git push origin :refs/tags/v0.2.0`,
  `git tag -d v0.2.0`), and tag again.
- **A broken version was published:** do not unpublish. Deprecate it with
  `npm deprecate @matthiaslettl/m-charts@0.2.0 "<reason>"` and release a patch
  version.
