# Build Log

A running record of plans and changes: what I set out to do, what I asked the AI agent for, what was decided, and what was dropped. Newest entries at the bottom.

**AI used:** Claude, in Claude Code inside VS Code.

---

## The plan (2026-11-25)

The repository was created on 2026-11-25, with a private brief for Claude Code kept out of git.

**What it is:** `datestamp`, a command-line tool for Windows and Linux. It copies photos and videos from an import folder into a library sorted by the date each one was taken, as `YYYY/MM/YYYY-MM-DD_HHMMSS.ext`.
- It's a dry run by default, and only `--apply` writes anything.
- Copies are bit-for-bit identical, checked by SHA-256. It never touches a source file, never overwrites a library file, and skips duplicates.
- The date comes from photo or video metadata first, then from patterns in the filename. A file with no reliable date goes to `unknown-date/`.
- It runs locally and never uses the network.
- The full safety rules are in [CLAUDE.md](CLAUDE.md).

**Priority order (cut from the bottom):**
- **Must:**
  - `import` with a dry run and `--apply`
  - identical copies that are checked and flushed to disk, with the modified time kept
  - the date order above
  - `YYYY/MM/` folders, date-based names and collision suffixes, never overwriting
  - skipping duplicates
  - the summary at the end
- **Should:**
  - video dates with correct time zone handling, and `--tz`
  - `--manifest`
  - tests on Windows and Linux in CI
  - `--json` and exit codes
  - progress output for large folders
- **Could:** keeping Live Photo pairs together, and a `--layout` option.
- **Out of scope:** deleting anything, a GUI, cloud upload.

**Later, not part of this work:** a scheduled `clean` command that deletes a file from the import folder only after its library copy and its backup have both been verified.

**How the work runs:**
- Claude Code builds on feature branches off `develop`, writing the tests first.
- I push and release.
- I try each piece on a real export on my own machine. The agent never opens real photos, and the tests use synthetic files.

---

## 1. Safeguards before any code (Claude Code, 2026-11-29 to 2026-11-30)

This entry was rebuilt from my session notes and the git history, because the log starts after these sessions.

**Asked:**

Before writing any code, I asked for the repository's safeguards, ported from another project of mine and adapted to this one:
- the Claude Code settings;
- the ignore and line-ending rules;
- the git hooks, with their tests.

Then I asked for independent reviews of them, and for the stack in the plan to be confirmed.

**What came back / what changed:**

- `.claude/settings.json`:
  - denies pushes, anything that touches `main`, skipped hooks, forced adds, `git clean`, `gh auth`, reading `.env` files or `secrets/`, and reading or editing `samples/`;
  - asks before remote shell commands, `gh`, installing packages, discarding work, reading `private/`, and editing the guard files;
  - turns off AI attribution;
  - writes every shell rule for both Bash and PowerShell.
- `.gitignore` keeps secrets, private notes, `samples/` and build output out of git. `.gitattributes` stores text with LF line endings.
- The git hooks:
  - `commit-msg` refuses AI attribution.
  - `pre-commit`, and `pre-merge-commit` for merges, refuses paths that must never be committed, then scans the staged changes with gitleaks. For this project the never-commit rules also cover `samples/`, the private brief, and any photo, video or sidecar file outside `test/fixtures/`.
  - `pre-push` repeats the checks on every outgoing commit. Once signing is set up, it also requires good signatures on `main`.
- Four rounds of independent security review, with fixes and new tests after each round.
- `.githooks/test.sh` passes 622 tests.
- 26 deliberate breaks of the protections were each caught by the tests.
- gitleaks is installed, so the scans run for real.
- I committed and pushed it all as `57bc2e5`.

**Decided:**

- The stack stays as planned: TypeScript on the current Node.js LTS, `exiftool-vendored`, `commander` and `vitest`. Node's built-in `parseArgs` was offered instead of `commander`, and I kept `commander`.
- Hook work ends on 2026-11-30, and building the tool comes next. Only a hook that lets a secret, a private file or attribution through, or that blocks normal work, reopens it.
- Claude Code may commit on `develop` and feature branches, and a guard on my machine keeps it off `main`. Pushes and releases stay mine.

