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
