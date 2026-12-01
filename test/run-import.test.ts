// runImport turns any error it meets into one escaped line and exit code 1,
// and returns: the command never has to fall back on the crash handler. The
// library scan is made to fail on cue.
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { runImport } from "../src/import.ts";
import { makeTempDir, removeTempDir } from "./temp.ts";

vi.mock("../src/files.ts", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/files.ts")>();
  return {
    ...real,
    scanLibrary: async () => {
      throw new Error("couldn't read the library folder 2026: EACCES\u{1b}[2J");
    },
  };
});

let root = "";

beforeEach(async () => {
  root = await makeTempDir();
});

afterEach(async () => {
  await removeTempDir(root);
});

it("returns 1 with the error on stderr, escaped, and prints no report", async () => {
  await mkdir(join(root, "export"));
  const out: string[] = [];
  const err: string[] = [];
  const code = await runImport(
    join(root, "export"),
    join(root, "library"),
    { apply: false, zone: "America/Los_Angeles" },
    { out: (text) => out.push(text), err: (text) => err.push(text) },
  );
  expect(code).toBe(1);
  expect(out).toEqual([]);
  expect(err).toEqual(["datestamp: couldn't read the library folder 2026: EACCES\\u{1b}[2J\n"]);
});