**Dropped:**

- A fifth review round of the hooks, to keep the time for building.

---

## 2. `develop`, CLAUDE.md and this log (Claude Code, 2026-11-30)

**Asked:**

To start the development work, I asked for:
- the `develop` branch, created from `main`;
- `CLAUDE.md`: a short description of the project, the safety and workflow rules, and how to run and test it;
- this log, starting with a summary of the plan.

I pushed each step myself before asking for the next.

**What came back / what changed:**

- The `develop` branch was created from `main`, and I pushed it.
- `CLAUDE.md` (`a6ed8be`) covers:
  - what the tool does and its commands;
  - the safety rules;
  - the order the date is found in;
  - the stack;
  - how to run and test it;
  - the branch and commit rules;
  - what the settings and hooks enforce.
- This log, starting from the plan, with entry 1 rebuilt from notes.
- These were the first commits Claude Code made under the branch rules. The hooks passed, and gitleaks found nothing.

**Decided:**

- `CLAUDE.md` gets the app's install, build and test commands when the project is scaffolded, instead of guessing them now.
- Private details stay out of every tracked file, since the repository is public.

**Dropped:**

- Nothing.

**Next:**

- Scaffold the TypeScript project and its tests on a feature branch off `develop`: check the current Node.js LTS first, and ask before installing each package.
- Then the Must list, in order, each piece with tests first.

---

## 3. Project scaffold (Claude Code, 2026-11-30)

**Asked:**

I asked for the TypeScript project and its tests to be set up on a feature branch off `develop`, after checking the current Node.js LTS. From the options offered, I chose:
- to support Node 24 and 26: Node 26 is the current LTS, and Node 24 is supported until April 2028;
- the five planned packages, installed only in versions at least 14 days old;
- to update my own Node 24 to its latest release before anything was installed;
- to let Claude Code start Docker, so the tests also run on Linux in a throwaway container;
- after three review rounds, to fix the last round's findings and prove each fix, without a fourth round.

**What came back / what changed:**

- `package.json`:
  - private, so npm never publishes it;
  - one `datestamp` command;
  - Node 24 or newer;
  - exact versions of commander 15.1.0, exiftool-vendored 39.3.0, TypeScript 7.0.2, Vitest 5.1.0, and Node's types for version 24.
- `.npmrc`:
  - no package version under 14 days old;
  - no install scripts from dependencies;
  - every package from the npm registry, none from git, a URL, a file or a folder;
  - exact versions;
  - the Node version enforced.
- A command-line skeleton: `datestamp --help` and `--version` work, and anything else is refused with exit code 1.
- `src/exiftool.ts`, the one place the tool starts ExifTool. It turns ExifTool's config file off, so a config file planted in a folder of photos can't run code. The reviews found that, with its defaults on Linux, ExifTool would load such a file from the folder the tool runs in. That came to light before any code used ExifTool.
- Tests check:
  - the install, build and test settings, value for value;
  - that every package in the lockfile is its own registry tarball with a sha512 checksum;
  - that the code in `src/` uses no network and starts no other program;
  - the command's output and exit codes;
  - ExifTool with a planted config file, with and without the protection;
  - the test launcher's exit codes, including a run killed by a signal.
- The tests build the command from scratch before every run, so they never test an old build.
- A small launcher starts Vitest, because Vitest 5.1 fails every test file when a Windows terminal starts in a folder spelled with a lower-case drive letter.
- Test results:
  - Windows, Node 24: 109 pass. 2 Linux-only tests skip.
  - Linux, Node 26, in a Debian 13 container: 110 pass. 1 Windows-only test skips.
- Every protection was broken on purpose, one at a time (79 breaks across Windows and Linux), and the tests caught each one.
- Three rounds of independent security and test review:
  - The security reviews found nothing above their reporting bar in any round. Their notes led to the ExifTool protection and to refusing URL, file and folder packages.
  - The test reviews led to more and stricter tests after each round.
