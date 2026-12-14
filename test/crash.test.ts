// An error nothing else caught still ends datestamp with one escaped line on
// stderr and exit code 1, never a raw message or a stack trace.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, inject, it } from "vitest";

const CRASH = new URL("../dist/crash.js", import.meta.url).href;
const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

function crashWith(code: string): { status: number | null; stdout: string; stderr: string } {
  const run = spawnSync(
    process.execPath,
    ["--input-type=module", "-e", `const { installCrashHandlers } = await import(${JSON.stringify(CRASH)}); installCrashHandlers(); ${code}`],
    { encoding: "utf8", timeout: 20_000 },
  );
  return { status: run.status, stdout: run.stdout, stderr: run.stderr };
}

describe("an error nothing caught", () => {
  beforeAll(() => {
    if (inject("distBuilt") !== true) throw new Error("dist/ wasn't built in this run");
  });

  it("thrown later is printed escaped, without a stack, and exits 1", () => {
    const run = crashWith(`setTimeout(() => { throw new Error("Can't locate x\\u001b[2J in @INC"); }, 0);`);
    expect(run.status).toBe(1);
    expect(run.stderr).toBe("datestamp: Can't locate x\\u{1b}[2J in @INC\n");
  });

  it("from a promise nobody waited for is printed the same way", () => {
    const run = crashWith(`Promise.reject(new Error("bad\\u202ename"));`);
    expect(run.status).toBe(1);
    expect(run.stderr).toBe("datestamp: bad\\u{202e}name\n");
  });

  // The progress line shares stderr: the message must start on a clean line.
  it("clears a progress line still on the terminal before its message", () => {
    const progress = JSON.stringify(new URL("../dist/progress.js", import.meta.url).href);
    const run = crashWith(
      `Object.defineProperty(process.stderr, "isTTY", { value: true });` +
        `const { progressFor } = await import(${progress});` +
        `progressFor(process.stderr).show("Reading dates: 1 of 2", true);` +
        `setTimeout(() => { throw new Error("boom"); }, 0);`,
    );
    expect(run.status).toBe(1);
    expect(run.stderr).toBe(`\rReading dates: 1 of 2\r${" ".repeat(21)}\rdatestamp: boom\n`);
  });

  it("that isn't an Error is printed as text", () => {
    const run = crashWith(`setTimeout(() => { throw "plain"; }, 0);`);
    expect(run.status).toBe(1);
    expect(run.stderr).toBe("datestamp: plain\n");
  });

  it("is handled by the datestamp command itself", () => {
    expect(readFileSync(CLI, "utf8")).toMatch(/installCrashHandlers\(\);\s*await createProgram\(\)\.parseAsync\(\);/);
  });
});
