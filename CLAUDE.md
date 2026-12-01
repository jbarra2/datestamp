# datestamp

A command-line tool for Windows and Linux. It files photos and videos from an import folder into a library sorted by the date each one was taken, as `LIBRARY/YYYY/MM/YYYY-MM-DD_HHMMSS.ext`. Duplicates are skipped by SHA-256, whether they're already in the library or repeated in the same run. A summary at the end counts files copied, duplicates skipped, dates taken from a fallback, unknown dates, and errors. It runs locally and never uses the network.

```
datestamp import <source> <library>                    # dry run: prints the plan and the summary
datestamp import <source> <library> --apply            # does the copy
datestamp import <source> <library> --manifest out.csv # records every action to a file
datestamp import <source> <library> --json             # the summary as JSON, for scripts
```

Exit code `0` when every file was handled, non-zero when anything failed.

The full brief is `PLAN.md`, a local file git doesn't track. Read it at the start of a session and build in its priority order. Nothing that deletes files is in scope yet: a `clean` command comes later.

## Safety rules (these don't change)

1. **`import` never deletes, moves or changes a source file.** It opens sources read-only. Tests prove it by hashing every source before and after a run.
2. **Copies are bit-for-bit identical**, checked by SHA-256. Never re-encode, resize, rotate or strip metadata. A copy keeps the source's modified time.
3. **Never overwrite** a library file. A name collision with different content gets a suffix (`_1`, `_2`, …).
4. **Dry run is the default.** Only `--apply` writes anything.
5. **Copy safely.** Write to a temporary name in the library, check its SHA-256 against the source, flush it to disk (`fsync` the file and its folder), then rename it into place. If the check fails, remove only that temporary file, leave the source alone and report the error.
6. **Refuse bad paths.** A library that is the source or inside it, or the reverse, exits with an error before anything is done.
7. **No network.** The tool never uploads anything.
8. **No real photos or videos in the repo.** They can carry GPS location and other people's faces.
   - Tests use small synthetic files with made-up metadata in `test/fixtures/`, the only place the hooks allow a photo or video.
   - `samples/` holds real exports for trying the tool by hand. It's git-ignored, blocked by the hooks, and Claude Code is denied reading or editing it. Never try to open real photos: the owner runs the tool on them and reports the summary.

## How the date is found

In this order, recording which source was used:

1. **Photo metadata:** EXIF `DateTimeOriginal`, then `CreateDate`. They have no time zone, so treat them as the local time the photo was taken, unless `OffsetTimeOriginal` is present.
2. **Video metadata:** QuickTime/MP4 creation dates. The spec stores them in UTC, but some devices write local time, and Apple adds a creation date with a time zone. Convert a UTC-only date with `--tz` (default `America/Los_Angeles`), never the machine's own time zone, so every machine names the same video the same way.
3. **Filename patterns**, recorded as a fallback: `PXL_20261125_142233123`, `IMG_20261125_142233`, `20261125_142233`, `Screenshot_20261125-142233`, and `IMG-20261125-WA0001` (date only).
4. **Nothing reliable:** don't guess from the file's modified time. The file goes to `LIBRARY/unknown-date/` with its original name and is listed in the summary.

## Stack

- TypeScript on the current Node.js LTS.
- `exiftool-vendored` for photo and video metadata, `commander` for the CLI and its subcommands, Node's `crypto` with streams for SHA-256 (big videos are never loaded into memory), and `vitest` for tests.
- Ask before adding any other dependency.
- Windows and Linux both: build every path with Node's `path` module, never a hard-coded `\` or `/`. Date tests must give the same results with `TZ=UTC` and `TZ=America/Los_Angeles`.

## Run and test

- The TypeScript project isn't set up yet. Its install, build and test commands go here when it is.
- `sh .githooks/test.sh` tests the git hooks in throwaway repositories. Run it after any change to `.githooks/`. Its `real-gitleaks` section needs gitleaks installed, and skips without it.
- A piece of work is done when the tests pass and the owner has done a dry run on a real export in `samples/` and shared the summary.

## Branches and commits

- `main` is the source of truth. `develop` is where tested work rests before a release. Feature branches (`feature/<topic>`) come off `develop`.
- Claude Code may commit on feature branches and `develop`, and merge a feature branch into `develop` once its tests pass.
- Claude Code never pushes, and never commits to, merges into, rebases, moves or switches to `main`. Pushes and releases (a signed `--no-ff` merge of `develop` into `main`) are the owner's.
- Commit messages and PRs carry no AI attribution: no `Co-Authored-By` trailer, no "Generated with" line, no session links, and no mention of Claude.
- Never skip or switch off the git hooks.
- Commit often, so a working state is always easy to roll back to.

## Enforced mechanically

Don't change any of these without asking.

- **`.claude/settings.json`** denies pushes; switching to or moving `main`; skipping hooks; changing `core.hooksPath`; forced adds; `git clean`; `gh auth`; reading `.env` files or `secrets/`; and reading or editing `samples/`. It asks before `ssh`, `scp`, `sftp` and `rsync`, `gh`, installing packages or running `npx`, discarding work, reading `private/`, and editing `.claude/`, `.githooks/`, `.github/workflows/`, `.gitignore` or `.gitattributes`. It turns off commit and PR attribution, and the bypass-permissions mode.
- **`.githooks/`**, turned on once per clone with `git config core.hooksPath .githooks`:
  - `commit-msg` refuses AI attribution.
  - `pre-commit` refuses paths that must never be committed (the rules are in `never-commit.awk`), then scans the staged changes with gitleaks. `pre-merge-commit` runs it on merges.
  - `pre-push` re-checks every outgoing commit, and once signing is set up, requires good signatures on `main`.
  - The details are in [.githooks/README.md](.githooks/README.md).
- **`.gitignore`** keeps secrets, private notes, `samples/` and build output out of git. **`.gitattributes`** stores text with LF line endings, and the hooks must stay LF.
- **CI**, once it's added: the tests on Windows and Linux, `sh .githooks/test.sh`, the attribution check on every commit, and gitleaks.