- `CLAUDE.md` and `README.md` say how to install, build and test.

**Decided:**

- Node 24 and 26, with Node's types from 24.
- TypeScript 7, the native compiler.
- The 14-day rule for packages.
- fsevents' install script is listed as known. fsevents is a macOS-only optional package, and its script never runs.
- The code in `src/` never starts another program itself. ExifTool is started by its own package.

**Dropped:**

- A placeholder `import` command. The next piece builds it for real.
- Trying a newer Vitest for the drive-letter problem, because those releases were under 14 days old.

**Next:**

- The first Must piece: `datestamp import <source> <library>`, a dry run by default.

---

## 4. `datestamp import` (Claude Code, 2026-12-01)

**Asked:**

I asked for the import piece, the first item on the Must list. From the options offered, I chose:
- to build the whole Must list plus video dates and `--tz` in this one piece, so iPhone and Android videos get their real dates instead of landing in `unknown-date/` for good;
- to name WhatsApp files, which carry a date but no time, as `YYYY-MM-DD_<original name>`, rather than making up a midnight time;
- after three review rounds, to fix the last round's findings and prove each fix, without a fourth round.

**What came back / what changed:**

- `datestamp import <source> <library>` prints the plan: for every photo and video, where it goes and how its date was found. `--apply` does the copy. `--tz` sets the time zone for dates stored in UTC.
- The date comes from:
  - EXIF `DateTimeOriginal`, then `CreateDate`, as written;
  - Apple's QuickTime `CreationDate`, which carries the local offset;
  - the QuickTime `CreateDate`, a moment in UTC, converted with `--tz`;
  - a date in the file name (`PXL_`, `IMG_`, `VID_`, `Screenshot_`, WhatsApp), recorded as a fallback;
  - otherwise `unknown-date/` under the file's own name. The modified time is never used.
- Every copy goes to a hidden temporary file in its library folder, is read back and checked against the source's SHA-256, keeps the source's modified time, and is flushed to disk with its folder. Only then does it get its name, with a hard link, which never replaces an existing file. A disk without hard links falls back to a rename onto a free name.
- Duplicates are skipped by SHA-256, whether already in the library under any name or repeated in the source. Of identical files in the source, the one whose name gives the best date is filed. Two different photos from the same second get `_1`, `_2`, the same way on Windows and Linux.
- A library that is the source, or inside it, or the other way round, is refused before anything is read, by the paths as given and by the real folders.
- Left alone:
  - other file types;
  - hidden files and folders;
  - the system's folders and trash folders, so deleted photos are neither imported nor counted as already in the library;
  - links and special files such as named pipes;
  - names that aren't valid UTF-8, and on Windows, names that end in a dot or a space or are device names like `CON.jpg`.
- Every folder walked and every file imported must really resolve inside the source.
- ExifTool's answer must be about the file that was asked for, and its MIME type must say image or video, or the file is an error and isn't copied.
- The summary counts copies, duplicates, dates from file names, unknown dates and errors, and lists the unknown dates and errors. The exit code is 1 when anything failed.
- Everything printed is escaped, so a file name can't send control codes to the terminal. An error that nothing else catches ends the run with one escaped line and exit code 1.
- `README.md` describes the command, and `CLAUDE.md` the rules it follows.
- Test results:
  - Windows, Node 24: 836 pass.
  - Linux, Node 26, in a Debian 13 container: 833 pass.
- Every protection was broken on purpose, one at a time (162 breaks across Windows and Linux). The few the tests missed at first got new tests and were then caught.
- Three rounds of independent security, test and correctness review:
  - Round 1 found that a folder name with invalid bytes could print the same as a link and be walked through it, that OneDrive files on Windows were treated as links, and some gaps in the tests. Fixed, with tests.
  - Round 2 found that a Windows mount point could be walked as a folder, that system folders at a drive root broke runs on SD cards, and more test gaps. Fixed: every folder and file must now really resolve inside the source.
  - Round 3: the security review found nothing above its reporting bar. The test and correctness reviews led to tests that pin which file and folder get flushed to disk, to filing identical files under the best-dated name rather than the first, and to leaving trash folders and Windows device names alone.

