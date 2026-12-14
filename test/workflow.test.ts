// The CI workflow, read as text: what its token may do, where its code comes
// from, that nothing from outside reaches a shell, and that every check runs
// with nothing skipped or ignored. GitHub runs it; this pins how it is written.
// The last test pins every line but the comments, so any change to what CI
// does changes this file too; the tests above it say why each part is there.
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const GITHUB = fileURLToPath(new URL("../.github", import.meta.url));
const WORKFLOW = fileURLToPath(new URL("../.github/workflows/ci.yml", import.meta.url));
const text = readFileSync(WORKFLOW, "utf8");
const lines = text.split("\n");

/** Each run step's script: a one-line `run: ...` or a `run: |` block. */
function runScripts(): string[] {
  const scripts: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const m = /^(\s*)(- )?run:(.*)$/.exec(line);
    if (m === null) continue;
    const value = (m[3] ?? "").trim();
    // `defaults: run:` holds settings, not a script.
    if (value === "") continue;
    if (value !== "|") {
      scripts.push(value);
      continue;
    }
    const indent = (m[1] ?? "").length + (m[2] ?? "").length;
    const body: string[] = [];
    while (i + 1 < lines.length && ((lines[i + 1] ?? "").trim() === "" || (lines[i + 1] ?? "").search(/\S/) > indent)) {
      body.push(lines[++i] ?? "");
    }
    scripts.push(body.join("\n"));
  }
  return scripts;
}

const scripts = runScripts();
const uses = lines.filter((line) => /^\s*(- )?uses:/.test(line));
const jobs = lines.filter((line) => /^\s+runs-on:/.test(line));
const script = (part: string): string => scripts.find((s) => s.includes(part)) ?? "";

// YAML also breaks lines at a lone CR (and some parsers at NEL, LS or PS), so a
// "comment" holding one could hide a step from every check below.
it("is plain ASCII, with lines ending in LF only", () => {
  expect(text).toMatch(/^[\x20-\x7e\n]*$/);
});

it("is found and read as expected", () => {
  expect(scripts).toHaveLength(10);
  // A checkout in each job, and Node set up in the two that test the app.
  expect(uses).toHaveLength(5);
  expect(jobs).toHaveLength(3);
});

// GitHub runs every workflow in .github/workflows, and reads other files there.
it("is the only thing in .github", () => {
  expect(readdirSync(GITHUB, { recursive: true, encoding: "utf8" }).map((p) => p.replaceAll("\\", "/")).sort()).toEqual([
    "workflows",
    "workflows/ci.yml",
  ]);
});

describe("what it may do", () => {
  it("gives its token read access to the code and nothing else", () => {
    expect(text).toMatch(/^permissions:\n {2}contents: read\n\n/m);
    expect(text.match(/^\s*permissions:/gm)).toHaveLength(1);
    expect(text).not.toMatch(/:\s*write\b|write-all/);
  });

  it("never runs a pull request's code with secrets or a write token", () => {
    expect(text).not.toMatch(/pull_request_target|workflow_run|secrets\.[A-Za-z_]/);
    expect(text).toMatch(/^on:\n {2}push:\n {2}pull_request:\n\n/m);
  });

  it("leaves no token in the checkout for later steps", () => {
    const checkouts = uses.filter((line) => line.includes("actions/checkout@"));
    expect(checkouts.length).toBe(jobs.length);
    expect(text.match(/^\s+persist-credentials: false$/gm)).toHaveLength(checkouts.length);
  });

  it("runs only on GitHub's own runners, in no container", () => {
    for (const job of jobs) expect(job.trim()).toMatch(/^runs-on: (ubuntu-24\.04|windows-2025)$/);
    expect(text).not.toMatch(/^\s*(container|services):/m);
  });

  // GitHub reports a skipped job as passed.
  it("skips no job or step", () => {
    expect(text).not.toMatch(/^\s*(- )?if:/m);
  });

  it("gives every job a time limit", () => {
    expect(text.match(/^ {4}timeout-minutes: 30$/gm)).toHaveLength(jobs.length);
  });

  // CI="" would let the hooks' tests skip; npm settings in the environment
  // would beat .npmrc's.
  it("sets only the environment it needs", () => {
    expect(lines.filter((line) => /^\s+env:$/.test(line))).toHaveLength(2);
    expect(text).toMatch(/\n {8}env:\n {10}TZ: \$\{\{ matrix\.tz \}\}\n/);
    expect(text).toMatch(/\n {8}env:\n {10}GITLEAKS_SHA256: [0-9a-f]{64}\n/);
  });
});

