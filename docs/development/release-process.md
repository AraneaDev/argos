# Release process

How a merged change becomes a version people can install. Most of it runs by itself. You decide when.

## In short

1. Merge pull requests into `main`.
2. release-please keeps a release pull request up to date, with the next version and the changelog.
3. Merge that pull request. The tag, the GitHub release and the packages follow.

## How the version is chosen

Argos uses [semantic versioning](https://semver.org/). The titles of the merged pull requests decide the number:

| Title starts with | Next version | In the changelog |
| --- | --- | --- |
| `feat!:`, or a `BREAKING CHANGE:` footer | Major | Yes |
| `feat:` | Minor | Features |
| `fix:` | Patch | Fixes |
| `perf:` | Patch | Performance |
| `refactor:` | Patch | Refactoring |
| `docs:`, `test:`, `ci:`, `style:`, `chore:` | No release | No |

`main` only accepts squash merges, so the title of a pull request is the commit. A check on every pull request refuses a title that does not fit.

Breaking means that someone has to do something after updating: a command or MCP tool that disappears, a setting that gets another meaning, or storage an older version cannot read.

## Before you merge the release

The release pull request is the moment to look at the whole:

- [ ] CI is green on `main`
- [ ] The version number fits the changes
- [ ] The changelog makes sense to someone who was not there
- [ ] The docs describe the new behaviour, with current screenshots
- [ ] An update from the previous version works with an existing home

For the last point, build the package and use a copy of a home:

```bash
npm run build
sh scripts/package-release.sh
```

That makes `argos-mcp-<version>.tgz`, `argos-v<version>.zip` and `SHA256SUMS`. It checks that the installer inside the packages works, and runs `install.sh` against the new tarball with a temporary home, so your own Argos, storage and Claude Code stay as they are. Install the tarball in a temporary directory and open the copy with `--managed-home`.

## What happens after the merge

The **Release Please** workflow:

1. creates the tag `vX.Y.Z` and a draft of the GitHub release,
2. installs, builds, lints, checks types and runs the tests on that commit,
3. makes the packages and tries the installer in them,
4. attaches the `.tgz`, the `.zip`, `install.sh` and `SHA256SUMS` to the draft and publishes it.

`install.sh` and `SHA256SUMS` must keep exactly these names. The line you give users, `curl -fsSL https://github.com/AraneaDev/argos/releases/latest/download/install.sh | sh`, and the installer itself look for them under `latest/download`.

Until that last step the install line keeps giving the previous version. If a step fails, the release stays a draft that only maintainers see. Running the workflow again does not pick it up: fix the cause, build the packages from the tag with `npm ci`, `npm run build` and `sh scripts/package-release.sh`, then upload and publish them by hand:

```bash
gh release upload vX.Y.Z argos-mcp-*.tgz argos-*.zip install.sh SHA256SUMS --clobber
gh release edit vX.Y.Z --draft=false --latest
```

Wait for the workflow before you announce anything.

```bash
gh run watch
gh release view --json tagName,assets
```

The website builds in its own workflow, from `docs` on `main`.

Argos is not on the npm registry. The step for it is in the workflow and switched off.

## Where the version is written

release-please changes all of these. Do not edit them by hand.

| File | Contains |
| --- | --- |
| `package.json` | The version of the package |
| `.release-please-manifest.json` | The last released version |
| `src/types/index.ts` | What `argos version` prints |
| `plugin/.claude-plugin/plugin.json` | The version of the pane |
| `docs/api/typescript-api.md` | The version the reference describes |
| `docs/tutorials/01-installation.md` | The output in the tutorial |

A new place needs a release marker and an entry in `release-please-config.json`. `npm run validate-docs` finds one that was forgotten.

## If something goes wrong

**The workflow failed after the tag.** The release exists without packages. If the cause was temporary, run the failed job again. If the code is wrong, fix it and release a patch.

**A released version is broken.** Release a fixed version. Do not move a tag and do not replace a package: someone may already have it. Say in the notes of the broken release which version to use.

**There is no release pull request.** Check whether a change since the last release counts for one. `docs:` and `chore:` do not. You can start the **Release Please** workflow by hand as well.

## Going back as a user

Install the package of the older version over the new one and refresh the pane. That works within a major version, as long as the notes do not mention a change in storage. Going back from 7 to 6 is different: see [rolling back](../commands.md#roll-back-to-argos-6).