**Decided:**

- The whole Must list plus video dates in one piece, with one review cycle.
- WhatsApp's date-only names keep the original name after the date.
- Pixel `PXL_` names are read as UTC and converted with `--tz`, like video dates.
- A photo's EXIF date is used as written. `OffsetTimeOriginal` only says which time zone that was, so it doesn't change the name.
- Round 3's findings were fixed and proven, without a fourth round.

**Dropped:**

- Nothing from the Must list. `--manifest`, `--json`, progress output and CI stay for the next pieces.
- A fourth review round.
- A second crash listener that did the same job as the first.

**Next:**

- My dry run on a real export in `samples/`, then a first `--apply` into a new, empty library.
- Then the Should list: `--manifest`, `--json`, progress output for large folders, and CI on Windows and Linux.

## 5. A simulated phone export, and `--manifest` (Claude Code, 2026-12-10)

**Asked:**

I still had no cable to copy photos off my phone, so I asked to put my own dry run aside and keep building, and asked whether Claude could simulate a dry run without my pictures. From the options offered, I chose:
- `--manifest` as the next piece, the next item on the Should list;
- to guard the manifest against formulas in spreadsheets set to split columns at `;` too, even though an odd name such as `a;=b.jpg` then shows with an extra `'` in it.

**What came back / what changed:**

- A simulated phone export: made-up files with the names and metadata that iPhone, Pixel, Samsung, WhatsApp and Google Takeout are believed to write. It adds the awkward cases a real export has: Live Photos, edits with their `.AAE` files, a Takeout copy of a camera photo, two videos on the night the clocks go back, camera dates of all zeros, hidden and trash folders, an empty file and a file that isn't a photo.
  - Every file did what it should through a dry run, `--apply` and a second dry run, and the source never changed.
  - It is now a test that runs every time (`test/phone-export.test.ts`).
- A larger simulated run, 2,000 photos and a 1 GB video, found no bugs. Memory stayed near 145 MB, since big files are streamed. But a dry run printed nothing for over a minute, most of it ExifTool reading each file: that's what the progress piece is for.
- `datestamp import ... --manifest <file>` writes a CSV with a row for each photo and video:
  - what happened to it;
  - its source path, size, modified time and SHA-256;
  - where it goes in the library, and where its date came from;
  - when it was copied;
  - a note for duplicates, errors and skipped files.
- It is written in a dry run too, so a plan can be reviewed in a spreadsheet before `--apply`.
- The manifest must be a new file, outside the source and the library, and its name can't look like an option. All of this is checked before anything else runs, and an existing file is never opened. A run that stops early, or a write that fails, leaves the manifest empty.
- It opens cleanly in a spreadsheet: UTF-8 with a byte-order mark, every cell quoted, rows ending in CRLF. A `'` goes wherever a spreadsheet could start a formula.
- `README.md` describes the manifest's columns and rules. `CLAUDE.md`'s dry-run rule now says what `--manifest` writes.
- Test results:
  - Windows, Node 24: 941 pass.
  - Linux, Node 26, in a Debian 13 container: 936 pass.
- Every protection was broken on purpose, one at a time (94 breaks across Windows and Linux), and every break was caught.
- Three rounds of independent review:
  - Round 1 (security, tests, correctness) found that one modified time too far from today could leave the whole manifest empty, that a write failing part way could leave part of it, and gaps in the tests, including a link to a folder inside the source. Fixed, with tests. The security review also raised spreadsheets that split columns at `;`, which I chose to guard.
  - Round 2 (security, tests) found that a quote after a `;` could still start a formula in such a spreadsheet, and that `--manifest --apply` would quietly write a file named `--apply`. Fixed, with tests, along with more test gaps.
  - Round 3: neither review found anything at its reporting bar. Its smaller points led to refusing a manifest named where a new library would go, and to tests for errors while cleaning up.

**Decided:**