describe("where its code comes from", () => {
  it("pins every action to a full commit, with its version noted", () => {
    for (const line of uses) expect(line.trim()).toMatch(/^(- )?uses: [\w.-]+\/[\w.-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/);
  });

  it("checks gitleaks against its known SHA-256 before running it, from a folder of its own", () => {
    expect(text).toContain("https://github.com/gitleaks/gitleaks/releases/download/v8.30.1/gitleaks_8.30.1_linux_x64.tar.gz");
    expect(text).toContain("GITLEAKS_SHA256: 551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb");
    const install = script("gitleaks.tar.gz");
    expect(install.indexOf("sha256sum -c")).toBeGreaterThan(-1);
    expect(install.indexOf("sha256sum -c")).toBeLessThan(install.indexOf("tar -xzf"));
    expect(install).toContain('echo "$RUNNER_TEMP/gitleaks" >> "$GITHUB_PATH"');
  });

  it("installs packages only with npm ci, under the .npmrc rules", () => {
    const npm = scripts.flatMap((s) => s.match(/\b(np[mx]|pnpm|yarn)\b[^\n]*/g) ?? []);
    expect(npm.length).toBeGreaterThan(0);
    for (const command of npm) expect(command).toMatch(/^npm (ci|run (verify|typecheck))$/);
  });

  it("keeps no cache another run could fill", () => {
    expect(text).not.toMatch(/cache/);
  });
});

describe("what reaches a shell", () => {
  // A branch name, a pull request's title or a commit message expanded into a
  // script could run as code. Values go through env instead.
  it("expands ${{ }} only in names, the run group, the Node version and TZ", () => {
    for (const s of scripts) expect(s).not.toContain("${{");
    expect(lines.filter((line) => line.includes("${{")).map((line) => line.trim())).toEqual([
      "group: ci-${{ github.ref }}",
      "name: Tests on Linux (Node ${{ matrix.node }}, TZ ${{ matrix.tz }})",
      "node-version: ${{ matrix.node }}",
      "TZ: ${{ matrix.tz }}",
    ]);
  });

  it("writes every script as one line or a plain | block", () => {
    const steps = lines.filter((l) => /^\s*(- )?run:./.test(l));
    expect(steps).toHaveLength(10);
    for (const line of steps) expect(line).toMatch(/run: (\||[^|>\s].*)$/);
  });

  it("runs every script with bash, stopping at the first failure, in pipes too", () => {
    expect(text).toMatch(/^defaults:\n {2}run:\n {4}shell: bash\n/m);
    expect(text.match(/^\s*shell:/gm)).toHaveLength(1);
  });

  it("never hides a failure", () => {
    expect(text).not.toMatch(/continue-on-error|\|\| (true|:)|set \+[eo]|exit 0|--exit-code/);
  });
});

describe("what it checks", () => {
  it("runs the whole check on Windows, Node 24", () => {
    expect(text).toMatch(/runs-on: windows-2025[\s\S]*?node-version: 24\n[\s\S]*?run: npm ci\n[\s\S]*?run: npm run verify\n/);
  });

  // The launcher could be broken to report success whatever happens; started
  // directly, Vitest can't be.
  it("runs the tests on Linux with Vitest started directly, on Node 24 and 26, in two time zones", () => {
    expect(text).toMatch(/\n {8}node: \[24, 26\]\n {8}tz: \[UTC, America\/Los_Angeles\]\n/);
    expect(text).toMatch(/node-version: \$\{\{ matrix\.node \}\}\n/);
    expect(text).toMatch(/run: npm run typecheck\n\s+- run: node node_modules\/vitest\/vitest\.mjs run\n\s+env:\n\s+TZ: \$\{\{ matrix\.tz \}\}\n/);
  });

  // GitHub sets CI=true, and the hooks' tests fail on any case they skip.
  it("runs the hooks' own tests with gawk and the Turkish locale, so no case skips", () => {
    const setup = script("locale-gen");
    expect(setup).toContain("sudo apt-get install -y --no-install-recommends gawk locales");
    expect(setup).toContain("sudo locale-gen tr_TR.UTF-8");
    expect(setup).toContain(`test "$(LC_ALL=tr_TR.UTF-8 awk 'BEGIN { print tolower("I") }')" != i`);
    expect(scripts).toContain("sh .githooks/test.sh");
  });

  // gitleaks would follow a config or ignore list committed where it scans.
  it("refuses a gitleaks config or ignore list in the repository", () => {
    expect(script(".gitleaksignore")).toContain('for file in .gitleaks.toml .gitleaksignore; do\n            if [ -e "$file" ]; then');
  });

  // Commits that reach GitHub in a pull request never pass through pre-push:
  // CI runs it on everything, as if all of it were outgoing to an empty remote.
  it("runs every commit and tag of the whole history through pre-push itself", () => {
    expect(text).toMatch(/\n {10}fetch-depth: 0\n {10}persist-credentials: false\n/);
    const check = script(".githooks/pre-push");
    expect(check).toContain('git init -q --bare "$empty"');
    expect(check).toContain("zero=0000000000000000000000000000000000000000");
    expect(check).toContain(`printf 'refs/heads/ci-history %s refs/heads/ci-history %s\\n' "$(git rev-parse HEAD)" "$zero" > "$RUNNER_TEMP/refs"`);
    expect(check).toContain(`git for-each-ref --format="%(refname) %(objectname) %(refname) $zero" refs/tags >> "$RUNNER_TEMP/refs"`);
    expect(check).toContain('sh .githooks/pre-push "$empty" "$empty" < "$RUNNER_TEMP/refs"');
  });
});

// Every line but comments and blank lines, exactly as reviewed.
const PINNED: string[] = [
  "name: CI",
  "on:",
  "  push:",
  "  pull_request:",
  "permissions:",
  "  contents: read",
  "defaults:",
  "  run:",
  "    shell: bash",
  "concurrency:",
  "  group: ci-${{ github.ref }}",
  "  cancel-in-progress: true",
  "jobs:",
  "  windows:",
  "    name: Tests on Windows (Node 24)",
  "    runs-on: windows-2025",
  "    timeout-minutes: 30",
  "    steps:",
  "      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1",
  "        with:",
  "          persist-credentials: false",
  "      - uses: actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1 # v7.1.0",
  "        with:",
  "          node-version: 24",
  "      - run: npm ci",
  "      - run: npm run verify",
  "  linux:",
  "    name: Tests on Linux (Node ${{ matrix.node }}, TZ ${{ matrix.tz }})",
  "    runs-on: ubuntu-24.04",
  "    timeout-minutes: 30",
  "    strategy:",
  "      fail-fast: false",
  "      matrix:",
  "        node: [24, 26]",
  "        tz: [UTC, America/Los_Angeles]",
  "    steps:",
  "      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1",
  "        with:",
  "          persist-credentials: false",
  "      - uses: actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1 # v7.1.0",
  "        with:",
  "          node-version: ${{ matrix.node }}",
  "      - run: npm ci",
  "      - run: npm run typecheck",
  "      - run: node node_modules/vitest/vitest.mjs run",
  "        env:",
  "          TZ: ${{ matrix.tz }}",
  "  hooks:",
  "    name: Git hooks, attribution and secrets",
  "    runs-on: ubuntu-24.04",
  "    timeout-minutes: 30",
  "    steps:",
  "      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1",
  "        with:",
  "          fetch-depth: 0",
  "          persist-credentials: false",
  "      - name: Install gawk and the Turkish locale",
  "        run: |",
  "          sudo apt-get update",
  "          sudo apt-get install -y --no-install-recommends gawk locales",
  "          sudo locale-gen tr_TR.UTF-8",
  "          awk --version | head -n 1",
  "          test \"$(LC_ALL=tr_TR.UTF-8 awk 'BEGIN { print tolower(\"I\") }')\" != i",
  "      - name: Install gitleaks 8.30.1",
  "        env:",
  "          GITLEAKS_SHA256: 551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb",
  "        run: |",
  "          curl -fsSL -o \"$RUNNER_TEMP/gitleaks.tar.gz\" https://github.com/gitleaks/gitleaks/releases/download/v8.30.1/gitleaks_8.30.1_linux_x64.tar.gz",
  "          echo \"$GITLEAKS_SHA256  $RUNNER_TEMP/gitleaks.tar.gz\" | sha256sum -c -",
  "          mkdir \"$RUNNER_TEMP/gitleaks\"",
  "          tar -xzf \"$RUNNER_TEMP/gitleaks.tar.gz\" -C \"$RUNNER_TEMP/gitleaks\" gitleaks",
  "          echo \"$RUNNER_TEMP/gitleaks\" >> \"$GITHUB_PATH\"",
  "      - name: The hooks' own tests, every case run",
  "        run: sh .githooks/test.sh",
  "      - name: No gitleaks config or ignore list in the repository",
  "        run: |",
  "          for file in .gitleaks.toml .gitleaksignore; do",
  "            if [ -e \"$file\" ]; then",
  "              echo \"$file is in the repository: gitleaks would scan by its rules\" >&2",
  "              false",
  "            fi",
  "          done",
  "      - name: Every commit and tag through pre-push",
  "        run: |",
  "          empty=\"$RUNNER_TEMP/empty.git\"",
  "          git init -q --bare \"$empty\"",
  "          zero=0000000000000000000000000000000000000000",
  "          printf 'refs/heads/ci-history %s refs/heads/ci-history %s\\n' \"$(git rev-parse HEAD)\" \"$zero\" > \"$RUNNER_TEMP/refs\"",
  "          git for-each-ref --format=\"%(refname) %(objectname) %(refname) $zero\" refs/tags >> \"$RUNNER_TEMP/refs\"",
  "          cat \"$RUNNER_TEMP/refs\"",
  "          sh .githooks/pre-push \"$empty\" \"$empty\" < \"$RUNNER_TEMP/refs\"",
  "          echo \"checked $(git rev-list --count HEAD) commits\"",
];

it("is exactly the reviewed workflow, apart from comments", () => {
  expect(lines.filter((line) => line.trim() !== "" && !/^\s*#/.test(line))).toEqual(PINNED);
});
