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
4. **Dry run is the default.** Only `--apply` writes to the library. `--manifest` writes only the file it names, which must be new and outside the source and the library, checked before anything else is done.
5. **Copy safely.** Write to a temporary name in the library, check its SHA-256 against the source, flush it to disk (`fsync` the file and its folder), then rename it into place. If the check fails, remove only that temporary file, leave the source alone and report the error.
6. **Refuse bad paths.** A library that is the source or inside it, or the reverse, exits with an error before anything is done.
7. **No network.** The tool never uploads anything, and the code in `src/` never starts another program itself. `test/no-network.test.ts` scans `src/` for both.
8. **No real photos or videos in the repo.** They can carry GPS location and other people's faces.
   - Tests use small synthetic files with made-up metadata in `test/fixtures/`, the only place the hooks allow a photo or video.
   - `samples/` holds real exports for trying the tool by hand. It's git-ignored, blocked by the hooks, and Claude Code is denied reading or editing it. Never try to open real photos: the owner runs the tool on them and reports the summary.

## How the date is found

In this order, recording which source was used:

1. **Photo metadata:** EXIF `DateTimeOriginal`, then `CreateDate`. They have no time zone: the name is the local time the photo was taken, as written. `OffsetTimeOriginal`, when present, only says which zone that was, so it doesn't change the name.
2. **Video metadata:** Apple's QuickTime `CreationDate` carries the local offset where the video was taken, and is used as written (one marked `Z` is UTC and converted). Then the QuickTime `CreateDate`, a moment in UTC by the spec, converted with `--tz` (default `America/Los_Angeles`), never the machine's own time zone, so every machine names the same video the same way. ExifTool prints a Canon CR3's `CreateDate` in the computer's own zone with its offset; the offset only fixes the moment, and `--tz` still decides the name.
3. **Filename patterns**, recorded as a fallback: `PXL_20261125_142233123`, `IMG_20261125_142233` (and `VID_`), `20261125_142233`, `Screenshot_20261125-142233`, and `IMG-20261125-WA0001` (and `VID-`, date only). Pixel's `PXL_` names are UTC, so they're converted with `--tz` like video dates. A date-only file goes to `YYYY/MM/YYYY-MM-DD_<original name>`.
4. **Nothing reliable:** don't guess from the file's modified time. The file goes to `LIBRARY/unknown-date/` with its original name and is listed in the summary.

## What import reads

- Photos (including camera raw) and QuickTime-family videos, by extension (`src/media.ts`). Anything else is left alone and counted. ExifTool's MIME type must say image or video, or the file is an error and isn't copied.
- Hidden files and folders, the system's folders (`System Volume Information`, `$RECYCLE.BIN`, `RECYCLER`, `lost+found`), trash folders (`.Trash`, `.Trash-*`, `.Trashes`), links and special files are never read or followed, in the source or the library. Every folder walked and every file imported must really resolve inside the source; a name that isn't valid UTF-8 (or, on Windows, ends in a dot or a space, or is a device name like `CON.jpg`) is reported and left alone.
- Identical source files are planned together: one copy, under the name that gives the best date, and the rest are duplicates of it.
- The plan runs in path order with `/` separators, and names compare without case, so suffixes come out the same on Windows and Linux.

## Stack

- TypeScript on Node.js 24 or newer (`engines` is `>=24`), tested on Node 24 on Windows and Node 26 on Linux. Node's types come from the 24 line, so nothing newer slips in.
- `exiftool-vendored` for photo and video metadata, `commander` for the CLI and its subcommands, Node's `crypto` with streams for SHA-256 (big videos are never loaded into memory), and `vitest` for tests.
- Start ExifTool only through `startExifTool()` in `src/exiftool.ts`. It turns ExifTool's config file off, so a `.ExifTool_config` file in a folder of photos can't run code. A test refuses any other use of `exiftool-vendored` in `src/`, including its ready-made `exiftool` instance.
- Read tags only through `readTags()`, with absolute paths. Its arguments (`READ_ARGS`) are fixed, and a test pins them and refuses ExifTool's options that run code, read other files or write.
- Ask before adding any other dependency. `.npmrc` skips package versions under 14 days old, never runs dependencies' install scripts, takes every package from the registry (none from git, a URL, a tarball or a folder) and saves exact versions. `test/project-settings.test.ts` pins those rules, the dependency list, the scripts and the TypeScript settings, so changing any of them also changes that test.
- Windows and Linux both: build every path with Node's `path` module, never a hard-coded `\` or `/`. Date tests must give the same results with `TZ=UTC` and `TZ=America/Los_Angeles`.

## Run and test

- `npm ci` installs exactly what `package-lock.json` lists, under the `.npmrc` rules.
- `npm run verify` is the single check: typecheck, build, then every test. Run it before each commit.
- `npm test` runs the tests. Vitest's global setup (`test/global-setup.ts`) builds `dist/` first, so the command tests always run the current source. `npm run build` builds on its own, and `node dist/cli.js --help` runs the built command.
- Start Vitest through `npm test` (it goes through `scripts/vitest.mjs`), not `npx vitest`: on Windows, a terminal that starts in `c:\...` with a lower-case drive letter makes Vitest 5.1 load twice and fail every file.
- CI runs the checks on every push (see "Enforced mechanically"). To try Linux before pushing, run the same check in a throwaway container. It sends only the files git would track:

  ```
  git ls-files -co --exclude-standard -z | tar --null -T - -cf - | MSYS_NO_PATHCONV=1 docker run --rm -i -u node -w /home/node node:26-trixie sh -c 'mkdir app && tar -xf - -C app && cd app && npm ci && npm run verify'
  ```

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
  - `commit-msg` refuses AI attribution, and the markers that make GitHub skip CI (`[skip ci]` and the like).
  - `pre-commit` refuses paths that must never be committed (the rules are in `never-commit.awk`), then scans the staged changes with gitleaks. `pre-merge-commit` runs it on merges.
  - `pre-push` re-checks every outgoing commit, and once signing is set up, requires good signatures on `main`.
  - The details are in [.githooks/README.md](.githooks/README.md).
- **`.gitignore`** keeps secrets, private notes, `samples/` and build output out of git. **`.gitattributes`** stores text with LF line endings, and the hooks must stay LF.
- **CI** (`.github/workflows/ci.yml`, on every push and pull request): the whole check on Windows (Node 24); the tests on Linux on Node 24 and 26, in UTC and `America/Los_Angeles`, with Vitest started directly so a broken launcher can't hide a failure; `sh .githooks/test.sh` with gawk, the Turkish locale and gitleaks installed, so no case skips; every commit's message through `commit-msg` and every author and committer address through pre-push's check; and gitleaks over the whole history. The token is read-only, actions are pinned to commits, and gitleaks is checked against its SHA-256. `test/workflow.test.ts` pins all of this, so changing the workflow also changes that test.