- My real dry run waits until I have a cable. The simulation stands in until then, but it can't show what my own phones write.
- `--manifest` before `--json`, progress output and CI.
- The manifest is written in a dry run too, since a plan is reviewed before `--apply`.
- Formulas are guarded for spreadsheets that split at `;` as well as at `,`.
- Error and skipped rows say what went wrong and leave the size and hash empty.

**Dropped:**

- Nothing from the manifest's plan.
- My real dry run, for now.

**Next:**

- My dry run on a real export in `samples/`, when I have a cable.
- Then `--json`, progress output for large folders, and CI on Windows and Linux.

## 6. `--json` (Claude Code, 2026-12-10)

**Asked:**

After pushing the manifest, I asked for `--json`, the next item on the Should list.

**What came back / what changed:**

- `datestamp import ... --json` prints the result as one JSON document on stdout in place of the report, with the same exit codes. It works with a dry run, `--apply` and `--manifest`.
- The document holds:
  - `ok`, true exactly when the exit code is 0;
  - when the run started and finished, the folders and the time zone;
  - whether the manifest was written;
  - the summary numbers;
  - every file, with the manifest's fields;
  - every problem with its path;
  - any temporary files an earlier run left behind.
- Paths are exact, unlike the manifest's, so a script can act on them. A file left alone because of its name is marked `path_is_exact: false`, since its path is only how the name is shown.
- The text is plain ASCII: any other character is written as a `\u` escape. A file name can't steer a terminal showing the JSON, and a JSON reader still gets every name back.
- A run refused before it starts prints nothing on stdout.
- The manifest and the JSON are now built from the same records, so they can't disagree. The report's summary and error list come from the same code as the JSON's.
- If ExifTool doesn't stop cleanly at the end of a run, that's now a warning. The run's own result and exit code stand.
- The phone-export test checks the JSON too, and `README.md` describes the document's fields with an example.
- Test results:
  - Windows, Node 24: 972 pass.
  - Linux, Node 26, in a Debian 13 container: 967 pass.
- Every protection was broken on purpose, one at a time (40 breaks), and every break was caught.
- Two rounds of independent review:
  - Round 1 (security, tests, correctness): the security review found nothing at its reporting bar. The others found that ExifTool failing to stop could make the exit code disagree with `ok`, that the README overstated how exact some paths are, and gaps in the tests, including one that couldn't fail. Fixed, with tests.
  - Round 2 (security, tests): nothing at the reporting bar. Their smaller points led to the `path_is_exact` marker, a sorted list of other file kinds, and a note in the README to use `jq -a` when printing names.

**Decided:**

- `--json` replaces the report on stdout rather than adding to it, so a script reads one document.
- Every file is listed, not only the summary, with exact paths and the manifest's field names.
- The output is plain ASCII.

**Dropped:**

- Nothing from the plan for `--json`.

**Next:**

- My dry run on a real export in `samples/`, when I have a cable.
- Then progress output for large folders, and CI on Windows and Linux.

## 7. Progress output, and faster date reading (Claude Code, 2026-12-10)

**Asked:**

After pushing `--json`, I asked for progress output. From the options offered, I chose to also read dates with several ExifTool processes at once, since the simulated export showed most of the wait was ExifTool reading one file at a time.

**What came back / what changed:**

- In a terminal, one line on stderr shows what is happening: photos and videos found, library files looked at, files checked, dates read, then files and megabytes or gigabytes copied.
  - It is rewritten in place at most five times a second, and cut to the terminal's width.
  - It is gone before the report, the JSON or any error is printed.
  - It shows only counts, never file names.
- When stderr isn't a terminal (a pipe, a file, a scheduled run), nothing extra is printed.
- Imports with 50 or more new files read dates with up to 4 ExifTool processes at once, no more than the computer has processors. Names are still given out one set of files at a time, in path order, so every name and suffix comes out exactly as before.
- The 2,000-photo simulated export, before and after:
  - dry run: 67 s, now 12 s;
  - `--apply`: 128 s, now 54 s;
  - second dry run: 26 s, now 10 s.
