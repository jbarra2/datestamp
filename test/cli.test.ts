// The built command, run the way a user runs it: node dist/cli.js <args>.
// test/global-setup.ts builds dist/ before these run.
import { execFile, type ExecFileException } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { beforeAll, describe, expect, inject, it } from "vitest";

const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
  version: string;
};
const HINT = "Run datestamp --help for usage.";

interface Run {
  code: number;
  stdout: string;
  stderr: string;
}

async function datestamp(...args: string[]): Promise<Run> {
  try {
    const { stdout, stderr } = await promisify(execFile)(process.execPath, [CLI, ...args], {
      encoding: "utf8",
      timeout: 20_000,
    });
    return { code: 0, stdout, stderr };
  } catch (error) {
    const failed = error as ExecFileException & { stdout?: string; stderr?: string };
    if (typeof failed.code !== "number") throw error;
    return { code: failed.code, stdout: failed.stdout ?? "", stderr: failed.stderr ?? "" };
  }
}

describe("datestamp command", () => {
  beforeAll(() => {
    if (inject("distBuilt") !== true) {
      throw new Error("dist/ wasn't built in this run: start the tests with npm test");
    }
  });

  it("starts with a node shebang, so it runs as a command on Linux", () => {
    expect(readFileSync(CLI, "utf8").split("\n", 1)[0]).toBe("#!/usr/bin/env node");
  });

  it("prints its version and exits 0", async () => {
    const run = await datestamp("--version");
    expect(run).toEqual({ code: 0, stdout: `${pkg.version}\n`, stderr: "" });
  });

  it("prints its help and exits 0", async () => {
    const run = await datestamp("--help");
    expect(run.code).toBe(0);
    expect(run.stdout).toContain("Usage: datestamp");
    expect(run.stderr).toBe("");
  });

  it("with no arguments, prints its help to stderr and exits 1", async () => {
    const run = await datestamp();
    expect(run.code).toBe(1);
    expect(run.stdout).toBe("");
    expect(run.stderr).toContain("Usage: datestamp");
  });

  it("refuses an unknown option, with a pointer to the help", async () => {
    const run = await datestamp("--bogus");
    expect(run.code).toBe(1);
    expect(run.stdout).toBe("");
    expect(run.stderr).toContain("unknown option '--bogus'");
    expect(run.stderr).toContain(HINT);
  });

  it("refuses an argument it doesn't expect, with a pointer to the help", async () => {
    const run = await datestamp("photos");
    expect(run.code).toBe(1);
    expect(run.stdout).toBe("");
    expect(run.stderr).toContain("too many arguments");
    expect(run.stderr).toContain(HINT);
  });
});
