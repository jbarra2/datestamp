// scripts/vitest.mjs starts every test run, so its exit code is what npm test
// and CI see. These start a second, small Vitest run through it.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { exitCodeFor } from "../scripts/exit-code.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const LAUNCHER = fileURLToPath(new URL("../scripts/vitest.mjs", import.meta.url));

interface LaunchOptions {
  cwd?: string;
  launcher?: string;
  env?: Record<string, string>;
}

function launch(args: string[], { cwd = ROOT, launcher = LAUNCHER, env = {} }: LaunchOptions = {}) {
  const run = spawnSync(process.execPath, [launcher, ...args], {
    cwd,
    encoding: "utf8",
    timeout: 120_000,
    // The second run must not rebuild dist/ while this run's command tests use it.
    env: { ...process.env, DATESTAMP_TEST_NO_BUILD: "1", ...env },
  });
  if (run.error) throw run.error;
  // Vitest may color its output even when it isn't a terminal.
  const output = `${run.stdout}${run.stderr}`.replace(/\x1b\[[0-9;]*m/g, "");
  return { status: run.status, output };
}

describe("exitCodeFor", () => {
  it("passes only a clean Vitest exit", () => {
    expect(exitCodeFor(0)).toBe(0);
  });

  it.each([1, 2, null])("fails a Vitest exit status of %j (null: killed by a signal)", (status) => {
    expect(exitCodeFor(status)).toBe(1);
  });
});

describe("scripts/vitest.mjs", () => {
  it("exits 0 when Vitest succeeds", () => {
    const run = launch(["--version"]);
    expect(run.output).toMatch(/vitest\/\d+\.\d+\.\d+/);
    expect(run.status).toBe(0);
  }, 120_000);

  it("exits 1 when Vitest fails", () => {
    const run = launch(["run", "zz-no-such-test-zz"]);
    expect(run.output).toContain("No test files found");
    expect(run.status).toBe(1);
  }, 120_000);

  it("fails the command tests when dist/ wasn't built in that run", () => {
    const run = launch(["run", "cli"]);
    expect(run.output).toContain("dist/ wasn't built in this run");
    expect(run.status).toBe(1);
  }, 120_000);

  // On Linux a process killed by a signal has no exit status. (On Windows a
  // killed process reports status 1, so this case can't happen there.)
  it.runIf(process.platform !== "win32")(
    "exits 1 when Vitest is killed by a signal",
    () => {
      // Loaded into every node process the launcher starts; it acts only in
      // Vitest's own process, whose script is under node_modules.
      const preload = (code: string) => ({
        NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(code)}`,
      });
      const harmless = launch(["--version"], {
        env: preload(`if (process.argv[1]?.includes("zz-never-zz")) process.exit(3);`),
      });
      expect(harmless.output, "the preload itself loads and does nothing").toMatch(/vitest\/\d+\.\d+\.\d+/);
      expect(harmless.status).toBe(0);

      const killed = launch(["--version"], {
        env: preload(`if (process.argv[1]?.includes("node_modules")) process.kill(process.pid, "SIGKILL");`),
      });
      expect(killed.output, "Vitest was killed before it printed").not.toMatch(/vitest\/\d+\.\d+\.\d+/);
      expect(killed.status).toBe(1);
    },
    120_000,
  );

  it.runIf(process.platform === "win32")(
    "runs the tests when started from a folder spelled with a lower-case drive letter",
    () => {
      const lower = (path: string) => path.replace(/^[A-Z]:/, (drive) => drive.toLowerCase());
      const run = launch(["run", "project-settings"], { cwd: lower(ROOT), launcher: lower(LAUNCHER) });
      expect(run.output).not.toContain("reading 'config'");
      expect(run.output).toMatch(/Tests\s+\d+ passed/);
      expect(run.status).toBe(0);
    },
    120_000,
  );
});