- If datestamp crashes, the progress line is cleared before the message.
- `README.md` describes the progress line and big imports.
- Test results:
  - Windows, Node 24: 1003 pass.
  - Linux, Node 26, in a Debian 13 container: 998 pass.
- Every protection was broken on purpose, one at a time (24 breaks), and every break was caught.
- One review round (correctness, with a look at the tests) found nothing at High or Medium. Its smaller points led to:
  - checking that ExifTool really may run several processes, and starting them sooner;
  - counting files as the walk finds them, and showing progress while the library is scanned;
  - a clock that can't step back for the progress line;
  - clearing the line if datestamp crashes;
  - clearer wording in the README.

**Decided:**

- Progress is shown only on a terminal, on stderr, as counts.
- Up to 4 ExifTool processes from 50 new files on, and one below that.
- The copy count is progress through the list: a file that fails to copy still counts as done, and the report lists it.

**Dropped:**

- Nothing from the plan.

**Next:**

- My dry run on a real export in `samples/`, when I have a cable.
- Then CI on Windows and Linux.

## 8. CI on Windows and Linux (Claude Code, 2026-12-10)

**Asked:**

After pushing the progress work, I asked for CI, the last item on the Should list. From the options offered, I chose:
- to find out why one of the git hooks' own test cases failed on Linux, and fix it, before adding CI;
- to make the two hook cases that proved nothing on Linux work there too;
- to have the hooks report a secret even on a line marked `gitleaks:allow`;
- to have `commit-msg` refuse the markers that make GitHub skip CI, such as `[skip ci]`.

**What came back / what changed:**

- `.github/workflows/ci.yml` runs on every push and pull request:
  - the whole check on Windows, Node 24;
  - the tests on Linux on Node 24 and 26, in UTC and `America/Los_Angeles` time, with Vitest started directly so a broken launcher can't hide a failure;
  - the git hooks' own tests on Linux, with gawk, the Turkish locale and gitleaks installed so that no case skips;
  - the `pre-push` hook itself over every commit and tag, as if all of the history were being pushed to an empty remote. That checks paths, messages, author and committer addresses, tag messages, and the history for secrets. Commits that arrive in a pull request never pass through my local `pre-push`, so CI is where they are checked.
  - It also refuses a gitleaks config or ignore list in the repository, which would decide what every scan finds.
- The workflow's token can only read the code. Actions are pinned to exact commits from releases at least 14 days old, and gitleaks is checked against its published SHA-256 before it is unpacked. No text from a branch name, pull request or commit reaches a script.
- `test/workflow.test.ts` pins all of this, including every line of the workflow apart from comments, so any change to what CI does changes that test too.
- The hooks' tests:
  - One case failed on Linux: git there doesn't read a remote section named by a path that starts with "/". So two cases had never proved anything on Linux. They now use a `file://` URL, each with a control, and Linux CI proves those protections too.
  - The hooks now pass `--ignore-gitleaks-allow`, with new cases for a key on a line marked `gitleaks:allow`.
  - `commit-msg` refuses `[skip ci]`, `[ci skip]`, `[no ci]`, `[skip actions]`, `[actions skip]` and a `skip-checks: true` trailer, which would make GitHub skip CI for a commit with nothing shown red. pre-push and CI run the same check on every commit.
  - As CI runs it, the hooks' suite passes all 644 cases, with none skipped.
- `CLAUDE.md` and `README.md` describe CI.
- Before pushing anything, the jobs were rehearsed in clean containers: the Linux tests on Node 24 in Los Angeles time, and the hooks job step by step on Ubuntu 24.04. Each protection in the workflow and in the changed hook cases was broken on purpose, and each break was caught.
- Three rounds of independent security and test review:
  - Round 1 found that CI's own copies of the history checks were weaker than `pre-push`'s, and that the workflow test checked fragments a realistic edit could slip past. CI now runs `pre-push` itself, and the test pins the whole workflow.
  - Round 2 found that a carriage return hidden in a comment could add a step the test couldn't see, and that `gitleaks:allow` silences gitleaks. Both are fixed.
  - Round 3 found nothing new at its reporting bar beyond `gitleaks:allow`. Its smaller points led to refusing the skip-CI markers.

