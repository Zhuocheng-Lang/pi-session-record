# Contributing to pi-session-record

pi-session-record is a Pi extension that indexes session history and stores authored notes. It is deliberately narrow: four tools (`record_search`, `record_read`, `record_save`, `record_update`), one slash command, and no background model work. A change that adds a fifth tool or an automatic summarizer needs an issue first, because both widen what the package does without being asked.

Issues, pull requests and reviews are welcome in English or Chinese.

## Requirements

- Linux or macOS. The suite writes symlinks, checks `0700`/`0600` modes and tails real files; it needs a writable `/tmp`.
- Node.js 22.19.0 or later. `.node-version` and `.nvmrc` pin that floor, and CI runs it alongside the current release. `node:sqlite` leaves its experimental flag behind in 22.13, and the type-stripping runner executes `.ts` files directly.
- npm. There is no build step and no runtime dependency, so the toolchain is only `typescript`, `@types/node`, and the Pi host packages.

Nothing global is required: no `tsc` on `PATH`, no Pi installation. Two of the test files start a real `pi` process; when the CLI is missing they report a skip instead of failing.

## Set up

```sh
git clone https://github.com/Zhuocheng-Lang/pi-session-record.git
cd pi-session-record
npm install
npm run verify
```

`npm install` is the whole setup. Every `devDependencies` entry is an exact version rather than a range, and `package-lock.json` records it, so a toolchain bump is a manifest edit, an install and a lockfile change in one commit.

The host packages are also declared in `peerDependencies` with a `*` range, which is the Pi package convention: Pi maps those imports to its own copies at runtime and never installs them from a manifest. The devDependency copies exist so the type checker and the tests import the same modules Pi would. `typebox` follows the version `@earendil-works/pi-coding-agent` itself depends on; `npm view @earendil-works/pi-coding-agent@latest dependencies.typebox` answers that in one line. Bumping either is a deliberate act: change `devDependencies`, run `npm install`, run `npm run verify`, and commit the lockfile change with the bump.

## Commands

| Command | What it does |
|---|---|
| `npm install` | Installs the dev toolchain from `package-lock.json`. |
| `npm run verify` | Typecheck, the full test suite, then bilingual design-document checks. Run this before every pull request. |
| `npm run typecheck` | `tsc --noEmit` over `src/`, `test/` and `scripts/`. |
| `npm run docs:check` | Checks seven bilingual chapters, frontmatter, tracked paths, relative links, code fences and R/C identifiers. |
| `npm test` | The full suite through Node's built-in runner. |
| `npm run pack:check` | Lists the files the published tarball would contain. |
| `npm run benchmark` | Runs isolated 100/5,000/50,000-note measurements. Set `RECORD_BENCHMARK_SIZES=100,5000` for a shorter run; no user record store is touched. |
| `npm publish` | Runs `verify` first, then uploads. Only the release workflow should do this. |

The suite never calls a model and needs no credentials. It works on temporary directories, so running it inside a real repository leaves no state behind.

## What a change needs

- **A test that fails before the change.** The suite asserts on real files, real SQLite rows and real JSONL tails, so a fix without a test is a fix nobody can regress. `test/traces.test.ts` and `test/notes.test.ts` hold the fixtures; `test/properties.test.ts` covers cross-project retrieval invariants.
- **A changelog entry** under `[Unreleased]` in `CHANGELOG.md`, using the Keep a Changelog sections: Added, Changed, Removed, Fixed, Security.
- **Both READMEs** when user-visible behaviour changes: `README.md` and `README.zh-CN.md` are maintained in parallel.
- **The design docs** when a contract moves: `docs/design/01-overview.md` carries the numbered contracts, all seven English chapters carry accurate `tracks` paths, and `docs/design/zh-CN/` mirrors them heading for heading.
- **An SPDX header** on new files under `src/` and `test/`: `// SPDX-FileCopyrightText: 2026 Zhuocheng-Lang` and `// SPDX-License-Identifier: MPL-2.0`.
- **No new runtime dependency.** The storage layer is `node:sqlite` and `node:fs` only, and that is part of what the package promises.

## Release

1. Move the `[Unreleased]` entries in `CHANGELOG.md` under the new version heading, with today's date.
2. Bump `version` in `package.json`.
3. Commit, then push a tag: `git tag v0.1.0 && git push origin v0.1.0`.

The `Publish` workflow refuses a tag that disagrees with `package.json`, skips a version the registry already holds, and runs `npm run verify` as `prepublishOnly` before uploading.

After configuring the trusted publisher, check the link before a release depends on it. `gh workflow run publish.yml -f verify=true` mints the workflow's OIDC token, asks npm to exchange it for a package token, and publishes nothing. A 2xx answer with a token means the trusted publisher names this repository and workflow file; anything else prints the registry body and fails the job. It authenticates through npm Trusted Publishing when that is configured, and through the `NPM_TOKEN` secret otherwise. Trusted Publishing cannot be configured for a name that has never been published, so the first release uses one of the two routes below.

### Staged release, with 2FA deferred

`npm stage publish` uploads the tarball without publishing it. The version goes live only when a maintainer approves it with proof of presence, so the credential that performs the upload does not need a 2FA bypass:

```sh
npm pack --pack-destination /tmp/release          # freeze the exact artifact
npm stage publish /tmp/release/pi-session-record-<version>.tgz --access public
npm stage list                                    # prints the stage id
npm stage approve <stage-id>                      # 2FA prompt, then published
npm stage reject <stage-id>                       # discard a staged version
```

Staged publishing also works for a package name the registry has never seen, which is why it fits the first release. Record `shasum` from `npm pack` next to the tarball: the staged version is the bytes that were uploaded, and the checksum is what ties an approval to a verified build.

### Publish from the command line

```sh
npm login            # interactive; writes ~/.npmrc for this machine
npm publish --access public
```

Use this only when the account asks for no proof of presence, or when you are already logged in with a token that is allowed to publish. A revoked or rotated token answers `E401` on `npm whoami`, and every later command fails with `ENEEDAUTH`; re-run `npm login` instead of adding a second `_authToken` line.
