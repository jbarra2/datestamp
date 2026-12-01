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