**Decided:**

- CI runs `pre-push` itself rather than copying its checks.
- The workflow file must be plain ASCII, and every line of it is pinned by a test.

**Dropped:**

- Nothing from the plan.

**Next:**

- My first push with CI, and a look at its first run.
- My dry run on a real export in `samples/`, when I have a cable.

## 9. CI's first runs on GitHub (Claude Code, 2026-12-12)

**Asked:**

I committed the hooks change from entry 8 and asked for the CI commit. Then I pushed, asked for the first run to be checked, and after the fix, for the second run to be checked too.

**What came back / what changed:**

- The CI work went into `develop` as two commits: the hooks change (mine) and the workflow with its test and docs.
- The first run on GitHub: the hooks job and all four Linux jobs passed. The Windows job failed one test.
  - The test expected `libraryFolder` to give back the library's path as written. GitHub's Windows runner names its temp folder with a short name (`C:\Users\RUNNER~1\...`), and `libraryFolder` gives back the real path, with the long name, as it should. The app was right and the test was wrong.
  - The failure was reproduced on my machine by pointing the temp folder at a short-name path, and the whole suite passes there after the fix.
  - The test now expects the real path. A new test names the library through a link, so every machine checks that the real path comes back.
  - Both tests were proved by breaking `libraryFolder` on purpose in two ways, and each break was caught.
  - One review found nothing at High or Medium, and no other test that assumes a temp path is its own real path.
- The second run passed every job:
  - Windows, Node 24: the whole check, 1028 tests pass.
  - Linux, Node 24 and 26, in UTC and Los Angeles time: 1023 tests pass in each.
  - The hooks' suite: all 644 cases pass, none skipped, and `pre-push` passes over all 20 commits.
- CI, the last item on the Should list, now passes on GitHub.

**Decided:**

- `libraryFolder`'s tests expect the real path, never the path as written.

**Dropped:**

- Nothing from the plan.

**Next:**

- My dry run on a real export in `samples/`, when I have a cable.

## 10. My dry run on photos from my phone (Claude Code, 2026-12-13)

**Asked:**

I asked what was left before the first release. Then I did the dry run the import piece was waiting on:
- I sent 100 photos and videos from my phone to the laptop with Phone Link, Microsoft's app for linking a phone to Windows, and copied them into `samples/`. The transfer renamed every file to a plain number. Windows still showed each photo's date taken and camera, so the dates inside the files came through.
- I ran a dry run, then `--apply`, then a second dry run, checked a few photos and videos against the phone's gallery, and shared the summaries and exit codes.

**What came back / what changed:**

- The dry run planned 100 copies, with 0 duplicates, 0 dates from file names, 38 unknown dates and 0 errors, and exited 0. It wrote nothing: `--apply` afterwards reported the library as new.
  - 53 photos were dated by EXIF `DateTimeOriginal`, and 9 videos by QuickTime `CreateDate`, converted from UTC to Los Angeles time. The photos and videos I checked matched the times in the phone's gallery.
  - 38 files (31 JPEG, 1 WebP and 6 MP4) had no date that datestamp reads, and their new names hold no date. They were planned for `unknown-date/` under their own names, with no guess from the file's modified time.
  - The progress line showed while it ran.
- `--apply` copied all 100, with the same counts and 0 errors, and exited 0.
- The second dry run planned 0 copies and found all 100 already in the library, with 0 errors, and exited 0.
- This was the last part of the import piece's done condition. With it, every Must and Should item in the plan is done.
- Nothing in the code changed.

**Decided:**

- The dry run used files sent over Phone Link rather than waiting for a USB cable.
- The first release to `main` is everything on `develop`: import with its dry run, `--manifest`, `--json`, progress output and CI.

**Dropped:**

- The two Could items are not built for this release: keeping Live Photo pairs together under one new name, and a `--layout` option.

**Next:**

- The first release, merging `develop` into `main`.
- Another dry run on files copied straight from the phone's camera folder over USB. That keeps the original names, so it also tries dates from file names on real files.
